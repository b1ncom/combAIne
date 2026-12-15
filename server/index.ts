import { tr } from './store.ts'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { claudeBin, logEvent, onLog, readLog, runningCount, startRun, stopAll, stopRun } from './agent.ts'
import { chiefBusy, chiefDelete, chiefSend, chiefStop } from './chief.ts'
import { sideAsk } from './side.ts'
import { auth, authStatus, cancelLogin, sendCode, startLogin } from './auth.ts'
import { startPlan } from './planner.ts'
import { configurePlugin, installPlugin, listPlugins, pluginAsset, pluginRoutes, pluginUi, removePlugin, setPlugin, startPlugins, updatePlugin } from './plugins.ts'
import { checkHolds, release, tryHold } from './hold.ts'
import { clearBaseline, code, pending as pendingDiff } from './code.ts'
import { decide, END_REVIEW, matchPipeline, startPipeline, talk } from './pipeline.ts'
import { applyApp, checkApp, ensureBaseline, listVersions, rollbackApp } from './selfedit.ts'
import { addRecords, contextFor, countRecords, deleteRecord, purge, recentRecords, searchRecords } from './kb.ts'
import { MEETING_SOURCES, kbGrep, kbList, kbRead, meetingSync, scheduleMeetings, syncMeetings } from './meetings.ts'
import { calendarStatus, scheduleCalendar, syncCalendar } from './ical.ts'
import { collect, collecting, refreshConnectors, schedule, DEFAULT_RULES } from './collect.ts'
import { commitAndDetach, diff, discard, git, isRepo } from './git.ts'
import { execFile } from 'node:child_process'
import { UPLOADS, data, flush, getTask, newId, note, onChange, resolveModel, sourceKey, touch, type Task, bus } from './store.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PORT = Number(process.env.PORT || 4317)
const DEV = !!process.env.DEV

class HttpError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

// ключи своих моделей наружу не отдаём: ни в интерфейс, ни главному агенту
const publicSettings = () => ({ ...data.settings, calendarUrl: undefined, providers: data.settings.providers.map(({ apiKey, ...p }) => ({ ...p, hasKey: !!apiKey })) })
// версия, на которой запущен этот процесс: после публикации новой интерфейс уже новый, а сервер ещё старый, пока не перезапустится
const bootVersion = data.appVersion
const state = () => ({ ...data, auth, sending: [...sending], pluginUi: pluginUi(), defaultRules: DEFAULT_RULES, restartPending: data.appVersion !== bootVersion, settings: publicSettings(), collecting: [...collecting], chiefBusy: chiefBusy(), calendar: { connected: !!data.settings.calendarUrl, ...calendarStatus }, meetingSync })

// ---- события для интерфейса (SSE) ----
const clients = new Set<http.ServerResponse>()
const send = (event: string, payload: unknown) => {
  const msg = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`
  for (const c of clients) c.write(msg)
}
let pending = false
onChange(() => {
  if (pending) return
  pending = true
  setTimeout(() => ((pending = false), send('state', state())), 40)
})
onLog((taskId, e) => send('log', { taskId, e }))

// ---- API ----
type Ctx = { body: any; params: string[] }
fs.mkdirSync(UPLOADS, { recursive: true })
const routes: [string, RegExp, (c: Ctx) => unknown][] = []
const route = (method: string, pattern: string, fn: (c: Ctx) => unknown) =>
  routes.push([method, new RegExp('^' + pattern.replace(/:id/g, '([\\w-]+)') + '$'), fn])

const need = (id: string): Task => {
  const t = getTask(id)
  if (!t) throw new HttpError(404, tr('Задача не найдена'))
  return t
}

const EDITABLE = ['title', 'body', 'type', 'priority', 'status', 'projectId', 'due', 'snoozedUntil', 'agentId'] as const

route('GET', '/api/state', () => state())

route('GET', '/api/claude/auth', () => authStatus())
route('POST', '/api/claude/login', ({ body }) => startLogin(['console', 'sso'].includes(body.kind) ? body.kind : 'claudeai'))
route('POST', '/api/claude/login/code', ({ body }) => sendCode(String(body.code ?? '')))
route('POST', '/api/claude/login/cancel', () => cancelLogin())

route('POST', '/api/tasks', ({ body }) => {
  const title = String(body.title ?? '').trim()
  if (!title) throw new HttpError(400, tr('Нужен заголовок'))
  const now = Date.now()
  const task: Task = {
    id: newId(), title, body: String(body.body ?? ''), type: body.type ?? 'small', priority: body.priority ?? 2,
    status: body.status === 'queue' ? 'queue' : 'inbox', projectId: body.projectId || undefined,
    source: body.source?.kind ? { kind: body.source.kind, url: body.source.url, who: body.source.who } : { kind: 'manual' }, due: body.due || undefined, createdAt: now, updatedAt: now,
  }
  data.tasks.push(task)
  bus.emit('taskCreated', task)
  touch()
  return task
})

route('PATCH', '/api/tasks/:id', ({ body, params }) => {
  const t = need(params[0])
  if ('status' in body && t.status === 'running') throw new HttpError(409, tr('Сначала остановите агента'))
  const accepted = t.status === 'inbox' && body.status === 'queue'
  for (const k of EDITABLE) if (k in body) (t as any)[k] = body[k] === '' || body[k] === null ? undefined : body[k]
  if (body.status === 'done') note(tr('Задача закрыта'), t.id)
  t.title ||= 'Без названия'
  t.body ??= ''
  t.updatedAt = Date.now()
  // подходящий пайплайн ведёт задачу сам; иначе агент сначала пишет план
  if (accepted && !t.pipe)
    matchPipeline(t, 'accept')
      .then((p) => (p ? startPipeline(t, p) : data.settings.planOnAccept !== false && !t.plan ? startPlan(t) : undefined))
      .catch((e) => note(tr('Пайплайн не запустился: {0}', e.message), t.id))
  touch()
  return t
})

route('POST', '/api/tasks/:id/plan', ({ body, params }) => {
  const t = need(params[0])
  if (t.plan?.status === 'drafting') throw new HttpError(409, tr('План уже пишется'))
  startPlan(t, typeof body.comment === 'string' ? body.comment.slice(0, 2000) : undefined)
  return t
})
route('POST', '/api/tasks/:id/plan/approve', ({ params }) => {
  const t = need(params[0])
  if (!t.plan?.text || t.plan.status === 'drafting') throw new HttpError(409, tr('Плана ещё нет'))
  t.plan = { status: 'approved', text: t.plan.text, at: Date.now() }
  t.updatedAt = Date.now()
  note(tr('План одобрен'), t.id)
  touch()
  return t
})

route('DELETE', '/api/tasks/:id', async ({ params }) => {
  const t = need(params[0])
  if (t.status === 'running') throw new HttpError(409, tr('Сначала остановите агента'))
  if (t.run?.repo && t.status !== 'done') await discard(t.run as any)
  if (t.source?.kind && t.source.kind !== 'manual') data.seen = [...new Set([...data.seen, sourceKey(t.source.kind, t.source.url, t.title)])].slice(-5000)
  data.tasks.splice(data.tasks.indexOf(t), 1)
  touch()
  return { ok: true }
})

route('POST', '/api/tasks/:id/hold', async ({ body, params }) => {
  const t = need(params[0])
  if (body.off) release(t)
  else if (typeof body.what === 'string' && body.what.trim()) {
    t.hold = { what: body.what.trim().slice(0, 300), since: Date.now(), ...(/^\d{4}-\d\d-\d\d$/.test(String(body.until)) ? { until: String(body.until) } : {}) }
    touch()
  }
  else if (body.check) await checkHolds(t)
  return t
})

// Сообщение в задачу: сервер отвечает сразу, а разбор (холд, решение по шагу схемы, запуск агента) идёт в фоне.
const sending = new Set<string>()
function sendToTask(t: Task, message: string, agentId?: string, logged = false) {
  if (message && !logged) logEvent(t.id, 'user', message)
  sending.add(t.id)
  touch()
  void (async () => {
    try {
      // «подождём X» ставит холд; если в том же сообщении есть поручение, агент его всё равно выполняет
      if (message && (await tryHold(t, message)) === 'hold') return
      // шаг схемы ждёт владельца: «идём дальше» двигает схему, остальное — разговор с агентом этого шага.
      // Если владелец сам выбрал другого агента, сообщение идёт ему.
      const picked = !!agentId && agentId !== t.run?.agentId && data.agents.some((a) => a.id === agentId)
      if (!picked && message && t.pipe?.status === 'waiting') {
        const choice = await talk(t, message)
        if (choice >= 0) return void (await decide(t, choice))
      }
      if (t.run?.repo && !(message && (t.run.sessionId || agentId))) await discard(t.run as any) // новый запуск с чистого листа
      await startRun(t, { message: message || undefined, agentId, logged: true })
    } catch (e: any) {
      logEvent(t.id, 'error', e.message)
      note(tr('Не получилось передать сообщение агенту: {0}', e.message), t.id)
    } finally {
      sending.delete(t.id)
      touch()
    }
  })()
}
const busyTask = (t: Task) => t.status === 'running' || sending.has(t.id)

route('POST', '/api/tasks/:id/run', ({ body, params }) => {
  const t = need(params[0])
  const message = typeof body.message === 'string' ? body.message.trim() : ''
  const agentId = typeof body.agentId === 'string' ? body.agentId : undefined
  if (busyTask(t)) {
    if (!message) throw new HttpError(409, tr('Агент уже работает'))
    // вопрос по ходу работы получает ответ сразу, поручение встаёт в очередь; агент не прерывается
    void sideAsk(t, message.slice(0, 20000)).then((answered) => {
      if (answered) return
      ;(t.queue ??= []).push(message.slice(0, 20000))
      touch()
      if (!busyTask(t)) bus.emit('runDone', t, t.run)
    })
    return t
  }
  if (runningCount() >= data.settings.wipLimit)
    throw new HttpError(409, tr('В работе уже {0} из {1}. Дождитесь результата или поднимите лимит.', runningCount(), data.settings.wipLimit))
  // то, что осталось в очереди после остановки агента, уходит вместе с новым сообщением
  const queued = t.queue ?? []
  t.queue = undefined
  for (const q of queued) logEvent(t.id, 'user', q)
  if (message) logEvent(t.id, 'user', message)
  sendToTask(t, [...queued, message].filter(Boolean).join('\n\n'), agentId, true)
  return t
})

// Правка своего сообщения: агент останавливается, исправленный текст уходит вместо старого.
// Старое сообщение в разговоре скрывается отметкой «edited» с его номером.
route('POST', '/api/tasks/:id/edit', ({ body, params }) => {
  const t = need(params[0])
  const text = String(body.text ?? '').trim().slice(0, 20000)
  if (!text) throw new HttpError(400, tr('Пустое сообщение'))
  if (Number.isInteger(body.index)) logEvent(t.id, 'system', String(body.index), 'edited')
  if (t.status === 'running' && !sending.has(t.id)) {
    // уйдёт сразу после остановки, первым в очереди
    ;(t.queue ??= []).unshift(text)
    touch()
    stopRun(t, true)
    return t
  }
  if (busyTask(t)) return ((t.queue ??= []).unshift(text), touch(), t)
  logEvent(t.id, 'user', text)
  sendToTask(t, text, undefined, true)
  return t
})

route('PATCH', '/api/tasks/:id/queue', ({ body, params }) => {
  const t = need(params[0])
  const i = Number(body.index)
  if (!t.queue || !(i >= 0 && i < t.queue.length)) throw new HttpError(404, tr('Этого сообщения уже нет в очереди'))
  const text = String(body.text ?? '').trim()
  if (text) t.queue[i] = text.slice(0, 20000)
  else t.queue.splice(i, 1)
  if (!t.queue.length) t.queue = undefined
  touch()
  return t
})

// агент закончил или его остановили: накопившиеся сообщения уходят ему одним сообщением
bus.on('runDone', (t: Task) => setTimeout(() => {
  if (!t.queue?.length || busyTask(t)) return
  const queued = t.queue
  t.queue = undefined
  for (const q of queued) logEvent(t.id, 'user', q)
  sendToTask(t, queued.join('\n\n'), undefined, true)
}, 100))

route('POST', '/api/chief/chats/:id/edit', ({ body, params }) => {
  const c = data.chats.find((x) => x.id === params[0])
  if (!c) throw new HttpError(404, tr('Разговор не найден'))
  const text = String(body.text ?? '').trim().slice(0, 20000)
  if (!text) throw new HttpError(400, tr('Пустое сообщение'))
  if (Number.isInteger(body.index)) logEvent('chat-' + c.id, 'system', String(body.index), 'edited')
  if (chiefBusy().includes(c.id)) return ((c.queue ??= []).unshift(text), touch(), chiefStop(c.id, true), c)
  chiefSend(text, c.id)
  return c
})

route('PATCH', '/api/chief/chats/:id/queue', ({ body, params }) => {
  const c = data.chats.find((x) => x.id === params[0])
  const i = Number(body.index)
  if (!c?.queue || !(i >= 0 && i < c.queue.length)) throw new HttpError(404, tr('Этого сообщения уже нет в очереди'))
  const text = String(body.text ?? '').trim()
  if (text) c.queue[i] = text.slice(0, 20000)
  else c.queue.splice(i, 1)
  if (!c.queue.length) c.queue = undefined
  touch()
  return c
})

route('POST', '/api/tasks/:id/stop', ({ params }) => {
  stopRun(need(params[0]))
  return { ok: true }
})

route('GET', '/api/tasks/:id/log', ({ params }) => readLog(params[0].startsWith('chat-') ? params[0] : need(params[0]).id))

route('GET', '/api/tasks/:id/diff', async ({ params }) => {
  const t = need(params[0])
  if (!t.run?.repo || !t.run.baseSha) return { files: [] }
  return { files: await pendingDiff(t), branch: t.run.branch }
})

route('POST', '/api/tasks/:id/code', async ({ body, params }) => {
  try {
    return await code(need(params[0]), body)
  } catch (e: any) {
    throw e instanceof HttpError ? e : new HttpError(400, e.message)
  }
})

// вернуть закрытую задачу в работу: ветка агента на месте, поднимаем для неё рабочую копию заново
route('POST', '/api/tasks/:id/reopen', async ({ params }) => {
  const t = need(params[0])
  if (t.status !== 'done' && t.status !== 'dropped') return t
  const r = t.run
  if (r?.repo && r.branch && r.worktree && !fs.existsSync(r.worktree)) {
    fs.mkdirSync(path.dirname(r.worktree), { recursive: true })
    await git(r.repo, ['worktree', 'prune']).catch(() => {})
    await git(r.repo, ['worktree', 'add', r.worktree, r.branch]).catch((e: any) => { throw new HttpError(400, tr('Не удалось поднять ветку {0}: {1}', r.branch, e.message)) })
    r.baseSha = await git(r.worktree, ['rev-parse', 'HEAD'])
  }
  t.status = r ? 'review' : 'queue'
  t.updatedAt = Date.now()
  note(tr('Задача возвращена в работу'), t.id)
  touch()
  return t
})

route('POST', '/api/tasks/:id/accept', async ({ params }) => {
  const t = need(params[0])
  if (t.status === 'running') throw new HttpError(409, tr('Сначала остановите агента'))
  if (t.run?.repo && t.run.worktree) await commitAndDetach(t.run as any, t.title)
  clearBaseline(t.id)
  note(t.run?.branch ? tr('Принято, ветка {0}', t.run.branch) : tr('Задача закрыта'), t.id)
  if (t.status !== 'done') addRecords([{ type: 'fact', topic: 'Задача', text: `Задача «${t.title}» закрыта ${new Date().toLocaleDateString('ru')}.${t.run?.summary ? ` Итог: ${t.run.summary.replace(/\s+/g, ' ').slice(0, 700)}` : ''}${t.run?.branch ? ` Ветка ${t.run.branch}.` : ''}`, url: t.source?.url, title: t.title }], { kind: 'task', title: t.title, url: t.source?.url, at: Date.now() })
  t.status = 'done'
  t.updatedAt = Date.now()
  touch()
  return t
})

route('POST', '/api/tasks/:id/discard', async ({ params }) => {
  const t = need(params[0])
  if (t.status === 'running') throw new HttpError(409, tr('Сначала остановите агента'))
  if (t.run?.repo) await discard(t.run as any)
  t.run = undefined
  t.status = 'queue'
  t.updatedAt = Date.now()
  touch()
  return t
})

route('POST', '/api/projects', async ({ body }) => {
  const p = path.resolve(String(body.path ?? '').trim().replace(/^~(?=\/|$)/, process.env.HOME || '~'))
  if (!fs.existsSync(p)) throw new HttpError(400, tr('Папка не найдена: {0}', p))
  if (!(await isRepo(p))) throw new HttpError(400, tr('В этой папке нет git-репозитория'))
  if (data.projects.some((x) => x.path === p)) throw new HttpError(409, tr('Этот проект уже добавлен'))
  const project = { id: newId(), name: String(body.name || path.basename(p)), path: p }
  data.projects.push(project)
  touch()
  return project
})

route('PATCH', '/api/projects/:id', ({ params, body }) => {
  const p = data.projects.find((x) => x.id === params[0])
  if (!p) throw new HttpError(404, tr('Проект не найден'))
  if (typeof body.check === 'string') p.check = body.check.trim().slice(0, 500) || undefined
  touch()
  return p
})

route('DELETE', '/api/projects/:id', ({ params }) => {
  data.projects = data.projects.filter((p) => p.id !== params[0])
  touch()
  return { ok: true }
})

route('PATCH', '/api/settings', ({ body }) => {
  if (Array.isArray(body.providers)) {
    const old = data.settings.providers
    body.providers = body.providers.map((p: any) => ({
      id: String(p.id || newId()), name: String(p.name || 'Своя модель'), baseUrl: String(p.baseUrl ?? '').trim(), model: String(p.model ?? '').trim(),
      apiKey: p.apiKey ? String(p.apiKey) : old.find((o) => o.id === p.id)?.apiKey, // пустой ключ в запросе значит «оставить прежний»
    }))
  }
  if ('calendarUrl' in body) {
    const url = String(body.calendarUrl ?? '').trim().replace(/^webcal:/, 'https:')
    if (url && !/^https:\/\/calendar\.google\.com\/calendar\/ical\/.+\.ics$/.test(url)) throw new HttpError(400, tr('Это не секретный адрес Google Calendar. Он начинается с https://calendar.google.com/calendar/ical/ и кончается на .ics'))
    body.calendarUrl = url || undefined
    if (!url) (data.events = []), Object.assign(calendarStatus, { at: undefined, error: undefined })
  }
  if ('branchTemplate' in body) body.branchTemplate = String(body.branchTemplate ?? '').replace(/[^A-Za-z0-9._\/{}-]/g, '').slice(0, 80) || undefined
  if ('agentNote' in body) body.agentNote = String(body.agentNote ?? '').slice(0, 4000).trim() || undefined
  if ('lang' in body) body.lang = body.lang === 'en' ? 'en' : 'ru'
  if ('meetingSource' in body && !MEETING_SOURCES[body.meetingSource]) throw new HttpError(400, tr('Неизвестный сервис записи встреч'))
  if ('reposDir' in body) {
    body.reposDir = String(body.reposDir ?? '').trim().replace(/^~(?=\/|$)/, process.env.HOME || '~') || undefined
    if (body.reposDir && !fs.existsSync(body.reposDir)) throw new HttpError(400, tr('Папка не найдена: {0}', body.reposDir))
  }
  Object.assign(data.settings, body)
  if ('calendarUrl' in body) scheduleCalendar(true)
  schedule()
  touch()
  return publicSettings()
})

route('POST', '/api/providers/:id/test', ({ params }) => {
  const r = resolveModel('custom:' + params[0])
  return new Promise((resolve) => {
    const child = execFile(claudeBin(), ['-p', '--output-format', 'json', '--model', r.model, '--no-session-persistence', '--strict-mcp-config', '--tools', ''], { env: { ...process.env, ...r.env }, timeout: 90_000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      let out: any
      try { out = JSON.parse(stdout) } catch {}
      if (out && !out.is_error) resolve({ ok: true, text: String(out.result ?? '').slice(0, 200) })
      else resolve({ ok: false, text: String(out?.result || stderr || err?.message || 'Нет ответа').trim().slice(0, 400) })
    })
    child.stdin!.end('Ответь одним словом: работает')
  })
})

route('POST', '/api/pipelines', ({ body }) => {
  if (!Array.isArray(body.pipelines)) throw new HttpError(400, tr('Нужен список пайплайнов'))
  data.pipelines = body.pipelines.map((p: any) => {
    const nodes = (Array.isArray(p.nodes) ? p.nodes : []).map((n: any) => ({
      id: String(n.id || newId()), name: String(n.name || 'Шаг'), kind: ['ask', 'route', 'each'].includes(n.kind) ? n.kind : 'agent', agentId: String(n.agentId || data.agents[0]?.id || ''), prompt: String(n.prompt ?? ''),
      x: Number(n.x) || 0, y: Number(n.y) || 0,
      routes: (Array.isArray(n.routes) ? n.routes : []).map((r: any) => ({ when: String(r.when ?? ''), to: String(r.to ?? END_REVIEW) })),
    }))
    return {
      id: String(p.id || newId()), name: String(p.name || 'Без названия'), enabled: !!p.enabled,
      trigger: { on: ['arrive', 'accept'].includes(p.trigger?.on) ? p.trigger.on : 'manual', source: p.trigger?.source || undefined, type: p.trigger?.type || undefined, when: String(p.trigger?.when ?? '').trim() || undefined },
      start: nodes.some((n: any) => n.id === p.start) ? String(p.start) : (nodes[0]?.id ?? ''), nodes,
    }
  })
  touch()
  return data.pipelines
})
route('POST', '/api/tasks/:id/pipeline/decide', async ({ body, params }) => {
  const t = need(params[0])
  await decide(t, Number(body.route))
  return t
})
route('POST', '/api/tasks/:id/pipeline', async ({ body, params }) => {
  const t = need(params[0])
  if (t.status === 'running') throw new HttpError(409, tr('Агент уже работает'))
  const p = (data.pipelines ?? []).find((x) => x.id === body.pipelineId)
  if (!p) throw new HttpError(404, tr('Пайплайн не найден'))
  if (t.status === 'inbox') t.status = 'queue'
  await startPipeline(t, p)
  return t
})

route('POST', '/api/agents', ({ body }) => {
  if (!Array.isArray(body.agents)) throw new HttpError(400, tr('Нужен список агентов'))
  data.agents = body.agents.map((a: any) => ({
    id: String(a.id || newId()), name: String(a.name || 'Без названия'), about: String(a.about ?? ''), prompt: String(a.prompt ?? ''),
    model: String(a.model || 'sonnet'), autonomy: ['plan', 'edits', 'full'].includes(a.autonomy) ? a.autonomy : 'full',
    types: Array.isArray(a.types) ? a.types : [], connectors: a.connectors ?? {}, ...(a.tests ? { tests: true } : {}), ...(a.browser ? { browser: true } : {}), ...(typeof a.plugin === 'string' ? { plugin: a.plugin } : {}),
  }))
  touch()
  return data.agents
})

route('GET', '/api/plugins', () => listPlugins())
route('POST', '/api/plugins', async ({ body }) => installPlugin(String(body.from ?? '')).catch((e) => { throw new HttpError(400, e.message) }))
route('POST', '/api/plugins/:id', async ({ params, body }) => {
  try {
    return body.update ? await updatePlugin(params[0]) : body.config ? await configurePlugin(params[0], body.config) : await setPlugin(params[0], !!body.enabled)
  } catch (e: any) {
    throw new HttpError(400, e.message)
  }
})
route('DELETE', '/api/plugins/:id', ({ params }) => removePlugin(params[0]))

route('POST', '/api/connectors/refresh', () => refreshConnectors())

route('POST', '/api/chief/send', ({ body }) => {
  const text = String(body.text ?? '').trim()
  if (!text) throw new HttpError(400, tr('Пустое сообщение'))
  return { chatId: chiefSend(text, body.chatId).id }
})
route('POST', '/api/chief/stop', ({ body }) => (chiefStop(body.chatId), { ok: true }))
route('DELETE', '/api/chief/chats/:id', ({ params }) => (chiefDelete(params[0]), { ok: true }))

route('POST', '/api/events/:id/join', ({ params }) => {
  const e = data.events.find((x) => x.id === params[0])
  if (!e) throw new HttpError(404, tr('Встреча не найдена. Обновите календарь.'))
  if (!e.join) throw new HttpError(400, tr('У встречи нет ссылки на созвон'))
  if (!e.joinedAt) note(tr('Подключился к встрече «{0}»', e.title))
  e.joinedAt = Date.now()
  touch()
  return { url: e.join }
})

const wrap = <T>(fn: () => T) => {
  try { return fn() } catch (e: any) { throw new HttpError(400, e.message) }
}
route('POST', '/api/meetings/sync', () => syncMeetings())
// путь файла передаётся в base64url, чтобы поместиться в один сегмент адреса
route('GET', '/api/tasks/:id/context', ({ params }) => contextFor(need(params[0])))
route('GET', '/api/kb/grep/:id', ({ params }) => kbGrep(Buffer.from(params[0], 'base64url').toString()))
route('GET', '/api/kb', () => ({ notes: kbList(), records: recentRecords(), total: countRecords() }))
route('DELETE', '/api/kb/records/:id', ({ params }) => (deleteRecord(Number(params[0])), { ok: true }))
route('GET', '/api/kb/file/:id', ({ params }) => wrap(() => kbRead(Buffer.from(params[0], 'base64url').toString())))
route('GET', '/api/kb/search/:id', ({ params }) => wrap(() => searchRecords(Buffer.from(params[0], 'base64url').toString(), 30)))

route('POST', '/api/calendar/sync', async () => (await syncCalendar(true), calendarStatus))

route('GET', '/api/app/versions', () => listVersions())
route('POST', '/api/app/check', () => checkApp())
route('POST', '/api/app/apply', ({ body }) => applyApp(String(body.note ?? '')))
route('POST', '/api/app/restart', async () => {
  if (!process.versions.electron) throw new HttpError(400, tr('Перезапустите приложение вручную'))
  stopAll()
  const { app } = (await import('electron')).default ?? (await import('electron'))
  setTimeout(() => (app.relaunch(), app.exit(0)), 300)
  return { ok: true }
})
route('POST', '/api/app/rollback', ({ body }) => rollbackApp(Number(body.id)))
route('POST', '/api/collect', async ({ body }) => collect(String(body.source)))

// ---- сервер ----
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.json': 'application/json', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.png': 'image/png', '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8',
}

let vite: any
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://localhost')
  // Сервер умеет запускать агентов, поэтому отвечает только своей же странице.
  const host = (req.headers.host || '').replace(/:\d+$/, '')
  const origin = req.headers.origin
  if (!['localhost', '127.0.0.1'].includes(host) || (origin && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))) {
    res.writeHead(403).end('forbidden')
    return
  }

  if (url.pathname === '/api/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
    res.write(`event: state\ndata: ${JSON.stringify(state())}\n\n`)
    clients.add(res)
    req.on('close', () => clients.delete(res))
    return
  }

  // Вложение к сообщению: тело запроса — сам файл, ответ — путь, который уходит агенту в тексте сообщения.
  if (url.pathname === '/api/uploads' && req.method === 'PUT') {
    try {
      const name = (url.searchParams.get('name') || 'file').replace(/[\/\\\0]/g, '_').replace(/^\.+/, '').slice(-120) || 'file'
      const dir = path.join(UPLOADS, newId())
      fs.mkdirSync(dir, { recursive: true })
      const file = path.join(dir, name)
      let size = 0
      const out = fs.createWriteStream(file)
      for await (const c of req) {
        size += c.length
        if (size > 50 * 1024 * 1024) { out.destroy(); fs.rmSync(dir, { recursive: true, force: true }); throw new HttpError(413, tr('Файл больше 50 МБ')) }
        out.write(c)
      }
      await new Promise((r) => out.end(r))
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ path: file, name, size }))
    } catch (e: any) {
      res.writeHead(e.status || 500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: e.message }))
    }
    return
  }
  if (url.pathname.startsWith('/uploads/') && req.method === 'GET') {
    const file = path.join(UPLOADS, path.normalize(decodeURIComponent(url.pathname.slice('/uploads/'.length))))
    if (!file.startsWith(UPLOADS + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return void res.writeHead(404).end()
    res.writeHead(200, { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'cache-control': 'max-age=86400' })
    fs.createReadStream(file).pipe(res)
    return
  }

  if (url.pathname.startsWith('/api/')) {
    try {
      let body: any = {}
      if (req.method !== 'GET') {
        if (!String(req.headers['content-type']).startsWith('application/json')) throw new HttpError(415, tr('Нужен JSON'))
        const chunks: Buffer[] = []
        for await (const c of req) chunks.push(c)
        body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}
      }
      for (const [method, re, fn] of [...routes, ...pluginRoutes()] as [string, RegExp, (c: Ctx & { query: URLSearchParams }) => unknown][]) {
        const m = req.method === method && url.pathname.match(re)
        if (!m) continue
        const out = await fn({ body, params: m.slice(1), query: url.searchParams })
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(out))
        return
      }
      throw new HttpError(404, tr('Нет такого метода'))
    } catch (e: any) {
      res.writeHead(e.status || 500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: e.message }))
    }
    return
  }

  const asset = url.pathname.startsWith('/plugins/') ? pluginAsset(url.pathname) : undefined
  if (asset) {
    res.writeHead(200, { 'content-type': MIME[path.extname(asset)] || 'application/octet-stream', 'cache-control': 'no-cache' })
    fs.createReadStream(asset).pipe(res)
    return
  }

  if (vite) return vite.middlewares(req, res, () => res.writeHead(404).end())

  const dist = path.join(ROOT, 'web/dist')
  let file = path.join(dist, path.normalize(url.pathname))
  if (!file.startsWith(dist) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(dist, 'index.html')
  if (!fs.existsSync(file)) {
    res.writeHead(500).end('Интерфейс не собран: выполните npm run build')
    return
  }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' })
  fs.createReadStream(file).pipe(res)
})

if (DEV) {
  const { createServer } = await import('vite')
  vite = await createServer({ root: path.join(ROOT, 'web'), configFile: path.join(ROOT, 'vite.config.ts'), server: { middlewareMode: true, hmr: { server } }, appType: 'spa' })
}

const shutdown = () => {
  stopAll()
  chiefStop()
  flush()
  process.exit(0)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)

// код плагинов при пробном запуске не выполняется: он может ходить наружу
if (!process.env.COMBAINE_CHECK || process.env.COMBAINE_PLUGINS) startPlugins().catch(() => {})

// пробный запуск при проверке новой версии: наружу не ходим и ничего не чистим
if (!process.env.COMBAINE_CHECK) {
  // считаем до schedule(): он отмечает сегодняшний день как начатый
  const firstToday = data.lastStartDay !== new Date().toLocaleDateString('sv')
  schedule()
  scheduleCalendar()
  scheduleMeetings()
  // первый запуск за день: забираем и встречи, которые прошли, пока приложение было закрыто
  if (firstToday) setTimeout(() => !meetingSync.busy && syncMeetings().catch(() => {}), 5000).unref()
  purge()
  setInterval(() => purge() && touch(), 6 * 3600_000)
  ensureBaseline()
}

export const ready = new Promise<number>((resolve) => {
  server.on('error', (e: any) => {
    if (e.code !== 'EADDRINUSE') throw e
    // CombAIne уже запущен: окно приложения подключится к работающему серверу
    console.log(`CombAIne уже работает на http://localhost:${PORT}`)
    if (process.versions.electron) resolve(PORT)
    else process.exit(0)
  })
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`CombAIne → http://localhost:${PORT}`)
    resolve(PORT)
  })
})
