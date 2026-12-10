// Что происходит вокруг запуска агента помимо самого агента:
// файл состояния задачи (лежит в ~/.combaine, в репозиторий не попадает), запрет трогать тесты и машинная проверка «собирается и тесты проходят».
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { data, HOME, tr, type Agent, type Task } from './store.ts'

// ---------- файл состояния ----------

const notesHead = () => `## ${tr('Заметки')}`
export const stateDir = (taskId: string) => path.join(HOME, 'state', taskId)
export const stateFile = (taskId: string) => path.join(stateDir(taskId), 'STATE.md')

type Entry = { k: string; text: string; name?: string }

/** Пересобирает файл состояния из того, что приложение знает о задаче. Раздел «Заметки» ведут агенты, он сохраняется как есть. */
export function writeState(task: Task, log: Entry[]) {
  const file = stateFile(task.id)
  let notes = ''
  try {
    const old = fs.readFileSync(file, 'utf8')
    // раздел мог быть создан на другом языке интерфейса
    const m = /\n## (Заметки|Notes)\n/.exec(old)
    if (m) notes = old.slice(m.index + m[0].length).trim()
  } catch {}
  const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n).trimEnd() + '\n…' : s)
  const out = [`# ${task.title}`]
  if (task.body.trim()) out.push(`## ${tr('Детали')}\n${cut(task.body.trim(), 3000)}`)
  if (task.source?.url || task.source?.who) out.push(`## ${tr('Источник')}\n${[task.source.who && tr('Просил: {0}', task.source.who), task.source.url].filter(Boolean).join('\n')}`)
  if (task.links?.length) out.push(`## ${tr('Ссылки')}\n${task.links.map((l) => `- ${l.label}: ${l.url}`).join('\n')}`)
  if (task.run?.branch) out.push(`## ${tr('Код')}\n${tr('Ветка: {0}', task.run.branch)}\n${tr('Рабочая копия: {0}', task.run.worktree)}`)
  if (task.plan?.text) out.push(`## ${tr('План')}\n${cut(task.plan.text.trim(), 6000)}`)
  if (task.subtasks?.length) out.push(`## ${tr('Части')}\n${task.subtasks.map((s, i) => `${i + 1}. [${{ todo: ' ', doing: '~', done: 'x', failed: '!' }[s.status]}] ${s.title}`).join('\n')}`)

  // ход работы: реплики владельца и итоги агентов по порядку; служебное и ход инструментов сюда не идут
  const journal: string[] = []
  let who = 'Агент'
  for (const e of log) {
    if (e.k === 'system' && e.name === 'agent') who = e.text === 'План' || e.text === 'Plan' ? who : e.text
    else if (e.k === 'user' && !e.name) journal.push(`**${tr('Владелец')}:** ${cut(e.text.trim(), 1200)}`)
    else if (e.k === 'system' && !e.name) journal.push(`_${cut(e.text.trim(), 400)}_`)
    else if (e.k === 'result' && e.text.trim()) journal.push(`**${who}:**\n${cut(e.text.trim(), 2500)}`)
  }
  if (journal.length) out.push(`## ${tr('Ход работы')}\n${journal.slice(-14).join('\n\n')}`)
  out.push(`${notesHead()}\n${notes}`)
  fs.mkdirSync(stateDir(task.id), { recursive: true })
  fs.writeFileSync(file, out.join('\n\n') + '\n')
  return file
}

export const statePrompt = (taskId: string) =>
  `## Файл состояния\n${stateFile(taskId)}\nПрочитай его перед работой: там план, части, решения владельца и итоги прошлых шагов. В раздел «${tr('Заметки')}» в конце дописывай то, что пригодится следующему, кто возьмёт задачу: найденные места в коде, принятые решения, что не сработало. Остальные разделы ведёт приложение, их не правь. Файл лежит вне репозитория и в коммиты не попадает.`

// ---------- снимки рабочей копии и запрет на тесты ----------

const sh = (cwd: string, cmd: string, args: string[], env?: NodeJS.ProcessEnv) =>
  new Promise<string>((resolve, reject) =>
    execFile(cmd, args, { cwd, env: env ?? process.env, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => (err ? reject(new Error((stderr || err.message).trim())) : resolve(stdout.trim()))),
  )

/** Снимок всей рабочей копии (и неотслеживаемых файлов) деревом git; сама копия и её индекс не меняются. */
export async function snapshot(dir: string): Promise<string | undefined> {
  const tmp = path.join(os.tmpdir(), `combaine-index-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)
  try {
    const index = path.resolve(dir, await sh(dir, 'git', ['rev-parse', '--git-path', 'index']))
    if (fs.existsSync(index)) fs.copyFileSync(index, tmp)
    const env = { ...process.env, GIT_INDEX_FILE: tmp }
    await sh(dir, 'git', ['add', '-A'], env)
    return await sh(dir, 'git', ['write-tree'], env)
  } catch {
    return undefined
  } finally {
    fs.rmSync(tmp, { force: true })
  }
}

const TEST = /(^|\/)(tests?|__tests__|spec|testdata|__snapshots__)\/|(^|\/)test_[^/]+\.py$|_test\.(go|py|rb|exs?)$|\.(test|spec)\.[cm]?[jt]sx?$|Tests?\.(java|kt|swift|cs)$|_spec\.rb$|(^|\/)conftest\.py$/
export const isTest = (file: string) => TEST.test(file)

/** Что агент поменял за запуск; правки тестов откатывает к снимку, если у агента нет права на тесты. */
export async function guardTests(dir: string, before: string | undefined, agent: Agent): Promise<{ changed: boolean; reverted: string[] }> {
  const after = before && (await snapshot(dir))
  if (!before || !after || before === after) return { changed: false, reverted: [] }
  const lines = (await sh(dir, 'git', ['diff', '--name-status', '--no-renames', before, after])).split('\n').filter(Boolean)
  const reverted: string[] = []
  if (!agent.tests) {
    for (const line of lines) {
      const [status, file] = line.split('\t')
      if (!isTest(file)) continue
      try {
        if (status === 'A') fs.rmSync(path.join(dir, file), { force: true })
        else await sh(dir, 'git', ['restore', `--source=${before}`, '--worktree', '--', file])
        reverted.push(file)
      } catch {}
    }
  }
  return { changed: lines.length > reverted.length, reverted }
}

// ---------- машинная проверка ----------

const has = (dir: string, f: string) => fs.existsSync(path.join(dir, f))

/** Команда проверки: заданная у проекта или подобранная по файлам репозитория. Пустая строка — проверять нечем. */
export function checkCommand(dir: string, projectId?: string): string {
  const own = data.projects.find((p) => p.id === projectId)?.check?.trim()
  if (own) return own === '-' ? '' : own
  if (has(dir, 'go.mod')) return 'go build ./... && go vet ./... && go test ./...'
  if (has(dir, 'Cargo.toml')) return 'cargo build && cargo test'
  if (has(dir, 'package.json')) {
    let scripts: Record<string, string> = {}
    try { scripts = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).scripts ?? {} } catch {}
    const pm = has(dir, 'pnpm-lock.yaml') ? 'pnpm' : has(dir, 'yarn.lock') ? 'yarn' : has(dir, 'bun.lockb') || has(dir, 'bun.lock') ? 'bun' : 'npm'
    const steps = ['typecheck', 'build', 'test'].filter((s) => scripts[s] && !/no test specified/.test(scripts[s])).map((s) => `${pm} run ${s}`)
    if (!steps.length) return ''
    // рабочая копия новая, зависимостей в ней ещё нет
    const lock = has(dir, 'package-lock.json') || pm !== 'npm'
    const install = pm === 'npm' ? (lock ? 'npm ci' : 'npm install --no-package-lock') : pm === 'bun' ? 'bun install' : `${pm} install --frozen-lockfile`
    return (has(dir, 'node_modules') ? '' : `${install} && `) + steps.join(' && ')
  }
  if (has(dir, 'Makefile') && /^test:/m.test(fs.readFileSync(path.join(dir, 'Makefile'), 'utf8'))) return 'make test'
  if (has(dir, 'pytest.ini') || has(dir, 'pyproject.toml') || has(dir, 'tox.ini')) return 'python3 -m pytest -q'
  return ''
}

/** Запускает проверку в рабочей копии. Возвращает хвост вывода, если она упала. */
export function runCheck(dir: string, cmd: string, onChild: (c: ChildProcess) => void): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    // приложение, открытое из Finder, не знает PATH из профиля оболочки, а go, npm и прочие живут там
    const shell = process.env.SHELL || '/bin/zsh'
    const rc = /zsh$/.test(shell) ? '[ -f ~/.zshrc ] && source ~/.zshrc >/dev/null 2>&1; ' : ''
    const child = spawn(shell, ['-lc', `${rc}${cmd}`], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CI: '1' } })
    onChild(child)
    let out = ''
    const add = (d: string) => (out = (out + d).slice(-12000))
    child.stdout!.setEncoding('utf8').on('data', add)
    child.stderr!.setEncoding('utf8').on('data', add)
    const timer = setTimeout(() => (add('\nПроверка шла дольше 20 минут и остановлена.'), child.kill('SIGKILL')), 20 * 60_000)
    const end = (ok: boolean) => (clearTimeout(timer), resolve({ ok, out: out.trim() }))
    child.on('error', (e) => (add(`\n${e.message}`), end(false)))
    child.on('close', (code) => end(code === 0))
  })
}
