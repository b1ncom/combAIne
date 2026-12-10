import { tr } from './store.ts'
import fs from 'node:fs'
import path from 'node:path'
import { diff, git, type DiffFile } from './git.ts'
import { data, HOME, touch, type Task } from './store.ts'

/** Просмотр кода задачи: дерево проекта, файлы, переход к определению и принятие правок по кускам. */
const MAX = 1_500_000
const baseFile = (id: string) => path.join(HOME, 'review', `${id}.json`)

export function codeDir(task: Task): string {
  const w = task.run?.worktree
  if (w && fs.existsSync(w)) return w
  const dir = task.run?.repo ?? data.projects.find((p) => p.id === task.projectId)?.path
  if (!dir || !fs.existsSync(dir)) throw new Error(tr('У задачи нет репозитория'))
  return dir
}
const live = (task: Task) => !!task.run?.worktree && fs.existsSync(task.run.worktree)

function safe(dir: string, p: string) {
  const full = path.resolve(dir, p)
  if (full !== dir && !full.startsWith(dir + path.sep)) throw new Error(tr('Путь вне репозитория'))
  if (full.split(path.sep).includes('.git')) throw new Error(tr('Служебная папка git'))
  return full
}

/** Принятые владельцем куски: с ними сравнивается работа агента, поэтому принятое больше не показывается как правка. */
function baseline(id: string): Record<string, string> {
  try { return JSON.parse(fs.readFileSync(baseFile(id), 'utf8')) } catch { return {} }
}
function saveBaseline(id: string, b: Record<string, string>) {
  fs.mkdirSync(path.dirname(baseFile(id)), { recursive: true })
  fs.writeFileSync(baseFile(id), JSON.stringify(b))
}
export const clearBaseline = (id: string) => fs.rmSync(baseFile(id), { force: true })

export async function pending(task: Task): Promise<DiffFile[]> {
  if (!task.run?.repo || !task.run.baseSha) return []
  const b = baseline(task.id)
  const files = await diff(task.run as any)
  // файл, который агент не трогал относительно базы, но владелец что-то в нём принимал и потом отклонил
  return files.map((f) => (f.path in b && !f.skipped ? { ...f, before: b[f.path] } : f)).filter((f) => f.skipped || f.before !== f.after)
}

const SYMBOL = /^[A-Za-z_$][\w$]{0,120}$/
type Hit = { path: string; line: number; col: number; text: string }
async function grep(dir: string, args: string[], name: string, limit: number): Promise<Hit[]> {
  const out = await git(dir, ['grep', '-n', '-I', '--untracked', ...args, '--', '.', ':!*.min.js', ':!*.lock', ':!*.map'], { raw: true }).catch(() => '')
  const hits: Hit[] = []
  const word = new RegExp(`(^|[^\\w$])${name.replace(/\$/g, '\\$')}(?![\\w$])`)
  for (const l of out.split('\n')) {
    const m = /^([^:]+):(\d+):(.*)$/.exec(l)
    if (!m) continue
    const w = word.exec(m[3])
    hits.push({ path: m[1], line: Number(m[2]), col: w ? w.index + w[1].length + 1 : 1, text: m[3].trim().slice(0, 200) })
    if (hits.length >= limit) break
  }
  return hits
}

export async function code(task: Task, body: any): Promise<unknown> {
  const dir = codeDir(task)
  const op = String(body.op ?? '')
  if (op === 'tree') {
    const out = await git(dir, ['ls-files', '-co', '--exclude-standard', '-z'], { raw: true })
    return { files: out.split('\0').filter(Boolean).slice(0, 40000), root: path.basename(task.run?.repo ?? dir), branch: task.run?.branch }
  }
  if (op === 'read') {
    const paths: string[] = (Array.isArray(body.paths) ? body.paths : [body.path]).map(String).slice(0, 80)
    const files: Record<string, { content: string; skipped?: string }> = {}
    for (const p of paths) {
      try {
        const full = safe(dir, p)
        const st = fs.statSync(full)
        if (st.size > MAX) files[p] = { content: '', skipped: 'слишком большой файл' }
        else {
          const content = fs.readFileSync(full, 'utf8')
          files[p] = content.slice(0, 8000).includes('\u0000') ? { content: '', skipped: 'бинарный файл' } : { content }
        }
      } catch {
        files[p] = { content: '', skipped: 'файла нет' }
      }
    }
    return { files }
  }
  if (op === 'search') {
    const q = String(body.q ?? '').slice(0, 200)
    if (q.trim().length < 2) return { hits: [] }
    const out = await git(dir, ['grep', '-n', '-I', '-i', '-F', '--untracked', '--column', '--max-count', '20', '-e', q, '--', '.', ':!*.min.js', ':!*.lock', ':!*.map'], { raw: true }).catch(() => '')
    const hits: Hit[] = []
    for (const l of out.split('\n')) {
      const m = /^([^:]+):(\d+):(\d+):(.*)$/.exec(l)
      if (!m) continue
      const col = Number(m[3])
      // строка обрезается вокруг совпадения, чтобы оно было видно в узкой колонке
      const from = Math.max(0, col - 1 - 24)
      hits.push({ path: m[1], line: Number(m[2]), col, text: (from ? '…' : '') + m[4].slice(from, from + 160).trimEnd() })
      if (hits.length >= 400) break
    }
    return { hits, more: hits.length >= 400 }
  }
  if (op === 'def' || op === 'refs') {
    const name = String(body.name ?? '')
    if (!SYMBOL.test(name)) return { hits: [] }
    const n = name.replace(/\$/g, '\\$')
    const B = '(^|[^[:alnum:]_$])'
    const E = '([^[:alnum:]_$]|$)'
    let hits: Hit[]
    if (op === 'refs') hits = await grep(dir, ['-w', '-F', '-e', name], name, 200)
    else {
      hits = await grep(dir, ['-E',
        '-e', `${B}(def|class|func|function|fn|type|interface|struct|enum|trait|module|object|const|let|var|val|namespace|macro_rules!)[[:space:]]+\\*?${n}${E}`,
        '-e', `${B}func[[:space:]]*\\([^)]*\\)[[:space:]]*${n}[[:space:]]*[(\\[]`,
        '-e', `^[[:space:]]*(export[[:space:]]+)?(public|private|protected|static|async|readonly|override|abstract|[[:space:]])*${n}[[:space:]]*(<[^>]*>)?\\([^)]*\\)[[:space:]]*(:[^{;]+)?\\{[[:space:]]*$`,
        '-e', `^${n}[[:space:]]*(:[^=]+)?=[^=]`,
        '-e', `^[[:space:]]+${n}[[:space:]]*[:=][[:space:]]*(async[[:space:]]+)?(function|\\([^)]*\\)[[:space:]]*=>|[[:alnum:]_]+[[:space:]]*=>|lambda)`,
      ], name, 60)
      const here = String(body.path ?? '')
      const test = (p: string) => Number(/(^|\/)(tests?|__tests__|spec|mocks?)\/|[._](test|spec)\./.test(p))
      hits.sort((a, b) => Number(b.path === here) - Number(a.path === here) || test(a.path) - test(b.path))
    }
    return { hits }
  }
  if (task.status === 'running') throw new Error(tr('Агент сейчас работает в этих файлах. Дождитесь, когда закончит.'))
  if (op === 'accept') {
    // кусок принят: теперь он часть того, с чем сравниваем
    const b = baseline(task.id)
    b[String(body.path)] = String(body.content ?? '')
    saveBaseline(task.id, b)
    return { ok: true }
  }
  if (op === 'commit') {
    // принять всё: коммит в ветке агента, рабочая копия и сама задача остаются — с ней можно работать дальше
    if (!live(task) || !task.run) throw new Error(tr('Рабочей копии агента нет: коммитить нечего'))
    await git(dir, ['add', '-A'])
    const dirty = await git(dir, ['status', '--porcelain'])
    if (dirty) await git(dir, ['commit', '-m', String(body.message || task.title).slice(0, 200)])
    task.run.baseSha = await git(dir, ['rev-parse', 'HEAD'])
    clearBaseline(task.id)
    touch()
    return { ok: true, committed: !!dirty, branch: task.run.branch }
  }
  if (op === 'write') {
    if (!live(task)) throw new Error(tr('Рабочая копия агента уже убрана: правки приняты или отменены'))
    const full = safe(dir, String(body.path))
    if (body.content === null) fs.rmSync(full, { force: true })
    else {
      fs.mkdirSync(path.dirname(full), { recursive: true })
      fs.writeFileSync(full, String(body.content))
    }
    return { ok: true }
  }
  throw new Error(tr('Неизвестная операция'))
}
