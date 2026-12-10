import { tr } from './store.ts'
// Плагины: папка в ~/.combaine/plugins с файлом plugin.json. Плагин может описать агентов и источники задач,
// принести серверный код (server.js: свои методы API, подписки на события, источники задач) и код интерфейса (ui.js: вкладки, панели, стили).
// Код плагина выполняется с правами приложения, поэтому плагин ставится выключенным и включается владельцем.
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { logEvent, startRun } from './agent.ts'
import { claudeJson } from './collect.ts'
import { bus, data, getTask, HOME, newId, note, touch, type Agent, type Collector, type Task } from './store.ts'

export const PLUGINS = path.join(HOME, 'plugins')
const MANIFEST = 'plugin.json'

type Field = { key: string; label?: string; secret?: boolean }
type Manifest = { config?: Field[]; name: string; version?: string; description?: string; author?: string; homepage?: string; agents?: any[]; sources?: Record<string, any> }
export type PluginInfo = { /** есть серверный код и код интерфейса */ server: boolean; ui: boolean; config: { key: string; label: string; secret: boolean; value: string; set: boolean }[]; id: string; name: string; version?: string; description?: string; author?: string; homepage?: string; enabled: boolean; git: boolean; agents: string[]; sources: string[]; error?: string }

const slug = (s: string) => s.toLowerCase().replace(/\.git$/, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40)
const str = (v: unknown, max: number) => String(v ?? '').slice(0, max)

function read(id: string): Manifest {
  const file = path.join(PLUGINS, id, MANIFEST)
  if (!fs.existsSync(file)) throw new Error(tr('В плагине нет файла {0}', MANIFEST))
  let m: any
  try { m = JSON.parse(fs.readFileSync(file, 'utf8')) } catch (e: any) { throw new Error(tr('{0} не читается: {1}', MANIFEST, e.message)) }
  if (!m || typeof m !== 'object' || typeof m.name !== 'string' || !m.name.trim()) throw new Error(tr('В {0} нет поля name', MANIFEST))
  if (m.agents !== undefined && !Array.isArray(m.agents)) throw new Error(tr('agents должен быть списком'))
  if (m.sources !== undefined && (typeof m.sources !== 'object' || Array.isArray(m.sources))) throw new Error(tr('sources должен быть объектом'))
  return m
}

const ids = () => (fs.existsSync(PLUGINS) ? fs.readdirSync(PLUGINS).filter((d) => !d.startsWith('.') && fs.statSync(path.join(PLUGINS, d)).isDirectory()) : [])

export function listPlugins(): PluginInfo[] {
  return ids().map((id) => {
    const enabled = !!data.plugins?.[id]?.enabled
    const git = fs.existsSync(path.join(PLUGINS, id, '.git'))
    try {
      const m = read(id)
      const values = data.plugins?.[id]?.config ?? {}
      const config = (Array.isArray(m.config) ? m.config : []).filter((f) => f && typeof f.key === 'string').map((f) => ({ key: f.key, label: str(f.label || f.key, 80), secret: !!f.secret, value: f.secret ? '' : (values[f.key] ?? ''), set: !!values[f.key] }))
      return { server: !!serverFile(id), ui: fs.existsSync(path.join(PLUGINS, id, 'ui.js')), config, error: live.get(id)?.error, id, name: str(m.name, 80), version: m.version && str(m.version, 20), description: m.description && str(m.description, 400), author: m.author && str(m.author, 80), homepage: /^https?:\/\//.test(String(m.homepage)) ? str(m.homepage, 300) : undefined, enabled, git, agents: (m.agents ?? []).map((a) => str(a?.name, 80)), sources: Object.values(m.sources ?? {}).map((s: any) => str(s?.name, 80)) }
    } catch (e: any) {
      return { server: false, ui: false, config: [], id, name: id, enabled, git, agents: [], sources: [], error: e.message }
    }
  })
}

/** Убирает всё, что плагин добавил. Агент, занятый в схеме, остаётся без пометки плагина: схему ломать нельзя. */
function strip(id: string) {
  const used = new Set((data.pipelines ?? []).flatMap((p) => p.nodes.map((n) => n.agentId)))
  data.agents = data.agents.filter((a) => a.plugin !== id || (used.has(a.id) && (delete a.plugin, true)))
  for (const [k, c] of Object.entries(data.settings.collectors)) if (c.plugin === id) delete data.settings.collectors[k]
}

function apply(id: string) {
  const m = read(id)
  strip(id)
  for (const a of m.agents ?? []) {
    if (!a?.name) continue
    const agent: Agent = {
      id: `p-${id}-${slug(str(a.id || a.name, 40)) || data.agents.length}`, name: str(a.name, 80), about: str(a.about, 200), prompt: str(a.prompt, 20000),
      model: str(a.model || 'sonnet', 60), autonomy: ['plan', 'edits', 'full'].includes(a.autonomy) ? a.autonomy : 'plan', types: [], connectors: {}, ...(a.tests ? { tests: true } : {}), plugin: id,
    }
    if (!data.agents.some((x) => x.id === agent.id)) data.agents.push(agent)
  }
  for (const [key, s] of Object.entries(m.sources ?? {})) {
    if (!s?.name || !s.prompt) continue
    // источник приходит выключенным и без коннекторов: что ему читать, решает владелец
    const c: Collector = { name: str(s.name, 80), enabled: false, everyMin: Math.max(0, Number(s.everyMin) || 60), prompt: str(s.prompt, 8000), connectors: {}, ...(s.rules ? { rules: str(s.rules, 8000) } : {}), plugin: id }
    data.settings.collectors[`p-${id}-${slug(key) || 'source'}`] = c
  }
}

export async function setPlugin(id: string, enabled: boolean) {
  if (!ids().includes(id)) throw new Error(tr('Плагин не найден'))
  if (enabled) apply(id)
  else strip(id)
  ;(data.plugins ??= {})[id] = { ...data.plugins![id], enabled }
  deactivate(id)
  if (enabled) await activate(id)
  note(tr('Плагин {0} {1}', id, enabled ? tr('включён') : tr('выключен')))
  touch()
  return listPlugins()
}

const run = (cmd: string, args: string[], cwd?: string) =>
  new Promise<string>((resolve, reject) => execFile(cmd, args, { cwd, timeout: 120_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (err, out, stderr) => (err ? reject(new Error((stderr || err.message).trim().slice(-400))) : resolve(out.trim()))))

/** Ставит плагин из git-репозитория (https) или из папки на диске. Ставится выключенным: сначала посмотреть, что внутри. */
export async function installPlugin(from: string) {
  const src = from.trim()
  if (!src) throw new Error(tr('Укажите адрес репозитория или папку'))
  fs.mkdirSync(PLUGINS, { recursive: true })
  const remote = /^https:\/\/[^\s]+$/.test(src)
  const local = !remote && path.resolve(src.replace(/^~(?=\/|$)/, process.env.HOME || '~'))
  if (!remote && !(local && fs.existsSync(path.join(local, MANIFEST)))) throw new Error(tr('Нужен адрес git-репозитория (https://…) или папка, в которой лежит {0}', MANIFEST))
  const id = slug(path.basename(remote ? new URL(src).pathname : (local as string))) || 'plugin'
  const dir = path.join(PLUGINS, id)
  if (fs.existsSync(dir)) throw new Error(tr('Плагин «{0}» уже установлен', id))
  try {
    // хуки и подмодули чужого репозитория не выполняются: нужен только файл описания
    if (remote) await run('git', ['-c', 'core.hooksPath=/dev/null', 'clone', '--depth', '1', '--no-recurse-submodules', src, dir])
    else fs.cpSync(local as string, dir, { recursive: true, filter: (f) => !/(^|\/)(\.git|node_modules)(\/|$)/.test(path.relative(local as string, f)) })
    read(id)
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true })
    throw e
  }
  note(tr('Плагин {0} установлен', id))
  return listPlugins()
}

export async function updatePlugin(id: string) {
  const dir = path.join(PLUGINS, id)
  if (!ids().includes(id) || !fs.existsSync(path.join(dir, '.git'))) throw new Error(tr('Обновлять можно плагин, поставленный из git'))
  await run('git', ['-c', 'core.hooksPath=/dev/null', 'pull', '--ff-only'], dir)
  if (data.plugins?.[id]?.enabled) apply(id), deactivate(id), await activate(id), touch()
  return listPlugins()
}

export function removePlugin(id: string) {
  if (!ids().includes(id)) throw new Error(tr('Плагин не найден'))
  strip(id)
  deactivate(id)
  delete data.plugins?.[id]
  fs.rmSync(path.join(PLUGINS, id), { recursive: true, force: true })
  note(tr('Плагин {0} удалён', id))
  touch()
  return listPlugins()
}

/** Значения настроек плагина (поля описаны в plugin.json → config). Пустая строка у секрета значит «оставить прежнее». */
export async function configurePlugin(id: string, values: Record<string, unknown>) {
  if (!ids().includes(id)) throw new Error(tr('Плагин не найден'))
  const fields = read(id).config ?? []
  const p = ((data.plugins ??= {})[id] ??= { enabled: false })
  const config = { ...p.config }
  for (const f of fields) {
    if (!(f.key in values)) continue
    const v = str(values[f.key], 4000).trim()
    if (v) config[f.key] = v
    else if (!f.secret) delete config[f.key]
  }
  p.config = config
  touch()
  if (p.enabled) deactivate(id), await activate(id)
  return listPlugins()
}

// ---------- код плагина на сервере ----------

type Handler = (c: { body: any; params: string[]; query: URLSearchParams }) => unknown
type Live = { dispose: (() => void)[]; routes: [string, RegExp, Handler][]; error?: string }
const live = new Map<string, Live>()
const serverFile = (id: string) => ['server.js', 'server.mjs', 'server.ts'].map((f) => path.join(PLUGINS, id, f)).find((f) => fs.existsSync(f))
/** Методы API включённых плагинов: /api/x/<плагин>/<путь>. */
export const pluginRoutes = () => [...live.values()].flatMap((l) => l.routes)
/** Плагины с кодом интерфейса и меткой версии: по ней окно понимает, что код поменялся. */
export const pluginUi = () =>
  ids().filter((id) => data.plugins?.[id]?.enabled && fs.existsSync(path.join(PLUGINS, id, 'ui.js'))).map((id) => ({ id, v: Math.round(fs.statSync(path.join(PLUGINS, id, 'ui.js')).mtimeMs) }))

function deactivate(id: string) {
  const l = live.get(id)
  if (!l) return
  for (const d of l.dispose.reverse()) try { d() } catch {}
  live.delete(id)
}

/** То, что получает плагин в activate(ctx). Версия 1: поля добавляются, но не меняются. */
function context(id: string, l: Live) {
  const kind = `plugin:${id}`
  const store = path.join(HOME, 'plugin-data', `${id}.json`)
  const readStore = (): Record<string, unknown> => { try { return JSON.parse(fs.readFileSync(store, 'utf8')) } catch { return {} } }
  const guard = <A extends unknown[]>(what: string, fn: (...a: A) => unknown) => (...a: A) => {
    try {
      Promise.resolve(fn(...a)).catch((e) => note(tr('Плагин {0}, {1}: {2}', id, what, String(e?.message ?? e).slice(0, 200))))
    } catch (e: any) {
      note(tr('Плагин {0}, {1}: {2}', id, what, String(e?.message ?? e).slice(0, 200)))
    }
  }
  const addTask = (t: { title: string; body?: string; url?: string; who?: string; type?: Task['type']; priority?: 1 | 2 | 3; due?: string }) => {
    const title = str(t?.title, 300).trim()
    if (!title) return
    // одна и та же ссылка задачей уже была: второй раз не заводим, даже если её выкинули
    if (t.url && data.tasks.some((x) => x.source?.kind === kind && x.source.url === t.url)) return
    const now = Date.now()
    const task: Task = { id: newId(), title, body: str(t.body, 6000), type: (['review', 'reply', 'small', 'big'] as const).find((x) => x === t.type) ?? 'small', priority: ([1, 2, 3] as const).find((x) => x === t.priority) ?? 2, status: 'inbox', source: { kind, url: t.url, who: t.who }, due: /^\d{4}-\d\d-\d\d$/.test(String(t.due)) ? t.due : undefined, createdAt: now, updatedAt: now }
    data.tasks.push(task)
    bus.emit('taskCreated', task)
    touch()
    return task
  }
  const every = (ms: number, fn: () => unknown) => {
    const timer = setInterval(guard('таймер', fn), Math.max(1000, ms))
    timer.unref()
    l.dispose.push(() => clearInterval(timer))
  }
  return {
    api: 1, id, dir: path.join(PLUGINS, id),
    /** все данные приложения (задачи, агенты, настройки); после правки вызвать touch() */
    data, touch, note: (text: string, taskId?: string) => note(text, taskId),
    /** значения настроек плагина из plugin.json → config */
    config: { ...data.plugins?.[id]?.config } as Record<string, string>,
    /** своё хранилище плагина: один JSON-файл */
    storage: {
      get: (key: string) => readStore()[key],
      set: (key: string, value: unknown) => { fs.mkdirSync(path.dirname(store), { recursive: true }); fs.writeFileSync(store, JSON.stringify({ ...readStore(), [key]: value }, null, 1)) },
    },
    /** события ядра: taskCreated(task), runDone(task, run), log(taskId, event) */
    on: (event: 'taskCreated' | 'runDone' | 'log', fn: (...a: any[]) => unknown) => {
      const h = guard(event, fn)
      bus.on(event, h)
      l.dispose.push(() => bus.off(event, h))
    },
    /** свой метод API: route('GET', '/stats', fn) отвечает на /api/x/<плагин>/stats; :id в пути попадает в params */
    route: (method: string, pattern: string, fn: Handler) => void l.routes.push([method.toUpperCase(), new RegExp(`^/api/x/${id}${pattern.replace(/:id/g, '([\\w-]+)')}$`), fn]),
    every,
    addTask,
    getTask,
    /** источник задач кодом: fetch возвращает список { title, body, url, who }, новые по url попадают в инбокс */
    source: (s: { name: string; everyMin?: number; fetch: () => unknown }) => {
      const pull = async () => {
        const items = await s.fetch()
        const added = (Array.isArray(items) ? items : []).map(addTask).filter(Boolean).length
        if (added) note(tr('{0}: новых задач {1}', s.name, added))
      }
      every(Math.max(1, Number(s.everyMin) || 30) * 60_000, pull)
      const first = setTimeout(guard('источник', pull), 5000)
      first.unref()
      l.dispose.push(() => clearTimeout(first))
    },
    /** строка в чате задачи */
    say: (taskId: string, text: string) => logEvent(taskId, 'system', str(text, 4000)),
    /** отдать задачу агенту; message — поручение, agentId — кому */
    run: (taskId: string, opts: { message?: string; agentId?: string } = {}) => {
      const t = getTask(taskId)
      if (!t) throw new Error(tr('Задача не найдена'))
      return startRun(t, opts)
    },
    /** спросить модель; со schema вернётся разобранный JSON */
    ask: (prompt: string, opts: { model?: string; schema?: object; tools?: string[] } = {}) =>
      claudeJson(opts.model || 'haiku', JSON.stringify(opts.schema ?? { type: 'object', required: ['text'], properties: { text: { type: 'string' } } }), prompt, opts.tools ?? []),
  }
}
export type PluginContext = ReturnType<typeof context>

async function activate(id: string) {
  const file = serverFile(id)
  if (!file) return
  const l: Live = { dispose: [], routes: [] }
  live.set(id, l)
  try {
    const mod = await import(`${pathToFileURL(file).href}?v=${Date.now()}`)
    const start = mod.activate ?? mod.default
    if (typeof start !== 'function') throw new Error(tr('{0} должен экспортировать функцию activate(ctx)', path.basename(file)))
    const stop = await start(context(id, l))
    if (typeof stop === 'function') l.dispose.push(stop)
  } catch (e: any) {
    for (const d of l.dispose) try { d() } catch {}
    live.set(id, { dispose: [], routes: [], error: `Код плагина не запустился: ${String(e?.message ?? e).slice(0, 300)}` })
    note(tr('Плагин {0} не запустился: {1}', id, String(e?.message ?? e).slice(0, 200)))
  }
}

/** Запуск включённых плагинов при старте приложения. */
export async function startPlugins() {
  for (const id of ids()) if (data.plugins?.[id]?.enabled) await activate(id)
}

/** Файл плагина для интерфейса (ui.js, стили, картинки): только у включённого плагина и только изнутри его папки. */
export function pluginAsset(pathname: string): string | undefined {
  const m = /^\/plugins\/([a-z0-9-]+)\/(.+)$/.exec(pathname)
  if (!m || !data.plugins?.[m[1]]?.enabled) return
  const root = path.join(PLUGINS, m[1])
  const file = path.join(root, path.normalize(decodeURIComponent(m[2])))
  if (!file.startsWith(root + path.sep) || !/\.(js|mjs|css|json|svg|png|jpg|webp|woff2)$/.test(file) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return
  return file
}
