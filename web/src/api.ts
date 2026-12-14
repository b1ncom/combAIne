import { LOCALE, tr } from './i18n.ts'
import type { CalEvent, Data, Project, Task } from '../../server/store.ts'
import type { LogEvent } from '../../server/agent.ts'
import type { DiffFile } from '../../server/git.ts'

export type { CalEvent, Data, Project, Task, LogEvent, DiffFile }
export type State = Data & { pluginUi?: { id: string; v: number }[]; defaultRules: string; restartPending?: boolean; collecting: string[]; chiefBusy: string[]; auth: import('../../server/auth.ts').AuthState; /** задачи, чьё сообщение сервер ещё передаёт агенту */ sending: string[]; meetingSync: { busy?: boolean; at?: number; error?: string }; calendar: { connected: boolean; at?: number; error?: string; busy?: boolean } }

export const bus = new EventTarget()
export const toast = (text: string, kind: 'error' | 'ok' = 'error') => bus.dispatchEvent(new CustomEvent('toast', { detail: { text, kind } }))

export async function api<T = any>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch('/api' + url, {
    method,
    headers: method === 'GET' ? undefined : { 'content-type': 'application/json' },
    body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) {
    toast(json.error || tr('Ошибка {0}', res.status))
    throw new Error(json.error || String(res.status))
  }
  return json
}

/** Вызов, чью ошибку уже показал toast. */
export const act = (method: string, url: string, body?: unknown) => api(method, url, body).catch(() => undefined)

/** состояние входа в Claude Code: нужно в разговорах, куда всё состояние не передаётся */
export let authNow: State['auth'] | undefined
export function subscribe(onState: (s: State) => void) {
  const es = new EventSource('/api/events')
  es.addEventListener('state', (e) => {
    const s: State = JSON.parse((e as MessageEvent).data)
    for (const [id, c] of Object.entries(s.settings.collectors)) sourceNames[id] = c.name
    for (const k of Object.keys(MODELS)) if (k.startsWith('custom:')) delete MODELS[k]
    for (const p of s.settings.providers) MODELS['custom:' + p.id] = p.name
    authNow = s.auth
    bus.dispatchEvent(new Event('auth'))
    onState(s)
  })
  es.addEventListener('log', (e) => bus.dispatchEvent(new CustomEvent('log', { detail: JSON.parse((e as MessageEvent).data) })))
  return () => es.close()
}

export const TYPES: Record<Task['type'], string> = { review: tr('Ревью'), reply: tr('Ответить'), small: tr('Маленькая'), big: tr('Большая') }
export const PRIORITIES: Record<number, string> = { 1: tr('Срочно'), 2: tr('Обычный'), 3: tr('Подождёт') }
export const MODELS: Record<string, string> = { haiku: 'Haiku', sonnet: 'Sonnet', opus: 'Opus', fable: 'Fable' }
export const AUTONOMY: Record<string, string> = { plan: tr('Только план'), edits: tr('Правит код'), full: tr('Без ограничений') }
export const AUTONOMY_HINT: Record<string, string> = {
  plan: tr('Читает код и пишет план. Файлы не трогает.'),
  edits: tr('Правит файлы в своём worktree, запускает тесты и сборку. Остальные команды отклоняются.'),
  full: tr('Любые команды без подтверждений, кроме git push. Используйте для репозиториев, которым доверяете.'),
}
export const SOURCES: Record<string, string> = new Proxy({ manual: tr('Вручную'), slack: 'Slack', jira: 'Jira', calendar: tr('Календарь') } as Record<string, string>, { get: (t, k: string) => t[k] ?? sourceNames[k] ?? k })
export const sourceNames: Record<string, string> = {}

export function ago(t: number) {
  const s = Math.max(0, (Date.now() - t) / 1000)
  if (s < 60) return tr('сейчас')
  if (s < 3600) return tr('{0} мин', Math.floor(s / 60))
  if (s < 86400) return tr('{0} ч', Math.floor(s / 3600))
  return tr('{0} д', Math.floor(s / 86400))
}

export function duration(ms: number) {
  const s = Math.round(ms / 1000)
  return s < 60 ? tr('{0} с', s) : tr('{0} мин {1} с', Math.floor(s / 60), s % 60)
}

export const isSnoozed = (t: Task) => !!t.snoozedUntil && t.snoozedUntil > new Date().toISOString().slice(0, 10)

const day = () => new Date().toISOString().slice(0, 10)
const daysLeft = (due?: string) => (due ? Math.round((Date.parse(due) - Date.parse(day())) / 864e5) : Infinity)

/** Почему задача стоит на этом месте — одной строкой. */
export function reason(t: Task) {
  const d = daysLeft(t.due)
  const parts: string[] = []
  if (t.hold) return t.hold.until ? tr('на холде до {0}', new Date(t.hold.until).toLocaleDateString(LOCALE, { day: 'numeric', month: 'long' })) : tr('ждём: {0}', t.hold.what)
  if (t.status === 'review') parts.push(t.run?.status === 'done' ? tr('агент ждёт решения') : tr('агент остановился'))
  if (d < 0) parts.push(tr('срок прошёл'))
  else if (d === 0) parts.push(tr('срок сегодня'))
  else if (d === 1) parts.push(tr('срок завтра'))
  else if (d < 7) parts.push(tr('срок через {0} д', d))
  if (t.priority === 1) parts.push(tr('срочно'))
  return parts.join(' · ')
}

/** Очередь работы: сначала время, потом важность; готовые результаты агентов идут вперёд при равенстве. */
export function workQueue(tasks: Task[]) {
  const rank = (t: Task) => {
    const d = daysLeft(t.due)
    return t.priority - (d <= 0 ? 2 : d <= 2 ? 1 : 0)
  }
  return tasks
    .filter((t) => t.status === 'review' || t.status === 'queue')
    .sort((a, b) => Number(!!a.hold) - Number(!!b.hold) || rank(a) - rank(b) || Number(b.status === 'review') - Number(a.status === 'review') || daysLeft(a.due) - daysLeft(b.due) || a.createdAt - b.createdAt)
}

/** Подключиться к встрече: отмечает это на сервере и открывает созвон. */
export async function joinMeeting(id: string) {
  const r = await act('POST', `/events/${id}/join`)
  if (r?.url) window.open(r.url, '_blank', 'noreferrer')
}

export const clock = (iso: string | number) => new Date(iso).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' })
export function dayLabel(iso: string) {
  const d = new Date(iso)
  const diff = Math.round((new Date(d.toDateString()).getTime() - new Date(new Date().toDateString()).getTime()) / 864e5)
  return diff === 0 ? tr('Сегодня') : diff === 1 ? tr('Завтра') : d.toLocaleDateString(LOCALE, { weekday: 'long', day: 'numeric', month: 'long' })
}

/** Сервисы записи встреч, из которых CombAIne умеет забирать расшифровки. */
export const MEETING_SOURCES: Record<string, string> = { granola: 'Granola', bluedot: 'Bluedot', tactiq: 'Tactiq' }
