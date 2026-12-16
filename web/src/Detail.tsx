import { LOCALE, tr } from './i18n.ts'
import { PluginPanels } from './plugins.tsx'
import type { ReactNode } from 'react'
import { Check, Copy, Pencil, Trash2, X } from 'lucide-react'
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { act, api, AUTONOMY, AUTONOMY_HINT, bus, duration, MODELS, PRIORITIES, SOURCES, toast, TYPES, type LogEvent, type State, type Task } from './api.ts'
import { Md } from './Md.tsx'
import { AUTH_ERROR, Login } from './Login.tsx'
import { MessageBody } from './Attach.tsx'

const Review = lazy(() => import('./Review.tsx'))

const STATUS: Record<Task['status'], string> = { inbox: tr('Инбокс'), queue: tr('В очереди'), running: tr('Агент работает'), review: tr('Ждёт меня'), done: tr('Сделано'), dropped: tr('Выкинуто') }

type Rec = { id: number; type: string; text: string; sourceTitle: string; sourceUrl: string; at: number }
const REC: Record<string, string> = { decision: tr('Решение'), commitment: tr('Договорённость'), fact: tr('Факт'), question: tr('Открытый вопрос'), preference: tr('Предпочтение') }

/** Что база знаний знает по этой задаче: записи из её тикета или треда, затем близкие по смыслу. Это же получит агент. */
function TaskContext({ task }: { task: Task }) {
  const [ctx, setCtx] = useState<{ linked: Rec[]; related: Rec[] } | null>(null)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    setCtx(null)
    api('GET', `/tasks/${task.id}/context`).then(setCtx).catch(() => {})
  }, [task.id, task.updatedAt])
  if (!ctx || !(ctx.linked.length + ctx.related.length)) return null
  const item = (r: Rec) => (
    <li key={r.id}>
      <p>{r.text}</p>
      <small>{REC[r.type] ?? r.type} · {new Date(r.at).toLocaleDateString(LOCALE, { day: 'numeric', month: 'long' })} · {r.sourceUrl ? <a href={r.sourceUrl} target="_blank" rel="noreferrer">{r.sourceTitle}</a> : r.sourceTitle}</small>
    </li>
  )
  return (
    <section className="task-context">
      <h3 className="label">{tr('Контекст из базы знаний')}</h3>
      {ctx.linked.length > 0 && <ul className="records">{ctx.linked.map(item)}</ul>}
      {ctx.related.length > 0 && (
        <>
          <button className="log-toggle" onClick={() => setOpen(!open)}>{tr('Похожее по теме:')}{' '}{ctx.related.length} <span>{open ? tr('скрыть') : tr('показать')}</span></button>
          {open && <ul className="records">{ctx.related.map(item)}</ul>}
        </>
      )}
    </section>
  )
}

/** План от агента: первое, что он отвечает по задаче. Одобрять не нужно; поручение исполнителю — это ответ на план. */
export function PlanBlock({ task }: { task: Task }) {
  const [comment, setComment] = useState('')
  const p = task.plan
  const redo = () => (act('POST', `/tasks/${task.id}/plan`, { comment }), setComment(''))
  return (
    <section className="plan-block">
      <h3 className="label">{tr('План')}</h3>
      {p?.status === 'drafting' && <p className="hint working">{tr('Агент пишет план…')}</p>}
      {p?.status === 'failed' && <p className="hint err">{tr('План не получился:')}{' '}{p.error}</p>}
      {p?.text && p.status !== 'drafting' && <div className="plan-text"><Md text={p.text} /></div>}
      {!p && <p className="hint">{tr('Плана нет.')}</p>}
      {p?.status !== 'drafting' && (
        <>
          {p?.text && <textarea value={comment} rows={2} placeholder={tr('Переписать план с замечанием: что в нём не так')} onChange={(e) => setComment(e.target.value)} />}
          <div className="actions">
            <button onClick={redo} disabled={!!p?.text && p.status !== 'failed' && !comment.trim()}>{p?.text ? tr('Переписать') : p ? tr('Попробовать ещё раз') : tr('Написать план')}</button>
          </div>
        </>
      )}
    </section>
  )
}

/** Кнопки под сообщением: скопировать и, если можно, исправить. */
function MsgActions({ text, onEdit }: { text: string; onEdit?: () => void }) {
  const [copied, setCopied] = useState(false)
  const copy = () => navigator.clipboard.writeText(text).then(() => (setCopied(true), setTimeout(() => setCopied(false), 1200))).catch(() => toast(tr('Не получилось скопировать')))
  return (
    <div className="msg-actions">
      <button className="icon" title={tr('Скопировать')} onClick={copy}>{copied ? <Check size={13} /> : <Copy size={13} />}</button>
      {onEdit && <button className="icon" title={tr('Исправить')} onClick={onEdit}><Pencil size={13} /></button>}
    </div>
  )
}

/** Поле правки сообщения прямо в разговоре: Enter — сохранить, Esc — отменить. */
function MsgEditor({ initial, onSave, onCancel }: { initial: string; onSave: (text: string) => void; onCancel: () => void }) {
  const [text, setText] = useState(initial)
  const ref = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = el.scrollHeight + 'px'
  }, [text])
  useEffect(() => (ref.current?.focus(), ref.current?.setSelectionRange(initial.length, initial.length)), [])
  const save = () => (text.trim() && text.trim() !== initial.trim() ? onSave(text.trim()) : onCancel())
  return (
    <div className="msg-edit">
      <textarea ref={ref} value={text} onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') (e.stopPropagation(), onCancel())
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) (e.preventDefault(), save())
        }} />
      <div className="msg-edit-bar"><button className="ghost" onClick={onCancel}>{tr('Отмена')}</button><button onClick={save}>{tr('Отправить')}</button></div>
    </div>
  )
}

export function Log({ task, open, chat, queue, onQueue, onEdit }: {
  task: Pick<Task, 'id' | 'status'> & { run?: { startedAt: number } }; open: boolean; chat?: boolean
  /** сообщения, ждущие конца работы агента */ queue?: string[]
  /** исправить или убрать сообщение из очереди: пустой текст убирает */ onQueue?: (index: number, text: string) => void
  /** исправить отправленное сообщение: агент останавливается, исправленный текст уходит вместо старого */ onEdit?: (index: number, text: string) => void
}) {
  const [events, setEvents] = useState<LogEvent[]>([])
  const [editing, setEditing] = useState<string | null>(null)
  const end = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let alive = true
    api<LogEvent[]>('GET', `/tasks/${task.id}/log`).then((l) => alive && setEvents(l)).catch(() => {})
    const on = (e: Event) => {
      const d = (e as CustomEvent).detail
      if (d.taskId === task.id) setEvents((x) => (d.e.k === 'user' && x.length && x[x.length - 1].t > d.e.t ? x : [...x, d.e]))
    }
    bus.addEventListener('log', on)
    return () => ((alive = false), bus.removeEventListener('log', on))
  }, [task.id, task.run?.startedAt])
  // разговор открывается на последнем сообщении; дальше прокрутка идёт за новыми, пока читатель сам не ушёл вверх
  const opened = useRef('')
  const seen = useRef({ n: 0, status: '', q: 0 })
  useLayoutEffect(() => {
    const box = end.current?.closest<HTMLElement>('.detail-body, .chat')
    if (!open || !box) return
    const first = opened.current !== task.id && events.length > 0
    // своё сообщение и начало работы агента всегда показываем: строка «работает…» стоит в самом низу
    const mine = (events.length > seen.current.n && events.at(-1)?.k === 'user') || (queue?.length ?? 0) > seen.current.q
    const started = task.status === 'running' && seen.current.status !== 'running'
    const nearEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 240
    seen.current = { n: events.length, status: task.status, q: queue?.length ?? 0 }
    if (!(first || mine || started || nearEnd)) return
    if (first) opened.current = task.id
    const down = () => (box.scrollTop = box.scrollHeight)
    down()
    // картинки, таблицы и поле ввода меняют высоту позже: ещё раз после раскладки
    requestAnimationFrame(down)
    if (first || mine || started) setTimeout(down, 120)
  }, [events.length, open, task.id, task.status, queue?.length])
  if (!open) return null
  // исправленные сообщения: старый текст не показываем, отметка о правке тоже не видна
  const edited = new Set(events.filter((e) => e.k === 'system' && e.name === 'edited').map((e) => Number(e.text)))
  const isPrompt = (e: LogEvent, i: number) => e.k === 'user' && (e.name === 'prompt' || (i === 0 && !task.id.startsWith('chat-') && e.text.includes('\n## ')))
  const one = (e: LogEvent, i: number) =>
    e.k === 'tool' ? <div key={i} className="log-tool"><b>{e.name}</b> {e.text}</div>
    : isPrompt(e, i) ? <details key={i} className="log-user"><summary>{tr('Задание агенту')}</summary><pre>{e.text}</pre></details>
    : e.k === 'user' ? (
      editing === `e${i}`
        ? <MsgEditor key={i} initial={e.text} onCancel={() => setEditing(null)} onSave={(t) => (setEditing(null), onEdit!(i, t))} />
        : <div key={i} className="msg-me"><div className="log-me"><MessageBody text={e.text} /></div><MsgActions text={e.text} onEdit={onEdit ? () => setEditing(`e${i}`) : undefined} /></div>
    )
    : e.k === 'error' ? <div key={i} className="log-error">{e.text}{AUTH_ERROR.test(e.text) && <Login compact />}</div>
    : e.k === 'system' ? <div key={i} className="log-system">{e.text}</div>
    : e.k === 'result' ? null
    : <div key={i} className="log-text"><Md text={e.text} /></div>
  if (!chat) return <div className="log">{events.map((e, i) => (e.k === 'system' && e.name === 'edited') || (e.k === 'user' && edited.has(i)) ? null : one(e, i))}{task.status === 'running' && <div className="log-system live">{tr('работает…')}</div>}<div ref={end} /></div>

  // В чате от агента остаётся только ответ: ход работы (инструменты, промежуточные реплики, задание) свёрнут в одну строку.
  type Turn = { who?: string; work: [LogEvent, number][]; answer?: LogEvent }
  const out: ReactNode[] = []
  let turn: Turn | null = null
  let who: string | undefined
  let shown: string | undefined
  const flush = (live: boolean) => {
    if (!turn) return
    const t = turn
    turn = null
    const texts = t.work.filter(([e]) => e.k === 'text')
    // итог запуска приходит и репликой, и событием result: показываем один раз
    const answer = t.answer ?? (live ? undefined : texts.at(-1)?.[0])
    const work = t.work.filter(([e]) => e !== answer && !(answer && e.k === 'text' && e.text === answer.text))
    const key = out.length
    const last = work.at(-1)?.[0]
    out.push(
      <div key={key} className="turn">
        {t.who && t.who !== shown && <div className="turn-who">{t.who}</div>}
        {work.length > 0 && (
          <details className="turn-work">
            <summary>{live && last ? <span className="live">{last.k === 'tool' ? `${last.name} ${last.text}` : last.text.replace(/\s+/g, ' ')}</span> : tr('Ход работы · {0}', work.length)}</summary>
            <div className="log">{work.map(([e, i]) => one(e, i))}</div>
          </details>
        )}
        {answer && <div className="msg-ai"><div className="log-text"><Md text={answer.text} /></div><MsgActions text={answer.text} /></div>}
        {!answer && !live && work.at(-1)?.[0].k === 'error' && <div className="log-error">{work.at(-1)![0].text}{AUTH_ERROR.test(work.at(-1)![0].text) && <Login compact />}</div>}
        {live && !work.length && <div className="log-system live">{tr('работает…')}</div>}
      </div>,
    )
    if (t.who) shown = t.who
    flushSides()
  }
  // вопросы по ходу работы и ответы на них не входят в ход работы агента: показываем их после текущего шага
  let sides: ReactNode[] = []
  const side = (e: LogEvent, i: number) => sides.push(
    e.k === 'user' ? one(e, i) : <div key={i} className="msg-ai aside-answer"><div className="side-label">{tr('По ходу работы')}</div><div className="log-text"><Md text={e.text} /></div><MsgActions text={e.text} /></div>,
  )
  const flushSides = () => (out.push(...sides), (sides = []))
  events.forEach((e, i) => {
    if ((e.k === 'system' && e.name === 'edited') || (e.k === 'user' && edited.has(i))) return
    if (e.name === 'side') return void side(e, i)
    if (e.k === 'system' && e.name === 'agent') return flush(false), void (who = e.text)
    // ошибки отдельных команд — часть хода работы, а не ответ
    if (isPrompt(e, i) || e.k === 'tool' || e.k === 'text' || (e.k === 'error' && turn)) return void (turn ??= { who, work: [] }).work.push([e, i])
    if (e.k === 'result') return void ((turn ??= { who, work: [] }).answer = e)
    flush(false)
    flushSides()
    out.push(one(e, i))
  })
  const live = task.status === 'running'
  if (live && !turn) turn = { who, work: [] }
  flush(live)
  flushSides()
  const lastSide = events.map((e, i) => [e, i] as const).filter(([e, i]) => e.name === 'side' && !edited.has(i)).at(-1)
  if (lastSide?.[0].k === 'user' && Date.now() - lastSide[0].t < 120_000) out.push(<div key="side-wait" className="log-system live">{tr('смотрю, что делает агент…')}</div>)
  const waiting = (queue ?? []).map((q, i) =>
    editing === `q${i}`
      ? <MsgEditor key={`q${i}`} initial={q} onCancel={() => setEditing(null)} onSave={(t) => (setEditing(null), onQueue!(i, t))} />
      : (
        <div key={`q${i}`} className="msg-me queued">
          <div className="log-me"><MessageBody text={q} /></div>
          <div className="msg-actions">
            {onQueue && <button className="icon" title={tr('Исправить')} onClick={() => setEditing(`q${i}`)}><Pencil size={13} /></button>}
            {onQueue && <button className="icon" title={tr('Убрать из очереди')} onClick={() => onQueue(i, '')}><X size={13} /></button>}
          </div>
        </div>
      ))
  return <div className="log">{out}{waiting}<div ref={end} /></div>
}

export function Detail({ task, state, onClose }: { task: Task; state: State; onClose: () => void }) {
  const [title, setTitle] = useState(task.title)
  const [body, setBody] = useState(task.body)
  const [feedback, setFeedback] = useState('')
  const [review, setReview] = useState(false)
  const [logOpen, setLogOpen] = useState(task.status === 'running')
  const [busy, setBusy] = useState(false)
  const bodyRef = useRef<HTMLTextAreaElement>(null)
  const titleRef = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    const el = titleRef.current
    if (!el) return
    el.style.height = '0'
    el.style.height = el.scrollHeight + 'px'
  }, [title])

  useEffect(() => {
    const el = bodyRef.current
    if (!el) return
    el.style.height = '0'
    el.style.height = Math.max(96, el.scrollHeight + 2) + 'px'
  }, [body])
  useEffect(() => {
    if (task.status === 'running') setLogOpen(true)
  }, [task.status])

  const patch = (b: Partial<Task>) => act('PATCH', `/tasks/${task.id}`, b)
  const post = async (path: string, b?: unknown) => {
    setBusy(true)
    const r = await act('POST', `/tasks/${task.id}/${path}`, b)
    setBusy(false)
    return r
  }
  const run = task.run
  const project = state.projects.find((p) => p.id === task.projectId)
  const agent = state.agents.find((a) => a.id === task.agentId) ?? state.agents.find((a) => a.types.includes(task.type)) ?? state.agents[0]
  const autonomy = agent?.autonomy ?? 'edits'
  const locked = task.status === 'running'
  const tomorrow = () => new Date(Date.now() + 864e5).toISOString().slice(0, 10)

  const sendBack = async () => {
    const message = feedback.trim()
    if (!message) return
    if (await post('run', { message })) setFeedback('')
  }

  return (
    <section className="detail">
      <header className="detail-head">
        {run?.branch && <code className="branch" title={tr('Ветка агента. Нажмите, чтобы скопировать')} onClick={() => (navigator.clipboard.writeText(run.branch!), toast(tr('Имя ветки скопировано'), 'ok'))}>{run.branch}</code>}
        <span className="grow" />
        <button className="icon" title={tr('Удалить задачу')} disabled={locked} onClick={async () => (await act('DELETE', `/tasks/${task.id}`)) && onClose()}><Trash2 size={15} /></button>
        <button className="icon" title={tr('Закрыть (Esc)')} onClick={onClose}><X size={16} /></button>
      </header>

      <div className="detail-body">
        <textarea ref={titleRef} className="title" rows={1} value={title} aria-label={tr('Название задачи')} onChange={(e) => setTitle(e.target.value.replace(/\n/g, ' '))} onBlur={() => title !== task.title && patch({ title })} onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), e.currentTarget.blur())} />

        <div className="props">
          <div className="prop">{tr('Статус')}<span className={'status s-' + task.status}>{STATUS[task.status]}</span></div>
          <label>{tr('Тип')}
            <select value={task.type} onChange={(e) => patch({ type: e.target.value as Task['type'] })}>
              {Object.entries(TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          <label>{tr('Приоритет')}
            <select value={task.priority} onChange={(e) => patch({ priority: Number(e.target.value) as Task['priority'] })}>
              {Object.entries(PRIORITIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          <label>{tr('Проект')}
            <select value={task.projectId ?? ''} disabled={locked || task.status === 'review'} onChange={(e) => patch({ projectId: e.target.value })}>
              <option value="">{tr('Без репозитория')}</option>
              {state.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <label>{tr('Срок')}
            <input type="date" value={task.due ?? ''} onChange={(e) => patch({ due: e.target.value })} />
          </label>
        </div>
        {task.source && task.source.kind !== 'manual' && (
          <div className="source-line">
            {SOURCES[task.source.kind]}{task.source.who && ` · ${task.source.who}`}
            {task.source.url && <> · <a href={task.source.url} target="_blank" rel="noreferrer">{tr('открыть источник')}</a></>}
            {task.links?.map((l) => <span key={l.url}> · <a href={l.url} target="_blank" rel="noreferrer">{l.label}</a></span>)}
          </div>
        )}

        <textarea ref={bodyRef} className="body" value={body} placeholder={tr('Контекст для агента: что сделать, где искать, как проверить, что готово.')} onChange={(e) => setBody(e.target.value)} onBlur={() => body !== task.body && patch({ body })} />
        <TaskContext task={task} />
        <PluginPanels state={state} task={task} />

        {task.status === 'inbox' && (
          <div className="actions">
            <button className="primary" onClick={() => patch({ status: 'queue', snoozedUntil: undefined })}>{tr('Принять в очередь')}</button>
            <button onClick={() => patch({ snoozedUntil: tomorrow() })}>{tr('Отложить до завтра')}</button>
            <button onClick={() => patch({ status: 'dropped' })}>{tr('Выкинуть')}</button>
          </div>
        )}

        {task.status === 'queue' && <PlanBlock task={task} />}

        {(task.status === 'queue' || task.status === 'done' || task.status === 'dropped') && (
          <div className="assign">
            <h3 className="label">{task.status === 'queue' ? tr('Агент') : tr('Запустить заново')}</h3>
            <div className="props">
              <label>{tr('Агент')}
                <select value={agent?.id ?? ''} onChange={(e) => patch({ agentId: e.target.value })}>
                  {state.agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select>
              </label>
            </div>
            <textarea className="order" rows={2} value={feedback} placeholder={tr('Поручение агенту (необязательно)')} onChange={(e) => setFeedback(e.target.value)} />
            <div className="actions">
              <button className="primary" disabled={busy || (task.status === 'queue' && task.plan?.status === 'drafting')} title={task.status === 'queue' && task.plan?.status === 'drafting' ? tr('Агент ещё пишет план') : undefined} onClick={async () => (await post('run', feedback.trim() ? { message: feedback.trim() } : {})) && setFeedback('')}>{tr('Отдать агенту')}</button>
              {task.status === 'queue' && <button onClick={() => patch({ status: 'inbox' })}>{tr('Вернуть в инбокс')}</button>}
              {task.status === 'dropped' && <button onClick={() => patch({ status: 'inbox' })}>{tr('Вернуть в инбокс')}</button>}
              {(task.status === 'done' || task.status === 'dropped') && <button disabled={busy} title={tr('Задача снова в работе: тот же разговор и та же ветка')} onClick={async () => (setBusy(true), (await act('POST', `/tasks/${task.id}/reopen`)) && onClose(), setBusy(false))}>{tr('Вернуть в работу')}</button>}
            </div>
          </div>
        )}

        {run && task.status !== 'queue' && (
          <div className="run">
            <h3 className="label">{tr('Запуск')}</h3>
            <div className="run-meta">
              {run.agentName && <span>{run.agentName}</span>}
              <span>{MODELS[run.model] ?? run.model}</span>
              {run.endedAt && <span>{duration(run.endedAt - run.startedAt)}</span>}
              {run.costUsd != null && <span>${run.costUsd.toFixed(2)}</span>}
              {project && <span>{project.name}</span>}
            </div>

            {task.status === 'running' && (
              <div className="actions">
                <button disabled={busy} onClick={() => post('stop')}>{tr('Остановить')}</button>
              </div>
            )}

            {run.error && task.status !== 'running' && <div className="log-error">{run.error}</div>}
            {run.status === 'stopped' && !run.error && <div className="log-system">{tr('Агент остановлен. Можно посмотреть, что он успел, и продолжить комментарием.')}</div>}
            {run.summary && task.status !== 'running' && (
              <div className="summary"><Md text={run.summary} /></div>
            )}

            {task.status !== 'running' && (
              <div className="actions">
                {run.repo && <button className={task.status === 'review' ? 'primary' : ''} onClick={() => setReview(true)}>{tr('Смотреть изменения')}</button>}
                {task.status === 'review' && (
                  <>
                    <button className={run.repo ? '' : 'primary'} disabled={busy} onClick={() => post('accept')} title={run.repo ? tr('Закоммитить в ветку агента и закрыть задачу') : tr('Закрыть задачу')}>{tr('Принять')}</button>
                    <button disabled={busy} onClick={() => post('discard')} title={tr('Удалить ветку и worktree, задача вернётся в очередь')}>{tr('Отбросить')}</button>
                  </>
                )}
              </div>
            )}

            {task.status === 'review' && run.sessionId && (
              <div className="feedback">
                <textarea value={feedback} placeholder={tr('Что поправить? Агент продолжит с того же места.')} onChange={(e) => setFeedback(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && (e.preventDefault(), true) && sendBack()} />
                <button disabled={busy || !feedback.trim()} onClick={sendBack}>{tr('Вернуть агенту')}</button>
              </div>
            )}

            <button className="log-toggle" onClick={() => setLogOpen(!logOpen)}>{tr('Журнал агента')}{' '}<span>{logOpen ? tr('скрыть') : tr('показать')}</span></button>
            <Log task={task} open={logOpen} />
          </div>
        )}
      </div>

      {review && (
        <Suspense fallback={<div className="overlay"><div className="boot">{tr('Открываю редактор…')}</div></div>}>
          <Review task={task} onClose={() => setReview(false)} />
        </Suspense>
      )}
    </section>
  )
}
