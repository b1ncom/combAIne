import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomBytes } from 'node:crypto'

export type TaskType = 'review' | 'reply' | 'small' | 'big'
export type TaskStatus = 'inbox' | 'queue' | 'running' | 'review' | 'done' | 'dropped'
export type Autonomy = 'plan' | 'edits' | 'full'

export type Run = {
  status: 'running' | 'done' | 'failed' | 'stopped'
  sessionId?: string
  model: string
  autonomy: Autonomy
  cwd: string
  repo?: string
  worktree?: string
  branch?: string
  baseSha?: string
  agentId?: string
  agentName?: string
  startedAt: number
  endedAt?: number
  costUsd?: number
  turns?: number
  summary?: string
  error?: string
  lastLine?: string
  /** сколько раз подряд проверка (сборка, тесты) возвращала работу агенту */
  checkTries?: number
}

export type Task = {
  id: string
  title: string
  body: string
  type: TaskType
  priority: 1 | 2 | 3
  status: TaskStatus
  projectId?: string
  source?: { kind: string; url?: string; who?: string }
  agentId?: string
  due?: string
  snoozedUntil?: string
  model?: string
  autonomy?: Autonomy
  /** план от агента-планировщика: пишется после принятия задачи, в работу идёт после одобрения */
  plan?: { status: 'drafting' | 'ready' | 'approved' | 'failed'; text?: string; error?: string; at: number }
  /** пайплайн, который ведёт задачу: текущий шаг и пройденные */
  pipe?: { id: string; name: string; status: 'running' | 'waiting' | 'done' | 'stopped'; node?: string; error?: string; steps: { node: string; name: string; agentName: string; at: number; out?: string; route?: string; /** что владелец писал агенту, пока шаг ждал его решения */ talk?: string[] }[] }
  /** merge request-ы и pull request-ы по задаче: находятся сами в ответах агентов */
  links?: { url: string; label: string }[]
  /** сообщения владельца, написанные, пока агент работал: уйдут агенту, когда он закончит */
  queue?: string[]
  /** задача ждёт внешнего события: приложение само проверяет источник и снимает холд */
  hold?: { what: string; since: number; /** холд до даты (YYYY-MM-DD), а не до события */ until?: string; checkedAt?: number; error?: string }
  /** подзадачи большой задачи: их выделяет схема из плана, шаг «по частям» делает по одной */
  subtasks?: { title: string; details: string; status: 'todo' | 'doing' | 'done' | 'failed'; out?: string }[]
  run?: Run
  createdAt: number
  updatedAt: number
}

/** Шаг пайплайна: агент, задание и переходы. Переход: условие словами (пустое — «иначе») и куда: id шага, @review (владельцу) или @done (закрыть). */
export type PipeNode = { id: string; name: string; /** agent — шаг делает агент; ask — решение владельца: переходы становятся кнопками */ kind?: 'agent' | 'ask' | /** диспетчер: сам ничего не делает, по правилам решает, кому передать */ 'route' | /** агент проходит по подзадачам из плана: каждая отдельным запуском и коммитом */ 'each'; agentId: string; prompt: string; x: number; y: number; routes: { when: string; to: string }[] }
export type Pipeline = { id: string; name: string; enabled: boolean; trigger: { /** arrive — задача пришла из источника; accept — владелец принял её в очередь */ on: 'arrive' | 'accept' | 'manual'; source?: string; type?: string; /** условие словами: пайплайн берёт только подходящие задачи */ when?: string }; start: string; nodes: PipeNode[] }

export type Project = { id: string; name: string; path: string; /** команда проверки после работы агента (сборка и тесты); пусто — подобрать по репозиторию, «-» — не проверять */ check?: string }

/** Своя модель: любой сервер с Anthropic-совместимым API (например, LiteLLM). */
export type Provider = { id: string; name: string; baseUrl: string; model: string; apiKey?: string; hasKey?: boolean }

export type Settings = {
  /** откуда брать расшифровки встреч: granola | bluedot | tactiq */
  meetingSource: string
  /** заводить ли задачи из того, что я пообещал на встречах */
  meetingTasks: boolean
  /** чем делать выжимку для базы знаний: модель Claude или своя (custom:<id>) */
  summaryModel: string
  /** папка, где лежат репозитории владельца: планировщик сам находит в ней нужный */
  /** как владельца зовут в источниках (Slack, Jira): чтобы не путать его просьбы к другим с задачами для него */
  me?: string
  /** памятка всем агентам: как пользоваться инструментами владельца, чего не делать */
  agentNote?: string
  /** как называть ветки агентов: {key} — номер тикета, {slug} — название, {id} — номер задачи, {date} — день-месяц-год */
  branchTemplate?: string
  /** язык интерфейса и ответов агентов */
  lang?: 'ru' | 'en'
  reposDir?: string
  /** модель агента-планировщика */
  planModel?: string
  /** писать план сразу после принятия задачи в очередь */
  planOnAccept?: boolean
  /** сколько дней хранить записи базы знаний; 0 — бессрочно */
  retentionDays: number
  /** секретный адрес календаря в формате iCal; наружу не отдаётся */
  calendarUrl?: string
  providers: Provider[]
  chiefModel: string
  theme: 'light' | 'dark' | 'system'
  defaultModel: string
  defaultAutonomy: Autonomy
  wipLimit: number
  claudePath: string
  extraAllowedTools: string
  collectors: Record<string, Collector>
}

/** Коннектор → 'all' (все его инструменты) или список разрешённых инструментов. */
export type Connectors = Record<string, 'all' | string[]>
export type Collector = {
  /** добавлен плагином с этим id */
  plugin?: string
  /** свои правила отбора задач вместо стандартных */
  rules?: string
  /** писать ли в базу знаний контекст из прочитанных тредов и тикетов; по умолчанию да */
  saveContext?: boolean
  /** модель сборщика: Claude (haiku|sonnet|opus) или своя (custom:<id>), по умолчанию sonnet */
  model?: string
 name: string; enabled: boolean; everyMin: number; prompt: string; connectors: Connectors; allowedTools?: string }
export type Agent = { id: string; name: string; about: string; prompt: string; model: string; autonomy: Autonomy; types: TaskType[]; connectors: Connectors; /** управляет браузером Chrome владельца через расширение Claude in Chrome */ browser?: boolean; /** может писать и менять тесты; у остальных правки тестов откатываются */ tests?: boolean; /** добавлен плагином с этим id */ plugin?: string }

export const toolList = (c: Connectors = {}) =>
  Object.entries(c).flatMap(([server, v]) => (v === 'all' ? [`mcp__${server}`] : v.map((t) => `mcp__${server}__${t}`)))

const fromTools = (tools = ''): Connectors => {
  const out: Record<string, string[]> = {}
  for (const t of tools.split(/\s+/).filter(Boolean)) {
    const [, server, ...rest] = t.split('__')
    if (server) (out[server] ??= []).push(rest.join('__'))
  }
  return out
}

const defaultAgents = (): Agent[] => [
  {
    id: 'coder', name: 'Исполнитель', about: 'Пишет и правит код в своём worktree', model: 'sonnet', autonomy: 'edits', types: ['small', 'big'], connectors: {},
    prompt: 'Ты аккуратный инженер. Сначала прочитай код вокруг задачи, потом делай минимальное изменение, которое её решает. Запусти тесты или сборку, если они есть. Не трогай то, о чём не просили.',
  },
  {
    id: 'reviewer', name: 'Ревьюер', about: 'Читает чужой код и готовит комментарии', model: 'opus', autonomy: 'plan', types: ['review'], connectors: {},
    prompt: 'Ты ревьюишь чужой код. Ищи ошибки в логике, пропущенные случаи, проблемы с данными и безопасностью. Стиль не обсуждай. Результат — черновик комментариев: файл, строка, что не так, что предлагаешь. Ничего не публикуй.',
  },
  {
    id: 'writer', name: 'Помощник по ответам', about: 'Выжимка и черновик ответа', model: 'sonnet', autonomy: 'plan', types: ['reply'], connectors: {},
    prompt: 'Ты готовишь ответы за владельца. Сначала дай выжимку в 2–3 предложениях: что спрашивают и что от него нужно. Потом черновик ответа в его тоне: коротко, по делу, без канцелярита. Ничего не отправляй.',
  },
]
const defaultAgentsEn = (): Agent[] => [
  {
    id: 'coder', name: 'Developer', about: 'Writes and edits code in its own worktree', model: 'sonnet', autonomy: 'edits', types: ['small', 'big'], connectors: {},
    prompt: 'You are a careful engineer. Read the code around the task first, then make the smallest change that solves it. Run the tests or the build if there are any. Do not touch what you were not asked to.',
  },
  {
    id: 'reviewer', name: 'Reviewer', about: 'Reads code and drafts review comments', model: 'opus', autonomy: 'plan', types: ['review'], connectors: {},
    prompt: 'You review code written by others. Look for logic errors, missed cases, data and security problems. Do not discuss style. The result is a draft of comments: file, line, what is wrong, what you suggest. Publish nothing.',
  },
  {
    id: 'writer', name: 'Reply assistant', about: 'Summary and a draft reply', model: 'sonnet', autonomy: 'plan', types: ['reply'], connectors: {},
    prompt: 'You prepare replies on behalf of the owner. First a 2-3 sentence summary: what is being asked and what is needed from the owner. Then a draft reply in their tone: short, to the point. Send nothing.',
  },
]
export type CollectorState = { lastRun?: number; lastError?: string; lastAdded?: number; lastRecords?: number; lastUpdated?: number; /** сколько тредов прочитано и сколько из них оказалось новыми или с новыми ответами */ lastFound?: number; lastFresh?: number; /** начало последнего удачного сбора */ lastOkAt?: number }
export type CalEvent = { id: string; /** uid события и начало: по ним встреча узнаётся между обновлениями */ key?: string; title: string; start: string; end?: string; url?: string; /** ссылка на созвон */ join?: string; people?: string; response?: string; /** когда я подключился через CombAIne */ joinedAt?: number }
export type Activity = { t: number; text: string; taskId?: string }

/** Встреча, перенесённая из Bluedot в базу знаний. */
export type Meeting = { id: string; externalId: string; title: string; at: number; /** путь заметки внутри базы знаний */ note: string; tasks: number }
export type Chat = { id: string; title: string; sessionId?: string; createdAt: number; updatedAt: number; /** сообщения, написанные, пока главный агент отвечал */ queue?: string[] }
export type Data = { /** установленные плагины: включён или нет */ plugins?: Record<string, { enabled: boolean; config?: Record<string, string> }>; /** день последнего запуска приложения (YYYY-MM-DD): по нему видно первый запуск за день */ lastStartDay?: string; chief?: { sessionId?: string }; chats: Chat[]; meetings: Meeting[]; pipelines?: Pipeline[]; /** номер версии исходников, на которой работает приложение */ appVersion?: number; /** журнал разобранных тредов и тикетов по источникам: ключ → время последнего увиденного изменения */ threads?: Record<string, Record<string, { latest: number; seenAt: number }>>; /** когда календарь последний раз удачно прочитан */ calendarAt?: number; calendarRetryAt?: number; /** ключи удалённых собранных задач, чтобы сборщик не принёс их снова */ seen: string[]; agents: Agent[]; connectors: { servers: Record<string, string[]>; at?: number }; tasks: Task[]; projects: Project[]; settings: Settings; collectorState: Record<string, CollectorState>; events: CalEvent[]; activity: Activity[] }

/** Приписка к заданиям моделям: на каком языке отвечать. Задания написаны по-русски, для русского приписка не нужна. */
export const replyLang = () => (data.settings.lang === 'en' ? '\n\nWrite everything you return (answers, summaries, plans, task titles and descriptions) in English, even though these instructions are in Russian. Translate the section headings these instructions prescribe as well. Two fixed markers have English forms you must use: write «Tests needed:» where the instructions say «Нужны тесты:», and «Attach:» where they say «Прикрепить:».' : '\n\nОтвечай по-русски, даже если раньше в этом разговоре ты писал на другом языке.')

const EN: Record<string, string> = JSON.parse(fs.readFileSync(new URL('./en.json', import.meta.url), 'utf8'))
/** Текст для человека на выбранном языке. Русская строка в коде — исходник и ключ, английская берётся из server/en.json. */
export function tr(s: string, ...args: unknown[]): string {
  const m = data?.settings?.lang === 'en' ? (EN[s] ?? s) : s
  return args.length ? m.replace(/\{(\d+)\}/g, (_, i) => String(args[+i] ?? '')) : m
}

/** События ядра, на которые подписываются плагины: taskCreated(task), runDone(task, run), log(taskId, event). */
export const bus = new EventEmitter()

export const HOME = process.env.COMBAINE_HOME || path.join(os.homedir(), '.combaine')
/** файлы, приложенные к сообщениям: агенты читают их оттуда */
export const UPLOADS = path.join(HOME, 'uploads')
const FILE = path.join(HOME, 'data.json')

const defaultSettings = (): Settings => ({
  meetingSource: 'granola',
  meetingTasks: true,
  summaryModel: 'haiku',
  retentionDays: 60,
  providers: [],
  chiefModel: 'sonnet',
  theme: 'dark',
  defaultModel: 'sonnet',
  defaultAutonomy: 'edits',
  wipLimit: 3,
  claudePath: '',
  extraAllowedTools: '',
  collectors: {
    slack: {
      name: 'Slack', enabled: false, everyMin: 30, connectors: {},
      prompt:
        'Найди в Slack за последние 2 дня то, что требует моего действия: прямые просьбы ко мне, мои обещания, вопросы ко мне без ответа. Смотри личные сообщения, упоминания и треды с моим участием. Пропускай то, на что я уже ответил.',
      allowedTools:
        'mcp__claude_ai_Slack__slack_search_public_and_private mcp__claude_ai_Slack__slack_search_public mcp__claude_ai_Slack__slack_read_thread mcp__claude_ai_Slack__slack_read_channel mcp__claude_ai_Slack__slack_search_users mcp__claude_ai_Slack__slack_read_user_profile',
    },
    jira: {
      name: 'Jira', enabled: false, everyMin: 60, connectors: {},
      prompt:
        'Найди в Jira незакрытые тикеты, назначенные на меня, и тикеты, где меня упомянули в комментариях за последние 3 дня. Один тикет — одна задача.',
      allowedTools:
        'mcp__claude_ai_Atlassian__searchJiraIssuesUsingJql mcp__claude_ai_Atlassian__getJiraIssue mcp__claude_ai_Atlassian__atlassianUserInfo mcp__claude_ai_Atlassian__getAccessibleAtlassianResources',
    },
  },
})

fs.mkdirSync(path.join(HOME, 'logs'), { recursive: true })


const fresh = (): Data => {
  const settings = defaultSettings()
  for (const c of Object.values(settings.collectors)) (c.connectors = fromTools(c.allowedTools)), delete c.allowedTools
  // первый запуск: язык берём у системы, а стандартных агентов и задание сборщику даём на нём же
  const en = !/^ru/i.test(process.env.COMBAINE_LANG || Intl.DateTimeFormat().resolvedOptions().locale)
  settings.lang = en ? 'en' : 'ru'
  if (en) settings.collectors.slack.prompt = 'Find in Slack, over the last 2 days, what needs my action: direct requests to me, my promises, questions to me left unanswered. Look at direct messages, mentions and threads I take part in. Skip what I have already answered.'
  return { chats: [], meetings: [], seen: [], agents: en ? defaultAgentsEn() : defaultAgents(), connectors: { servers: {} }, tasks: [], projects: [], settings, collectorState: {}, events: [], activity: [] }
}

function load(): Data {
  if (!fs.existsSync(FILE)) return fresh()
  try {
    const d = JSON.parse(fs.readFileSync(FILE, 'utf8')) as Data
    const def = defaultSettings()
    const saved = d.settings?.collectors ?? {}
    d.settings = { ...def, ...d.settings, collectors: Object.fromEntries(Object.keys({ ...def.collectors, ...saved }).map((k) => [k, { ...def.collectors[k], ...saved[k] }])) }
    for (const c of Object.values(d.settings.collectors)) {
      if (c.allowedTools && !Object.keys(c.connectors ?? {}).length) c.connectors = fromTools(c.allowedTools)
      c.connectors ??= {}
      delete c.allowedTools
    }
    d.chats ??= []
    d.seen = (d.seen ?? []).map((k: string) => (k.includes('/archives/') ? sourceKey('slack', k) : k))
  if (d.threads?.slack) {
    const next: Record<string, { latest: number; seenAt: number }> = {}
    for (const [k, v] of Object.entries(d.threads.slack as Record<string, { latest: number; seenAt: number }>)) {
      const nk = k.includes('/archives/') ? sourceKey('slack', k) : k
      next[nk] = next[nk] && next[nk].latest > v.latest ? next[nk] : v
    }
    d.threads.slack = next
  }
    delete d.settings?.collectors?.calendar // календарь читается напрямую; задачи со встреч приходят из их выжимки
    d.meetings = (d.meetings ?? []).filter((m) => m.externalId)
    d.tasks ??= []
    d.projects ??= []
    if (d.chief?.sessionId) {
      // прежний единственный разговор становится первым в списке
      const old = path.join(HOME, 'logs', 'chief.jsonl')
      if (fs.existsSync(old)) fs.renameSync(old, path.join(HOME, 'logs', 'chat-main.jsonl'))
      d.chats.push({ id: 'main', title: 'Первый разговор', sessionId: d.chief.sessionId, createdAt: Date.now(), updatedAt: Date.now() })
    }
    delete d.chief
    d.agents ??= defaultAgents()
    d.connectors ??= { servers: {} }
    d.collectorState ??= {}
    d.events ??= []
    d.activity ??= []
    // после перезапуска живых процессов нет: незавершённые запуски отдаём на разбор
    for (const t of d.tasks) {
      if (t.status === 'running') {
        t.status = 'review'
        if (t.run) Object.assign(t.run, { status: 'stopped', error: 'Комбайн был перезапущен во время работы агента', endedAt: Date.now() })
      }
    }
    return d
  } catch (e: any) {
    // Файл есть, но не прочитался: не затираем его пустым состоянием, а сохраняем копию и говорим об этом.
    const copy = `${FILE}.broken-${Date.now()}`
    fs.copyFileSync(FILE, copy)
    console.error(`CombAIne: не удалось прочитать ${FILE} (${e.message}). Копия сохранена в ${copy}, начинаю с пустого состояния.`)
    return fresh()
  }
}

export const data: Data = load()

const listeners = new Set<() => void>()
export const onChange = (fn: () => void) => (listeners.add(fn), () => listeners.delete(fn))

let timer: NodeJS.Timeout | undefined
export function touch() {
  for (const fn of listeners) fn()
  clearTimeout(timer)
  timer = setTimeout(flush, 150)
}

export function flush() {
  clearTimeout(timer)
  const tmp = FILE + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 }) // внутри лежат ключи своих моделей
  fs.renameSync(tmp, FILE)
}

/** Имя модели из настроек агента → что передать claude: имя модели и окружение со своим сервером. */
export function resolveModel(id: string): { model: string; label: string; key: string; baseUrl: string; env: Record<string, string | undefined> } {
  if (!id.startsWith('custom:')) return { model: id, label: id, key: '', baseUrl: '', env: {} }
  const p = data.settings.providers.find((x) => 'custom:' + x.id === id)
  if (!p) throw new Error(tr('Модель удалена из настроек. Выберите агенту другую.'))
  if (!/^https?:\/\//.test(p.baseUrl)) throw new Error(tr('У модели «{0}» не задан адрес сервера', p.name))
  return {
    model: p.model,
    label: p.name,
    key: p.apiKey || 'none',
    baseUrl: p.baseUrl.replace(/\/+$/, '').replace(/\/v1$/, ''),
    env: {
      ANTHROPIC_BASE_URL: p.baseUrl.replace(/\/+$/, '').replace(/\/v1$/, ''),
      // Ключ идёт в x-api-key и в X-Original-Authorization, но не в Authorization: шлюз с проверкой JWT на этом заголовке отвечает 401.
      ANTHROPIC_API_KEY: p.apiKey || 'none',
      ANTHROPIC_AUTH_TOKEN: undefined,
      ANTHROPIC_CUSTOM_HEADERS: `X-Original-Authorization: Bearer ${p.apiKey || 'none'}`,
      // служебные запросы тоже идут на эту модель, а не на имена моделей Claude, которых сервер не знает
      ANTHROPIC_SMALL_FAST_MODEL: p.model,
      ANTHROPIC_DEFAULT_HAIKU_MODEL: p.model,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    },
  }
}

/** Ключ, по которому собранная задача считается той же самой: номер тикета, ссылка или название. */
// Объявлены через function: load() выше по файлу вызывает их при чтении данных, const к тому моменту ещё не создан.
export function sourceKey(source: string, url?: string, title?: string): string {
  // Slack: тред в канале узнаём по каналу и времени первого сообщения, личную переписку — целиком по собеседнику,
  // иначе один и тот же разговор приходит то ссылкой на сообщение, то ссылкой на диалог и выглядит новым.
  const s = url?.match(/\/archives\/([A-Z0-9]+)(?:\/p(\d+))?(?:.*[?&]thread_ts=(\d+)\.(\d+))?/)
  if (s) return s[1].startsWith('D') || !s[2] ? `slack:${s[1]}` : `slack:${s[1]}/${s[3] ? s[3] + s[4] : s[2]}`
  return generalKey(source, url, title)
}
function generalKey(source: string, url?: string, title?: string): string {
  return `${url ?? ''} ${title ?? ''}`.match(/\b[A-Z][A-Z0-9]+-\d+\b/)?.[0] || url || `${source}:${String(title).toLowerCase().trim()}`
}

export function note(text: string, taskId?: string) {
  data.activity.push({ t: Date.now(), text, taskId })
  if (data.activity.length > 300) data.activity.splice(0, data.activity.length - 300)
}

export const newId = () => randomBytes(5).toString('hex')
export const getTask = (id: string) => data.tasks.find((t) => t.id === id)
export const logFile = (taskId: string) => path.join(HOME, 'logs', `${taskId}.jsonl`)

/** Агент для задачи: назначенный вручную, иначе первый, кто берёт такой тип, иначе первый в списке. */
export const agentFor = (t: Task): Agent | undefined =>
  data.agents.find((a) => a.id === t.agentId) ?? data.agents.find((a) => a.types.includes(t.type)) ?? data.agents[0]
