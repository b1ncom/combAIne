import { tr } from './store.ts'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { runningCount } from './agent.ts'
import { chiefBusy } from './chief.ts'
import { collecting } from './collect.ts'
import { planning } from './planner.ts'
import { data, HOME, note, touch } from './store.ts'

// Приложение правит само себя: главный агент меняет исходники, а сюда приходит за проверкой, новой версией и откатом.
// Каждая применённая версия — полная копия исходников в ~/.combaine/versions/<номер>. Данные и настройки в версии не входят.

export const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const VERSIONS = path.join(HOME, 'versions')
const PARTS = ['server', 'electron', 'web/src', 'web/index.html', 'package.json', 'tsconfig.json', 'vite.config.ts']
const KEEP = 40

export type Version = { id: number; at: number; note: string; current?: boolean }

const run = (cmd: string, args: string[], env: Record<string, string> = {}, timeout = 180_000) =>
  new Promise<{ ok: boolean; out: string }>((resolve) =>
    execFile(cmd, args, { cwd: ROOT, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ...env }, timeout, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => resolve({ ok: !err, out: `${stdout}\n${stderr}`.trim().slice(-3000) })),
  )
const bin = (name: string) => path.join(ROOT, 'node_modules', '.bin', name)
// внутри Electron process.execPath — это Electron; с ELECTRON_RUN_AS_NODE он ведёт себя как node той же версии
const node = process.execPath

export function listVersions(): Version[] {
  if (!fs.existsSync(VERSIONS)) return []
  const list = fs.readdirSync(VERSIONS).filter((d) => /^\d+$/.test(d)).map((d) => {
    try { return JSON.parse(fs.readFileSync(path.join(VERSIONS, d, 'version.json'), 'utf8')) as Version } catch { return null }
  }).filter((v): v is Version => !!v).sort((a, b) => b.id - a.id)
  return list.map((v) => ({ ...v, current: v.id === data.appVersion }))
}

function saveVersion(text: string): Version {
  const id = Math.max(0, ...listVersions().map((v) => v.id)) + 1
  const dir = path.join(VERSIONS, String(id))
  for (const p of PARTS) if (fs.existsSync(path.join(ROOT, p))) fs.cpSync(path.join(ROOT, p), path.join(dir, 'src', p), { recursive: true })
  const v = { id, at: Date.now(), note: text.slice(0, 300) }
  fs.writeFileSync(path.join(dir, 'version.json'), JSON.stringify(v))
  data.appVersion = id
  touch()
  for (const old of listVersions().slice(KEEP)) fs.rmSync(path.join(VERSIONS, String(old.id)), { recursive: true, force: true })
  return v
}

/** Первая версия — то, с чем приложение запустилось впервые: к ней всегда можно вернуться. */
export function ensureBaseline() {
  if (!listVersions().length) saveVersion('Исходная версия')
}

const freePort = () => new Promise<number>((resolve, reject) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => resolve(p)) })
  s.on('error', reject)
})

/** Проверка исходников: типы, а потом пробный запуск сервера на копии настоящих данных. Живое приложение не трогает. */
export async function checkApp(): Promise<{ ok: boolean; step?: string; error?: string }> {
  const types = await run(bin('tsc'), ['--noEmit'])
  if (!types.ok) return { ok: false, step: 'типы', error: types.out }
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'combaine-check-'))
  try {
    fs.copyFileSync(path.join(HOME, 'data.json'), path.join(home, 'data.json'))
    const port = await freePort()
    const probe = `const { ready } = await import(${JSON.stringify(path.join(ROOT, 'server/index.ts'))}); await ready;
const s = await (await fetch('http://localhost:${port}/api/state')).json();
if (!Array.isArray(s.tasks) || s.tasks.length !== ${data.tasks.length} || !s.settings?.collectors) { console.error('Данные прочитаны не полностью: задач ' + s.tasks?.length + ' вместо ${data.tasks.length}'); process.exit(2) }
process.exit(0)`
    // COMBAINE_CHECK выключает сборщики, календарь и чистку: пробный запуск ничего не читает снаружи
    const boot = await run(node, ['--input-type=module', '-e', probe], { COMBAINE_HOME: home, PORT: String(port), COMBAINE_CHECK: '1' }, 60_000)
    if (!boot.ok || /не удалось прочитать/.test(boot.out)) return { ok: false, step: 'пробный запуск на копии данных', error: boot.out || 'Сервер не поднялся за минуту' }
    return { ok: true }
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
}

const build = () => run(bin('vite'), ['build'])

/** Перезапуск только когда никто не работает: главный агент договорил, исполнители, планировщик и сборщики закончили. Иначе перезапуск обрывает их на полуслове. */
function restartSoon() {
  const started = Date.now()
  const timer = setInterval(async () => {
    const busy = chiefBusy().length || runningCount() || planning() || collecting.size
    if (busy && Date.now() - started < 30 * 60_000) return
    clearInterval(timer)
    if (!process.versions.electron) return note(tr('Новая версия собрана. Перезапустите приложение, чтобы серверная часть обновилась.'))
    const { app } = (await import('electron')).default ?? (await import('electron'))
    app.relaunch()
    app.exit(0)
  }, 1500)
}

/** Сделать текущие исходники новой версией: проверить, собрать интерфейс, сохранить копию, перезапуститься. */
export async function applyApp(text: string) {
  const check = await checkApp()
  if (!check.ok) return { applied: false, ...check }
  const built = await build()
  if (!built.ok) return { applied: false, ok: false, step: 'сборка интерфейса', error: built.out }
  const v = saveVersion(text || 'Без описания')
  note(tr('Приложение обновлено до версии {0}: {1}', v.id, v.note))
  restartSoon()
  return { applied: true, version: v.id, restart: !!process.versions.electron, note: 'Перезапуск произойдёт, когда агенты, планировщик и сборщики закончат текущую работу' }
}

/** Вернуть исходники версии. Данные, настройки и база знаний остаются как есть. */
export async function rollbackApp(id: number) {
  const src = path.join(VERSIONS, String(id), 'src')
  if (!fs.existsSync(src)) throw new Error(tr('Версии {0} нет', id))
  const stash = fs.mkdtempSync(path.join(os.tmpdir(), 'combaine-before-rollback-'))
  for (const p of PARTS) if (fs.existsSync(path.join(ROOT, p))) fs.cpSync(path.join(ROOT, p), path.join(stash, p), { recursive: true })
  const put = (from: string) => {
    for (const p of PARTS) {
      fs.rmSync(path.join(ROOT, p), { recursive: true, force: true })
      if (fs.existsSync(path.join(from, p))) fs.cpSync(path.join(from, p), path.join(ROOT, p), { recursive: true })
    }
  }
  put(src)
  // старая версия может не понимать сегодняшние данные: тогда возвращаем всё как было
  const check = await checkApp()
  const built = check.ok ? await build() : { ok: false, out: '' }
  if (!check.ok || !built.ok) {
    put(stash)
    await build()
    fs.rmSync(stash, { recursive: true, force: true })
    return { applied: false, ok: false, step: check.ok ? 'сборка интерфейса' : check.step, error: check.ok ? built.out : check.error }
  }
  fs.rmSync(stash, { recursive: true, force: true })
  data.appVersion = id
  note(tr('Приложение откатано к версии {0}', id))
  touch()
  restartSoon()
  return { applied: true, version: id, restart: !!process.versions.electron }
}
