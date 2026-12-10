import { lang, setLang, tr } from './i18n.ts'
import { ext, onPluginsChange, PluginBoundary, syncPlugins } from './plugins.tsx'
import { Bell, CalendarDays, CircleCheck, Flag, Library, MessageSquare, Plug, RefreshCw, Settings as Cog, SquareKanban, TriangleAlert, Video, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { act, ago, bus, subscribe, toast, workQueue, type State, joinMeeting } from './api.ts'
import { Agents } from './Agents.tsx'
import { Chat } from './Chat.tsx'
import { Knowledge } from './Knowledge.tsx'
import { Plan } from './Plan.tsx'
import { CalendarConnect, Settings } from './Settings.tsx'
import { Work } from './Work.tsx'

export const typing = (e: KeyboardEvent) => {
  const el = e.target as HTMLElement
  return el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName)
}

export function SourceIcon({ id }: { id: string }) {
  const I = id === 'slack' ? MessageSquare : id === 'jira' ? SquareKanban : id === 'calendar' ? CalendarDays : Plug
  return <I size={14} />
}

export async function collectNow(id: string, name: string) {
  const r = await act('POST', '/collect', { source: id })
  if (r) toast(r.added || r.updated || r.records ? `${name}: ${[r.added && tr('новых задач {0}', r.added), r.updated && tr('дополнено задач {0}', r.updated), r.records && tr('записей в базу знаний {0}', r.records)].filter(Boolean).join(', ')}` : tr('{0}: ничего нового', name), 'ok')
}

export function Logo() {
  return <div className="brand" aria-label="CombAIne">Comb<b>AI</b>ne</div>
}

/** Полоса о ближайшей встрече: появляется за десять минут до начала и держится, пока встреча идёт. */
function MeetingBar({ state }: { state: State }) {
  const [, tick] = useState(0)
  const [hidden, setHidden] = useState<string[]>([])
  useEffect(() => {
    const t = setInterval(() => tick((x) => x + 1), 20_000)
    return () => clearInterval(t)
  }, [])
  const now = Date.now()
  const e = state.events.find((e) => {
    const start = Date.parse(e.start)
    const end = Date.parse(e.end ?? '') || start + 30 * 60_000
    return e.response !== 'declined' && !hidden.includes(e.id) && start - now < 10 * 60_000 && end > now
  })
  if (!e) return null
  const left = Math.ceil((Date.parse(e.start) - now) / 60_000)
  const when = left > 1 ? tr('через {0} мин', left) : left === 1 ? tr('через минуту') : left === 0 ? tr('начинается') : tr('идёт {0} мин', -left)
  return (
    <div className="meeting" role="status">
      <Video size={15} />
      <b>{e.title}</b>
      <span>{[when, e.people, e.joinedAt && tr('вы подключились')].filter(Boolean).join(' · ')}</span>
      <span className="grow" />
      {e.join ? <button className="primary" onClick={() => joinMeeting(e.id)}>{e.joinedAt ? tr('Открыть ещё раз') : tr('Подключиться')}</button> : <span className="hint">{tr('без ссылки на созвон')}</span>}
      <button className="icon" title={tr('Скрыть')} onClick={() => setHidden((x) => [...x, e.id])}><X size={15} /></button>
    </div>
  )
}

type Notice = { id: string; kind: 'meeting' | 'review' | 'urgent' | 'error'; title: string; sub?: string; action?: { label: string; run: () => void } }

/** Что сейчас требует реакции: ближайшие встречи, результаты агентов, срочное в инбоксе и сбои источников. */
function notices(state: State, openTask: (id: string) => void): Notice[] {
  const now = Date.now()
  const out: Notice[] = []
  for (const e of state.events) {
    const start = Date.parse(e.start)
    const end = Date.parse(e.end ?? '') || start + 30 * 60_000
    if (e.response === 'declined' || end < now || start - now > 60 * 60_000) continue
    const left = Math.ceil((start - now) / 60_000)
    out.push({ id: 'm' + e.id, kind: 'meeting', title: e.title, sub: [left > 0 ? tr('через {0} мин', left) : tr('идёт {0} мин', -left), e.people].filter(Boolean).join(' · '), action: e.join ? { label: tr('Подключиться'), run: () => joinMeeting(e.id) } : undefined })
  }
  for (const t of state.tasks) {
    if (t.status === 'review' && !t.hold) out.push({ id: 'r' + t.id, kind: 'review', title: t.title, sub: t.run?.status === 'done' ? tr('{0} закончил, ждёт решения', t.run.agentName ?? tr('Агент')) : tr('Агент остановился, нужен ваш взгляд'), action: { label: tr('Открыть'), run: () => openTask(t.id) } })
    else if (t.status === 'inbox' && t.priority === 1) out.push({ id: 'u' + t.id, kind: 'urgent', title: t.title, sub: tr('Срочное в инбоксе'), action: { label: tr('Открыть'), run: () => openTask(t.id) } })
  }
  for (const [id, c] of Object.entries(state.settings.collectors)) {
    const err = c.enabled && state.collectorState[id]?.lastError
    if (err) out.push({ id: 'e' + id, kind: 'error', title: tr('{0}: сбор не удался', c.name), sub: err })
  }
  if (state.calendar.connected && state.calendar.error) out.push({ id: 'ecal', kind: 'error', title: tr('Календарь не читается'), sub: state.calendar.error })
  if (state.meetingSync.error) out.push({ id: 'emeet', kind: 'error', title: tr('Встречи не забираются'), sub: state.meetingSync.error })
  return out
}

function Notifications({ state, openTask }: { state: State; openTask: (id: string) => void }) {
  const [open, setOpen] = useState(false)
  const [, tick] = useState(0)
  useEffect(() => {
    const t = setInterval(() => tick((x) => x + 1), 30_000)
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    window.addEventListener('keydown', onKey)
    return () => (clearInterval(t), window.removeEventListener('keydown', onKey))
  }, [])
  const list = notices(state, (id) => (setOpen(false), openTask(id)))
  const ICON = { meeting: <Video size={15} />, review: <CircleCheck size={15} />, urgent: <Flag size={15} />, error: <TriangleAlert size={15} /> }
  return (
    <>
      <button className={'icon bell' + (open ? ' on' : '')} title={tr('Уведомления')} aria-expanded={open} onClick={() => setOpen(!open)}>
        <Bell size={16} />
        {list.length > 0 && <span className="badge">{list.length}</span>}
      </button>
      {open && (
        <>
          <div className="drawer-back" onMouseDown={() => setOpen(false)} />
          <aside className="drawer" aria-label={tr('Уведомления')}>
            <header><h2>{tr('Уведомления')}</h2><button className="icon" title={tr('Закрыть')} onClick={() => setOpen(false)}><X size={16} /></button></header>
            {list.length ? (
              <ul>
                {list.map((n) => (
                  <li key={n.id} className={n.kind}>
                    {ICON[n.kind]}
                    <div><b>{n.title}</b>{n.sub && <small>{n.sub}</small>}</div>
                    {n.action && <button className={n.kind === 'meeting' ? 'primary' : ''} onClick={n.action.run}>{n.action.label}</button>}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="hint">{tr('Ничего не ждёт вашей реакции.')}</p>
            )}
          </aside>
        </>
      )}
    </>
  )
}

export function App() {
  const [state, setState] = useState<State | null>(null)
  const [tab, setTab] = useState<string>((['chat', 'plan', 'work', 'kb', 'agents'] as const).find((t) => t === localStorage.getItem('tab')) ?? 'chat')
  const [settings, setSettings] = useState(false)
  const [, bump] = useState(0)
  useEffect(() => onPluginsChange(() => bump((n) => n + 1)), [])
  useEffect(() => { if (state) syncPlugins(state) }, [state])
  // язык хранится и на сервере: новое окно или чистый профиль подхватывают выбранный
  const serverLang = state?.settings.lang
  useEffect(() => { if (serverLang && serverLang !== lang) setLang(serverLang) }, [serverLang])
  const [calendarDialog, setCalendarDialog] = useState(false)
  const [toasts, setToasts] = useState<{ id: number; text: string; kind: string }[]>([])

  useEffect(() => subscribe(setState), [])
  useEffect(() => localStorage.setItem('tab', tab), [tab])
  useEffect(() => {
    const on = (e: Event) => {
      const t = { id: Date.now() + Math.random(), ...(e as CustomEvent).detail }
      setToasts((x) => [...x, t])
      setTimeout(() => setToasts((x) => x.filter((y) => y.id !== t.id)), 5000)
    }
    bus.addEventListener('toast', on)
    return () => bus.removeEventListener('toast', on)
  }, [])
  useEffect(() => {
    const on = () => setCalendarDialog(true)
    bus.addEventListener('calendar', on)
    return () => bus.removeEventListener('calendar', on)
  }, [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (typing(e) || e.metaKey || e.ctrlKey || e.altKey || document.querySelector('.overlay')) return
      if (e.key === 'Tab') (e.preventDefault(), setSettings(false), setTab((t) => (t === 'chat' ? 'plan' : t === 'plan' ? 'work' : t === 'work' ? 'agents' : 'chat')))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  if (!state) return <div className="boot">{tr('Запускаю…')}</div>

  const todo = workQueue(state.tasks).length
  const inbox = state.tasks.filter((t) => t.status === 'inbox').length

  const pluginTab = ext.tabs.find((p) => tab === `x:${p.plugin}:${p.id}`)
  return (
    <div className="app">
      <header className="top">
        <Logo />
        <nav className="seg">
          <button className={!settings && tab === 'chat' ? 'on' : ''} onClick={() => (setSettings(false), setTab('chat'))}>{tr('Чат')}</button>
          <button className={!settings && tab === 'plan' ? 'on' : ''} onClick={() => (setSettings(false), setTab('plan'))}>{tr('План')}{inbox > 0 && <span className="n">{inbox}</span>}</button>
          <button className={!settings && tab === 'work' ? 'on' : ''} onClick={() => (setSettings(false), setTab('work'))}>{tr('Работа')}{todo > 0 && <span className="n">{todo}</span>}</button>
          <button className={!settings && tab === 'agents' ? 'on' : ''} onClick={() => (setSettings(false), setTab('agents'))}>{tr('Агенты')}</button>
          {ext.tabs.map((p) => <button key={p.plugin + p.id} className={!settings && tab === `x:${p.plugin}:${p.id}` ? 'on' : ''} onClick={() => (setSettings(false), setTab(`x:${p.plugin}:${p.id}`))}>{p.title}</button>)}
        </nav>
        <div className="top-right">
          <Notifications state={state} openTask={(id) => (setTab('plan'), setTimeout(() => bus.dispatchEvent(new CustomEvent('open-task', { detail: id })), 60))} />
          <button className={'icon' + (tab === 'kb' && !settings ? ' on' : '')} title={tr('База знаний: заметки со встреч, которыми пользуются агенты')} onClick={() => (setSettings(false), setTab(tab === 'kb' && !settings ? 'chat' : 'kb'))}><Library size={16} /></button>
          <button className={'icon' + (settings ? ' on' : '')} title={tr('Настройки')} onClick={() => setSettings(!settings)}><Cog size={16} /></button>
        </div>
      </header>
      {state.restartPending && (
        <div className="restart-bar">
          <span>{tr('Новая версия ждёт перезапуска')}{state.tasks.some((t) => t.status === 'running') ? tr(': работает агент') : ''}{tr('. До него часть нового может не работать.')}</span>
          <button onClick={() => act('POST', '/app/restart')}>{tr('Перезапустить сейчас')}</button>
        </div>
      )}

      <MeetingBar state={state} />

      {settings && !calendarDialog ? <Settings state={state} onClose={() => setSettings(false)} /> : tab === 'chat' ? <Chat state={state} /> : tab === 'plan' ? <Plan state={state} /> : tab === 'work' ? <Work state={state} /> : tab === 'kb' ? <Knowledge state={state} /> : pluginTab ? <PluginBoundary key={tab} name={pluginTab.plugin}>{pluginTab.render({ state })}</PluginBoundary> : <Agents state={state} />}

      {calendarDialog && <CalendarConnect connected={state.calendar.connected} onClose={() => setCalendarDialog(false)} />}
      <div className="toasts">{toasts.map((t) => <div key={t.id} className={'toast ' + t.kind}>{t.text}</div>)}</div>
    </div>
  )
}
