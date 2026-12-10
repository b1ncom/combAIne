import { tr } from './i18n.ts'
import { CalendarPlus, Check, CirclePause, ChevronRight, CircleCheck, Flag, Inbox, ListTodo, LoaderCircle, Plus, Star } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { act, ago, clock, dayLabel, isSnoozed, reason, SOURCES, TYPES, type State, type Task, joinMeeting, bus } from './api.ts'
import { typing } from './App.tsx'
import { Detail } from './Detail.tsx'

const ICONS = { review: Star, running: LoaderCircle, inbox: Inbox, queue: ListTodo, hold: CirclePause, done: CircleCheck } as Record<string, typeof Star>

const GROUPS: { id: Task['status'] | 'hold'; label: string; empty: string }[] = [
  { id: 'review', label: tr('Ждёт меня'), empty: '' },
  { id: 'running', label: tr('У агентов'), empty: '' },
  { id: 'inbox', label: tr('Инбокс'), empty: tr('Разобран. Новое придёт из источников. Добавить вручную: клавиша C.') },
  { id: 'queue', label: tr('Очередь'), empty: tr('Пусто. Примите задачи из инбокса.') },
  { id: 'hold', label: tr('На холде'), empty: '' },
  { id: 'done', label: tr('Сделано'), empty: '' },
]

export function Plan({ state }: { state: State }) {
  const [selected, setSelected] = useState<string | null>(null)
  useEffect(() => {
    const on = (e: Event) => setSelected((e as CustomEvent).detail)
    bus.addEventListener('open-task', on)
    return () => bus.removeEventListener('open-task', on)
  }, [])
  const [draft, setDraft] = useState('')
  const [showDone, setShowDone] = useState(false)
  const addRef = useRef<HTMLInputElement>(null)

  const groups = useMemo(
    () =>
      GROUPS.map((g) => {
        // задача на холде никого не ждёт: она в своей группе, а не в «Ждёт меня» и не в очереди
        const held = (t: Task) => !!t.hold && (t.status === 'review' || t.status === 'queue')
        const list = state.tasks.filter((t) => (g.id === 'hold' ? held(t) : t.status === g.id && !held(t)))
        if (g.id === 'done' || g.id === 'review') list.sort((a, b) => b.updatedAt - a.updatedAt)
        else list.sort((a, b) => Number(isSnoozed(a)) - Number(isSnoozed(b)) || a.priority - b.priority || a.createdAt - b.createdAt)
        return { ...g, list }
      }).filter((g) => g.list.length || g.empty),
    [state.tasks],
  )
  const flat = groups.flatMap((g) => (g.id === 'done' && !showDone ? [] : g.list))
  const current = state.tasks.find((t) => t.id === selected) ?? null
  const projectName = (id?: string) => state.projects.find((p) => p.id === id)?.name
  const patch = (t: Task, body: Partial<Task>) => act('PATCH', `/tasks/${t.id}`, body)

  const add = async () => {
    const title = draft.trim()
    if (!title) return
    setDraft('')
    const t = await act('POST', '/tasks', { title })
    if (t) setSelected(t.id)
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (typing(e)) (e.target as HTMLElement).blur()
        else if (!document.querySelector('.overlay')) setSelected(null)
        return
      }
      if (typing(e) || e.metaKey || e.ctrlKey || e.altKey || document.querySelector('.overlay')) return
      const i = flat.findIndex((t) => t.id === selected)
      const key = e.key.toLowerCase()
      const next = () => setSelected(flat[i + 1]?.id ?? flat[i - 1]?.id ?? null)
      if (key === 'c' || key === 'с') (e.preventDefault(), addRef.current?.focus())
      else if (key === 'j' || e.key === 'ArrowDown') (e.preventDefault(), setSelected(flat[Math.min(flat.length - 1, i + 1)]?.id ?? null))
      else if (key === 'k' || e.key === 'ArrowUp') (e.preventDefault(), setSelected(flat[Math.max(0, i - 1)]?.id ?? null))
      else if (current?.status === 'inbox' && (key === 'a' || key === 'ф')) (patch(current, { status: 'queue' }), next())
      else if (current?.status === 'inbox' && (key === 'x' || key === 'ч')) (patch(current, { status: 'dropped' }), next())
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const upcoming = state.events.filter((e) => Date.parse(e.end ?? e.start) > Date.now() - 15 * 60_000 && dayLabel(e.start) === tr('Сегодня'))
  const days = [...new Set(upcoming.map((e) => dayLabel(e.start)))]
  return (
    <div className={'plan' + (current ? ' has-detail' : '')}>
      <aside className="side">
        <h3 className="label">{tr('Встречи сегодня')}</h3>
        {days.map((d) => (
          <div key={d} className="day">
            {upcoming.filter((e) => dayLabel(e.start) === d).map((e) => (
              <div key={e.id} className={'event' + (e.response === 'declined' ? ' declined' : '')}>
                <time>{clock(e.start)}</time>
                <div>
                  {e.url ? <a href={e.url} target="_blank" rel="noreferrer">{e.title}</a> : e.title}
                  <small>
                    {[e.people, e.response === 'needsAction' && tr('нет ответа')].filter(Boolean).join(' · ')}
                    {e.join && <button className="link" onClick={() => joinMeeting(e.id)}>{tr('подключиться')}</button>}
                  </small>
                </div>
              </div>
            ))}
          </div>
        ))}
        {!upcoming.length && (state.calendar.connected || state.settings.collectors.calendar?.enabled) && <p className="hint">{tr('На сегодня встреч больше нет.')}</p>}
        {!state.calendar.connected && (
          <div className="connect-calendar">
            {!upcoming.length && !state.settings.collectors.calendar?.enabled && <p className="hint">{tr('Календарь не подключён.')}</p>}
            <button onClick={() => bus.dispatchEvent(new CustomEvent('calendar'))}><CalendarPlus size={14} />{tr('Подключить календарь')}</button>
          </div>
        )}

        <h3 className="label">{tr('Журнал')}</h3>
        <div className="journal">
          {state.activity.slice(-12).reverse().map((a, i) => {
            const t = a.taskId && state.tasks.find((x) => x.id === a.taskId)
            return (
              <div key={i} onClick={() => t && setSelected(t.id)} className={t ? 'clickable' : ''}>
                <time>{clock(a.t)}</time>
                <span>{a.text}{t && <small>{t.title}</small>}</span>
              </div>
            )
          })}
          {!state.activity.length && <p className="hint">{tr('Пока пусто.')}</p>}
        </div>
      </aside>

      <main className="list">
        <div className="add">
 <Plus size={16} />
          <input ref={addRef} value={draft} placeholder={tr('Новая задача')} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
          <kbd>C</kbd>
        </div>
        <div className="rows">
          {groups.map((g) => {
            const hidden = g.id === 'done' && !showDone
            return (
              <section key={g.id} id={'g-' + g.id} className={'group g-' + g.id}>
                <h2 onClick={() => g.id === 'done' && setShowDone(!showDone)} className={g.id === 'done' ? 'clickable' : ''}>
                  {(() => { const I = ICONS[g.id]; return <I size={17} strokeWidth={2.2} /> })()}
                  {g.label}<span className="n">{g.list.length}</span>
                  {g.id === 'done' && <ChevronRight size={15} className={'chev' + (showDone ? ' open' : '')} />}
                </h2>
                {!hidden && g.list.map((t) => (
                  <div key={t.id} className={'row' + (t.id === selected ? ' on' : '') + (isSnoozed(t) ? ' snoozed' : '')} onClick={() => setSelected(t.id)}>
                    <button
                      className={'tick t-' + t.status}
                      disabled={t.status === 'running' || t.status === 'done'}
                      title={t.status === 'running' ? tr('Агент работает') : t.status === 'done' ? tr('Сделано') : tr('Отметить сделанной')}
                      onClick={(e) => (e.stopPropagation(), act('POST', `/tasks/${t.id}/accept`))}
                    >
                      <Check size={11} strokeWidth={3.5} />
                    </button>
                    <div className="row-main">
                      <div className="row-title">{t.priority === 1 && <Flag size={12} className="flag" />}{t.title}</div>
                      {t.status === 'running' && <div className="row-sub live">{t.run?.lastLine || tr('Агент начинает')}</div>}
                      {t.hold && <div className="row-sub">{reason(t)}</div>}
                      {t.status === 'review' && !t.hold && (
                        <div className={'row-sub' + (t.run?.status !== 'done' ? ' bad' : '')}>
                          {t.run?.status === 'failed' ? tr('Агент упал: ') + (t.run.error ?? '').slice(0, 120) : t.run?.status === 'stopped' ? tr('Остановлено') : (t.run?.summary ?? '').replace(/[#*`]/g, '').slice(0, 140)}
                        </div>
                      )}
                      {isSnoozed(t) && <div className="row-sub">{tr('Отложено до')}{' '}{t.snoozedUntil}</div>}
                    </div>
                    <span className="meta">
                      {[t.status !== 'review' && reason(t).split(' · ').filter((x) => x !== 'срочно').join(' · '), t.source && t.source.kind !== 'manual' && SOURCES[t.source.kind], projectName(t.projectId), TYPES[t.type]].filter(Boolean).join(' · ')}
                      {t.links?.map((l) => <a key={l.url} className="row-link" href={l.url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}> · {l.label}</a>)}
                    </span>
                    <span className="row-actions">
                      {t.status === 'inbox' && (
                        <>
                          <button title="A" onClick={(e) => (e.stopPropagation(), patch(t, { status: 'queue' }))}>{tr('В очередь')}</button>
                          <button title="X" onClick={(e) => (e.stopPropagation(), patch(t, { status: 'dropped' }))}>{tr('Выкинуть')}</button>
                        </>
                      )}
                      {t.status === 'queue' && <button onClick={(e) => (e.stopPropagation(), act('POST', `/tasks/${t.id}/run`, {}))}>{tr('Агенту')}</button>}
                      {t.status === 'done' && <button onClick={(e) => (e.stopPropagation(), act('POST', `/tasks/${t.id}/reopen`))}>{tr('Вернуть в работу')}</button>}
                    </span>
                    <span className="age">{ago(g.id === 'inbox' || g.id === 'queue' ? t.createdAt : t.updatedAt)}</span>
                  </div>
                ))}
                {!g.list.length && <div className="group-empty">{g.empty}</div>}
              </section>
            )
          })}
        </div>
        <footer className="keys">
          <kbd>J</kbd><kbd>K</kbd>{' '}{tr('выбор')}{' '}<kbd>A</kbd>{' '}{tr('в очередь')}{' '}<kbd>X</kbd>{' '}{tr('выкинуть')}{' '}<kbd>Tab</kbd>{' '}{tr('работа')}
        </footer>
      </main>

      {current && <Detail key={current.id} task={current} state={state} onClose={() => setSelected(null)} />}
    </div>
  )
}
