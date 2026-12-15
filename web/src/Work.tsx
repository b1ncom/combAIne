import { tr } from './i18n.ts'
import { ArrowUp, Check, FileDiff, Square, Undo2 } from 'lucide-react'
import { Fragment, lazy, Suspense, useEffect, useMemo, useState } from 'react'
import { act, AUTONOMY, clock, duration, MODELS, reason, SOURCES, TYPES, workQueue, type State, type Task } from './api.ts'
import { Log } from './Detail.tsx'
import { Md } from './Md.tsx'
import { useAttach } from './Attach.tsx'

const Review = lazy(() => import('./Review.tsx'))

/** План — первое сообщение агента в разговоре по задаче: его читают и отвечают на него обычным сообщением. */
function PlanMessage({ task }: { task: Task }) {
  const p = task.plan
  if (!p) return null
  if (p.status === 'drafting') return <p className="hint working">{tr('Агент пишет план…')}</p>
  return (
    <>
      {p.status === 'failed' && (
        <p className="hint err">{tr('План не получился:')}{' '}{p.error} <button className="ghost" onClick={() => act('POST', `/tasks/${task.id}/plan`, {})}>{tr('Попробовать ещё раз')}</button></p>
      )}
    </>
  )
}

export function Work({ state }: { state: State }) {
  const queue = useMemo(() => workQueue(state.tasks), [state.tasks])
  const [pinned, setPinned] = useState<string | null>(null)
  const [text, setText] = useState('')
  const [review, setReview] = useState(false)
  const [busy, setBusy] = useState(false)

  // Текущая задача остаётся на экране, пока по ней не принято решение, даже если агент ещё работает.
  const pinnedTask = state.tasks.find((t) => t.id === pinned && ['queue', 'running', 'review'].includes(t.status))
  const task: Task | undefined = pinnedTask ?? queue[0]
  useEffect(() => {
    if (task && task.id !== pinned) setPinned(task.id)
  }, [task?.id])
  useEffect(() => setText(''), [task?.id])
  // агент, которого владелец выбрал для следующего сообщения; пока не выбран, отвечает тот, кто вёл разговор
  const [pick, setPick] = useState<string | null>(null)
  const attach = useAttach()
  useEffect(() => setPick(null), [task?.id, task?.run?.agentId])

  const running = state.tasks.filter((t) => t.status === 'running')
  const project = state.projects.find((p) => p.id === task?.projectId)
  const patch = (b: Partial<Task>) => task && act('PATCH', `/tasks/${task.id}`, b)

  const go = (id: string | null) => (setPinned(id), setReview(false))
  const send = async () => {
    if (!task || busy) return
    // те же условия, что у кнопки: Enter не должен обходить одобрение плана и слать пустой ответ
    const empty = !text.trim() && !attach.has
    if (attach.busy || (isRunning ? empty : task.run?.sessionId ? empty : task.plan?.status === 'drafting')) return
    setBusy(true)
    const message = attach.withFiles(text)
    // поле очищается сразу: сервер отвечает быстро, а агент думает в фоне
    setText('')
    attach.clear()
    const agentId = pick && pick !== task.run?.agentId ? pick : undefined
    if (!(await act('POST', `/tasks/${task.id}/run`, { ...(message ? { message } : {}), ...(agentId ? { agentId } : {}) }))) setText(message)
    setBusy(false)
  }
  const done = async () => {
    if (!task) return
    setBusy(true)
    await act('POST', `/tasks/${task.id}/accept`)
    setBusy(false)
    go(null)
  }

  const run = task?.run
  const isRunning = task?.status === 'running' || (!!task && state.sending.includes(task.id))

  return (
    <div className="work">
      <aside className="side">
        {([
          [tr('Очередь'), queue.filter((t) => !t.hold), 'num'],
          [tr('У агентов'), running, 'live'],
          [tr('На холде'), queue.filter((t) => t.hold), 'held'],
        ] as const).map(([title, list, kind]) => (list.length > 0 || kind === 'num') && (
          <Fragment key={title}>
            <h3 className="label">{title}<span className="n">{list.length}</span></h3>
            <div className="wq">
              {list.map((t, i) => (
                <button key={t.id} className={'wq-item' + (t.id === task?.id ? ' on' : '') + (kind === 'held' ? ' held' : '')} onClick={() => go(t.id)}>
                  <span className={'wq-n' + (kind === 'live' ? ' live' : '')}>{kind === 'num' ? i + 1 : kind === 'held' ? '·' : ''}</span>
                  <span className="wq-main">
                    <span className="wq-title">{t.title}</span>
                    <small>{kind === 'live' ? t.run?.lastLine || tr('начинает') : reason(t) || TYPES[t.type]}</small>
                  </span>
                </button>
              ))}
              {kind === 'num' && !list.length && <p className="hint">{tr('Очередь пуста.')}</p>}
            </div>
          </Fragment>
        ))}
      </aside>

      {task ? (
        <main className="desk" key={task.id}>
          <header className="desk-head">
            <div className="desk-title">
              <h1>{task.title}</h1>
              <div className="desk-meta">
                {[reason(task), TYPES[task.type], project?.name, task.source && task.source.kind !== 'manual' && SOURCES[task.source.kind], task.source?.who].filter(Boolean).join(' · ')}
                {task.source?.url && <> · <a href={task.source.url} target="_blank" rel="noreferrer">{tr('источник')}</a></>}
                {task.links?.map((l) => <span key={l.url}> · <a href={l.url} target="_blank" rel="noreferrer">{l.label}</a></span>)}
              </div>
              {task.hold && (
                <div className="hold">
                  <span title={task.hold.what}>{tr('На холде:')}{' '}{task.hold.what}</span>
                  <button className="ghost" onClick={() => act('POST', `/tasks/${task.id}/hold`, { check: true })}>{tr('Проверить')}</button>
                  <button className="ghost" onClick={() => act('POST', `/tasks/${task.id}/hold`, { off: true })}>{tr('Снять')}</button>
                </div>
              )}
            </div>
            <div className="actions">
              {(run?.repo || task.projectId) && <button onClick={() => setReview(true)}><FileDiff size={15} />{tr('Код')}</button>}
              {isRunning && <button onClick={() => act('POST', `/tasks/${task.id}/stop`)}><Square size={12} fill="currentColor" />{tr('Остановить')}</button>}
              <button className="icon" title={tr('Вернуть в инбокс')} aria-label={tr('Вернуть в инбокс')} disabled={isRunning} onClick={() => (patch({ status: 'inbox' }), go(null))}><Undo2 size={16} /></button>
              <button disabled={busy || isRunning} title={run?.repo && task.status === 'review' ? tr('Принять изменения и закрыть задачу') : tr('Закрыть задачу')} onClick={done}><Check size={15} strokeWidth={2.5} />{tr('Готово')}</button>
            </div>
          </header>

          <div className="chat">
            {task.body.trim() && <div className="brief"><Md text={task.body} /></div>}
            <PlanMessage task={task} />
            {run && (
              <div className="run-meta">
                {run.agentName && <span>{run.agentName}</span>}
                <span>{MODELS[run.model] ?? run.model}</span>
                {run.endedAt && <span>{duration(run.endedAt - run.startedAt)}</span>}
                {run.costUsd != null && <span>${run.costUsd.toFixed(2)}</span>}
                {run.branch && <span>{run.branch}</span>}
              </div>
            )}
            <Log task={isRunning ? { ...task, status: 'running' } : task} open chat queue={task.queue}
              onQueue={(index, text) => act('PATCH', `/tasks/${task.id}/queue`, { index, text })}
              onEdit={(index, text) => act('POST', `/tasks/${task.id}/edit`, { index, text })} />
            {run?.error && !isRunning && <div className="log-error">{run.error}</div>}
            {task.subtasks && task.subtasks.length > 0 && (
              <ol className="subtasks">
                {task.subtasks.map((x, i) => <li key={i} className={x.status} title={x.details}>{x.title}</li>)}
              </ol>
            )}
          </div>

          <footer className="composer">
            <div className={'composer-box' + (attach.over ? ' drop' : '')} {...attach.handlers}>
            {attach.chips}
            <textarea
              value={text}
              placeholder={isRunning ? tr('Агент работает. Спросите, как дела, или напишите поручение — оно встанет в очередь') : task.pipe?.status === 'waiting' ? tr('Ответить агенту или написать решение') : run?.sessionId ? tr('Ответить агенту') : task.plan?.text ? tr('Ответить на план') : tr('Что сделать (необязательно)')}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && (e.preventDefault(), true) && send()}
            />
            <div className="composer-bar">
              <select value={task.projectId ?? ''} disabled={isRunning || !!run} onChange={(e) => patch({ projectId: e.target.value })} title={tr('Репозиторий')}>
                <option value="">{tr('Без репозитория')}</option>
                {state.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
              <select value={pick ?? (state.agents.find((a) => a.id === (task.run?.sessionId || isRunning ? task.run?.agentId : undefined)) ?? state.agents.find((a) => a.id === task.agentId) ?? state.agents.find((a) => a.types.includes(task.type)) ?? state.agents[0])?.id ?? ''} disabled={isRunning} onChange={(e) => (setPick(e.target.value), patch({ agentId: e.target.value }))} title={tr('Кто ответит на следующее сообщение')}>
                {state.agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
              {attach.button}
              {state.pipelines?.[0] && !task.pipe && <button className="ghost" disabled={isRunning} title={tr('Отдать задачу диспетчеру: он решит, кому её передать')} onClick={() => act('POST', `/tasks/${task.id}/pipeline`, { pipelineId: state.pipelines![0].id })}>{tr('По схеме')}</button>}
              <span className="grow" />
              <button className={'send' + (run?.sessionId ? '' : ' labeled')} title={!run && task.plan?.status === 'drafting' ? tr('Агент ещё пишет план') : run?.sessionId ? tr('Отправить (Enter, перенос строки — Shift+Enter)') : tr('Отдать агенту (Enter, перенос строки — Shift+Enter)')} disabled={busy || attach.busy || ((isRunning || !!run?.sessionId) && !text.trim() && !attach.has) || (!isRunning && !run && task.plan?.status === 'drafting')} onClick={send}>
                {!run?.sessionId && tr('Отдать агенту')}<ArrowUp size={16} strokeWidth={2.5} />
              </button>
            </div>
            </div>
          </footer>

          {review && (
            <Suspense fallback={<div className="overlay"><div className="boot">{tr('Открываю редактор…')}</div></div>}>
              <Review task={task} onClose={() => setReview(false)} />
            </Suspense>
          )}
        </main>
      ) : (
        <main className="desk idle">
          <h1>{tr('Всё разобрано')}</h1>
        </main>
      )}
    </div>
  )
}
