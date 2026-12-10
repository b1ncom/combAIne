import { tr } from './i18n.ts'
import { Flag, Minus, Plus, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { PipeNode, Pipeline } from '../../server/store.ts'
import { act, type State } from './api.ts'

const W = 230
const H = 92
const ENDS: Record<string, string> = { '@review': tr('Мне на решение'), '@done': tr('Закрыть задачу'), '@inbox': tr('Оставить в инбоксе') }
const isAgent = (n: PipeNode) => !n.kind || n.kind === 'agent' || n.kind === 'each'
const short = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)

/** Редактор пайплайна: шаги на холсте, стрелки между ними, справа настройки выбранного шага. */
export function PipelineEditor({ state }: { state: State }) {
  const saved = state.pipelines?.[0]
  const create = () => {
    const first = state.agents[0]?.id ?? ''
    const reply = (state.agents.find((a) => a.types.includes('reply')) ?? state.agents[0])?.id ?? ''
    const arch = (state.agents.find((a) => /архитект/i.test(a.name)) ?? state.agents[0])?.id ?? ''
    const next: Pipeline = {
      id: 'board', name: tr('Схема работы'), enabled: false, trigger: { on: 'arrive' }, start: 'in',
      nodes: [
        { id: 'in', name: tr('Диспетчер'), kind: 'route', agentId: first, prompt: tr('Разбирай входящие задачи. Алерты мониторинга отдавай дежурному. Всё, где нужно просто ответить человеку, отдавай помощнику по ответам. Остальное оставляй мне.'), x: 40, y: 120, routes: [{ when: tr('алерт от мониторинга: Alertmanager, Grafana, SLO, упавший сервис'), to: 'duty' }, { when: tr('нужно ответить человеку в треде, кода и расследования не требуется'), to: 'reply' }, { when: tr('большая задача: фича или рефакторинг, затрагивает несколько файлов'), to: 'split' }, { when: '', to: '@inbox' }] },
        { id: 'duty', name: tr('Дежурный: разобраться'), kind: 'agent', agentId: first, prompt: tr('Ты дежурный. Разберись, что случилось: прочитай тред, логи и метрики, если нужно — код. Ничего не меняй и никому не пиши. В конце коротко: что сломалось, насколько серьёзно, вероятная причина, что предлагаешь.'), x: 520, y: 20, routes: [{ when: '', to: 'me' }] },
        { id: 'me', name: tr('Моё решение'), kind: 'ask', agentId: first, prompt: '', x: 980, y: 20, routes: [{ when: tr('Отдать в разработку'), to: 'fix' }, { when: tr('Игнорировать'), to: '@done' }] },
        { id: 'fix', name: tr('Разработка: починить'), kind: 'agent', agentId: first, prompt: tr('Исправь причину, найденную дежурным. Минимальное изменение, проверь сборкой и быстрыми тестами.'), x: 1440, y: 20, routes: [] },
        { id: 'split', name: tr('Архитектор: разбить'), kind: 'agent', agentId: arch, prompt: tr('Это большая задача. Изучи код и разбей её на подзадачи по порядку: после каждой проект должен собираться. Для каждой: что сделать, в каких файлах и функциях, как проверить. Ничего не меняй. Верни нумерованный список подзадач.'), x: 520, y: 460, routes: [{ when: '', to: 'talk' }] },
        { id: 'talk', name: tr('Обсуждение плана'), kind: 'ask', agentId: first, prompt: '', x: 980, y: 460, routes: [{ when: tr('Идём дальше'), to: 'parts' }, { when: tr('Отменить'), to: '@done' }] },
        { id: 'parts', name: tr('Сделать по частям'), kind: 'each', agentId: first, prompt: tr('Сделай подзадачу минимальным изменением в стиле окружающего кода.'), x: 1440, y: 460, routes: [{ when: '', to: 'check' }] },
        { id: 'check', name: tr('Сверка с планом'), kind: 'agent', agentId: arch, prompt: tr('Посмотри все изменения в ветке (git diff от начала ветки) и сверь с планом: что забыто, что не сходится между подзадачами, что сломано. Мелочи исправь сам, остальное перечисли.'), x: 1900, y: 460, routes: [] },
        { id: 'reply', name: tr('Черновик ответа'), kind: 'agent', agentId: reply, prompt: tr('Прочитай тред и подготовь черновик ответа от моего имени. Ничего не отправляй.'), x: 520, y: 240, routes: [] },
      ],
    }
    act('POST', '/pipelines', { pipelines: [next] })
  }
  if (!saved)
    return (
      <main className="agent-form">
        <h2>{tr('Схема работы')}</h2>
        <p className="hint">{tr('Источники → диспетчер → агенты.')}</p>
        <div className="actions"><button className="primary" onClick={create}>{tr('Создать схему с примером')}</button></div>
      </main>
    )
  return <Board key={saved.id} state={state} saved={saved} />
}

function Board({ state, saved }: { state: State; saved: Pipeline }) {
  const all = state.pipelines ?? []
  const id = saved.id
  const [p, setP] = useState<Pipeline>(saved)
  const [sel, setSel] = useState<string | null>(saved.start ?? null)
  const drag = useRef<{ id: string; dx: number; dy: number; moved: boolean } | null>(null)
  const pan = useRef<{ sx: number; sy: number; vx: number; vy: number; moved: boolean } | null>(null)
  const canvas = useRef<HTMLDivElement>(null)
  const [view, setView] = useState({ x: 60, y: 60, k: 1 })
  const latest = useRef(p)
  latest.current = p
  useEffect(() => { if (!drag.current) setP(saved) }, [JSON.stringify(saved)])

  const commit = (next: Pipeline) => (setP(next), act('POST', '/pipelines', { pipelines: all.map((x) => (x.id === next.id ? next : x)) }))
  const patchNode = (nid: string, b: Partial<PipeNode>) => commit({ ...p, nodes: p.nodes.map((n) => (n.id === nid ? { ...n, ...b } : n)) })
  const node = p.nodes.find((n) => n.id === sel)
  const agentName = (aid: string) => state.agents.find((a) => a.id === aid)?.name ?? tr('агент не выбран')

  const addNode = () => {
    const nid = 'n' + Date.now().toString(36)
    const last = p.nodes.at(-1)
    const n: PipeNode = { id: nid, name: tr('Шаг {0}', p.nodes.length + 1), agentId: state.agents[0]?.id ?? '', prompt: '', x: last ? last.x + W + 230 : 40, y: last ? last.y : 60, routes: [] }
    // новый шаг сразу продолжает цепочку: так схема не разваливается на островки
    const nodes = last && !last.routes.length ? p.nodes.map((x) => (x.id === last.id ? { ...x, routes: [{ when: '', to: nid }] } : x)) : p.nodes
    commit({ ...p, start: p.start || nid, nodes: [...nodes, n] })
    setSel(nid)
  }
  // «Новый шаг для агента» в списке «кому передать»: шаг создаётся справа и сразу подключается
  const pickTarget = (from: PipeNode, i: number, to: string) => {
    if (!to.startsWith('+')) return patchNode(from.id, { routes: from.routes.map((x, j) => (j === i ? { ...x, to } : x)) })
    const agent = state.agents.find((a) => a.id === to.slice(1))
    const nid = 'n' + Date.now().toString(36)
    const taken = p.nodes.filter((n) => Math.abs(n.x - (from.x + W + 230)) < W).map((n) => n.y)
    let y = from.y
    while (taken.some((t) => Math.abs(t - y) < H + 30)) y += H + 40
    const n: PipeNode = { id: nid, name: agent?.name ?? tr('Новый шаг'), agentId: agent?.id ?? '', prompt: '', x: from.x + W + 230, y, routes: [] }
    commit({ ...p, nodes: [...p.nodes.map((x) => (x.id === from.id ? { ...x, routes: x.routes.map((r, j) => (j === i ? { ...r, to: nid } : r)) } : x)), n] })
  }
  // новое условие встаёт перед «в остальных случаях»: условия проверяются сверху вниз
  const addRule = (n: PipeNode) => {
    const rule = { when: '', to: n.kind === 'ask' ? '@done' : n.kind === 'route' ? '@inbox' : '@review' }
    const at = n.kind === 'ask' ? -1 : n.routes.findIndex((r) => !r.when.trim())
    const routes = at < 0 || !n.routes.length ? [...n.routes, rule] : [...n.routes.slice(0, at), { ...rule, when: ' ' }, ...n.routes.slice(at)]
    patchNode(n.id, { routes })
  }

  const removeNode = (nid: string) => {
    const nodes = p.nodes.filter((n) => n.id !== nid).map((n) => ({ ...n, routes: n.routes.filter((r) => r.to !== nid) }))
    commit({ ...p, nodes, start: p.start === nid ? (nodes[0]?.id ?? '') : p.start })
    setSel(nodes[0]?.id ?? null)
  }

  // Доска: тянется за фон, колесо и два пальца двигают, ⌘/Ctrl+колесо и щипок масштабируют.
  const toWorld = (cx: number, cy: number) => {
    const r = canvas.current!.getBoundingClientRect()
    return { x: (cx - r.left - view.x) / view.k, y: (cy - r.top - view.y) / view.k }
  }
  const fit = (nodes = latest.current?.nodes ?? []) => {
    const el = canvas.current
    if (!el) return
    if (!nodes.length) return setView({ x: 60, y: 60, k: 1 })
    const x0 = Math.min(...nodes.map((n) => n.x)) - 210, y0 = Math.min(...nodes.map((n) => n.y))
    const x1 = Math.max(...nodes.map((n) => n.x + W)), y1 = Math.max(...nodes.map((n) => n.y + H + 40))
    const k = Math.min(1, (el.clientWidth - 120) / (x1 - x0), (el.clientHeight - 120) / (y1 - y0))
    const kk = Math.max(0.5, k)
    // схема не влезла целиком: показываем её начало, а не середину с обрезанным диспетчером
    setView({ k: kk, x: k < kk ? 24 - x0 * kk : (el.clientWidth - (x1 - x0) * kk) / 2 - x0 * kk, y: Math.max(48, (el.clientHeight - (y1 - y0) * kk) / 3) - y0 * kk })
  }
  const zoom = (factor: number, cx?: number, cy?: number) => setView((v) => {
    const el = canvas.current!
    const r = el.getBoundingClientRect()
    const px = (cx ?? r.left + el.clientWidth / 2) - r.left, py = (cy ?? r.top + el.clientHeight / 2) - r.top
    const k = Math.min(1.6, Math.max(0.4, v.k * factor))
    return { k, x: px - ((px - v.x) * k) / v.k, y: py - ((py - v.y) * k) / v.k }
  })
  useEffect(() => { fit(saved.nodes) }, [id])
  useEffect(() => {
    const el = canvas.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      if (e.ctrlKey || e.metaKey) zoom(Math.exp(-e.deltaY * 0.01), e.clientX, e.clientY)
      else setView((v) => ({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  const down = (e: React.PointerEvent, n: PipeNode) => {
    e.stopPropagation()
    setSel(n.id)
    const w = toWorld(e.clientX, e.clientY)
    drag.current = { id: n.id, dx: w.x - n.x, dy: w.y - n.y, moved: false }
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }
  const panDown = (e: React.PointerEvent) => {
    pan.current = { sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y, moved: false }
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }
  const move = (e: React.PointerEvent) => {
    const g = pan.current
    if (g) {
      if (Math.abs(e.clientX - g.sx) + Math.abs(e.clientY - g.sy) > 3) g.moved = true
      return setView((v) => ({ ...v, x: g.vx + e.clientX - g.sx, y: g.vy + e.clientY - g.sy }))
    }
    const d = drag.current
    if (!d || !latest.current) return
    d.moved = true
    const w = toWorld(e.clientX, e.clientY)
    const x = Math.round((w.x - d.dx) / 10) * 10
    const y = Math.round((w.y - d.dy) / 10) * 10
    setP({ ...latest.current, nodes: latest.current.nodes.map((n) => (n.id === d.id ? { ...n, x, y } : n)) })
  }
  const up = () => {
    if (pan.current) {
      if (!pan.current.moved) setSel(null)
      pan.current = null
      return
    }
    const d = drag.current
    drag.current = null
    if (d?.moved && latest.current) commit(latest.current)
  }

  const start = p.nodes.find((n) => n.id === p.start)
  const sources = [...Object.values(state.settings.collectors).filter((c) => c.enabled).map((c) => c.name), ...(state.settings.meetingTasks ? [tr('Встречи')] : [])]
  const edges = p.nodes.flatMap((n) => {
    const inner = n.routes.map((r, i) => ({ r, i })).filter(({ r }) => p.nodes.some((x) => x.id === r.to))
    return inner.map(({ r, i }, k) => {
      const t = p.nodes.find((x) => x.id === r.to)!
      const x1 = n.x + W, y1 = n.y + H / 2 + (k - (inner.length - 1) / 2) * 16, x2 = t.x, y2 = t.y + H / 2
      const self = t.id === n.id
      const back = !self && x2 < x1 + 30
      const c = back ? 140 : Math.max(50, (x2 - x1) / 2)
      const d = self
        ? `M ${x1} ${y1} C ${x1 + 70} ${y1 - 90}, ${n.x - 70} ${y1 - 90}, ${n.x} ${y2}`
        : back
          ? `M ${x1} ${y1} C ${x1 + c} ${y1 + 130}, ${x2 - c} ${y2 + 130}, ${x2} ${y2}`
          : `M ${x1} ${y1} C ${x1 + c} ${y1}, ${x2 - c} ${y2}, ${x2} ${y2}`
      const label = r.when.trim() ? short(r.when.trim(), 26) : n.routes.length > 1 ? tr('иначе') : ''
      return { key: `${n.id}-${i}`, d, label, lx: self ? n.x + W / 2 : (x1 + x2) / 2, ly: self ? y1 - 70 : (y1 + y2) / 2 + (back ? 98 : 0), on: n.id === sel }
    })
  })

  return (
    <main className="pipe">
      <header className="pipe-head">
        <h2>{tr('Схема работы')}</h2>
        <label className="check"><input type="checkbox" checked={p.enabled} onChange={(e) => commit({ ...p, enabled: e.target.checked, trigger: { on: 'arrive' } })} />{tr('Включена')}</label>
        <span className="grow" />
        <button className="pipe-add" onClick={addNode}><Plus size={14} />{tr('Шаг')}</button>
      </header>

      <div className="pipe-body">
        <div className="pipe-canvas" ref={canvas} style={{ backgroundPosition: `${view.x}px ${view.y}px`, backgroundSize: `${20 * view.k}px ${20 * view.k}px` }} onPointerDown={panDown} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
          <div className="pipe-space" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})` }}>
            <svg width="1" height="1" aria-hidden>
              <defs>
                <marker id="arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 1 L 9 5 L 0 9 z" className="arr" /></marker>
                <marker id="arr-on" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 1 L 9 5 L 0 9 z" className="arr on" /></marker>
              </defs>
              {start && sources.map((name, i) => {
                const y = start.y + H / 2 + (i - (sources.length - 1) / 2) * 38
                return <path key={name} className="edge src" d={`M ${start.x - 190 + 104} ${y} C ${start.x - 50} ${y}, ${start.x - 50} ${start.y + H / 2}, ${start.x} ${start.y + H / 2}`} markerEnd="url(#arr)" />
              })}
              {edges.map((e) => <path key={e.key} d={e.d} className={'edge' + (e.on ? ' on' : '')} markerEnd={`url(#${e.on ? 'arr-on' : 'arr'})`} />)}
            </svg>
            {start && sources.map((name, i) => {
              const y = start.y + H / 2 + (i - (sources.length - 1) / 2) * 38
              return <span key={name} className="psource" style={{ left: start.x - 190, top: y }}>{name}</span>
            })}
            {edges.filter((e) => e.label).map((e) => <span key={e.key} className={'edge-label' + (e.on ? ' on' : '')} style={{ left: e.lx, top: e.ly }}>{e.label}</span>)}
            {p.nodes.map((n) => {
              const ends = n.routes.filter((r) => ENDS[r.to])
              return (
                <div key={n.id} className={'pnode' + (n.id === sel ? ' on' : '') + (n.kind === 'ask' ? ' ask' : n.kind === 'route' ? ' router' : '')} style={{ left: n.x, top: n.y, width: W, height: H }} onPointerDown={(e) => down(e, n)}>
                  <i className="port in" /><i className="port out" />
                  <small className="pnode-who">{n.id === p.start && <em>{tr('старт')}</em>}{n.kind === 'ask' ? tr('ваше решение') : n.kind === 'route' ? tr('решает, кому передать') : n.kind === 'each' ? tr('{0} · по частям', agentName(n.agentId)) : agentName(n.agentId)}</small>
                  <b>{n.name}</b>
                  <p>{n.kind === 'ask' ? (n.routes.length ? n.routes.map((r) => r.when.trim() || tr('дальше')).join(' · ') : tr('Варианты не заданы')) : n.prompt.trim() ? short(n.prompt.trim().replace(/\s+/g, ' '), 64) : n.kind === 'route' ? tr('Правила не заданы') : tr('Задание не задано')}</p>
                  <div className="pends">
                    {ends.map((r, i) => <span key={i}>{r.when.trim() ? short(r.when.trim(), 24) : n.routes.length > 1 ? tr('иначе') : tr('после шага')}<b>{ENDS[r.to].toLowerCase()}</b></span>)}
                    {!n.routes.length && isAgent(n) && <span>{tr('после шага')}<b>{ENDS['@review'].toLowerCase()}</b></span>}
                  </div>
                </div>
              )
            })}
          </div>
          {!p.nodes.length && <p className="hint pipe-empty">{tr('Шагов пока нет.')}</p>}
          <div className="pipe-zoom" onPointerDown={(e) => e.stopPropagation()}>
            <button className="icon" title={tr('Мельче')} onClick={() => zoom(1 / 1.2)}><Minus size={14} /></button>
            <button className="pipe-fit" title={tr('Показать всю схему')} onClick={() => fit()}>{Math.round(view.k * 100)}%</button>
            <button className="icon" title={tr('Крупнее')} onClick={() => zoom(1.2)}><Plus size={14} /></button>
          </div>
        </div>

        <aside className="pipe-side">
          {node ? (
            <>
              <input className="pipe-name" value={node.name} aria-label={tr('Название шага')} onChange={(e) => setP({ ...p, nodes: p.nodes.map((n) => (n.id === node.id ? { ...n, name: e.target.value } : n)) })} onBlur={() => commit(p)} />
              <div className="seg" role="tablist">
                {([['route', tr('Диспетчер')], ['agent', tr('Агент')], ['ask', tr('Я')]] as const).map(([k, label]) => {
                  const on = k === 'agent' ? isAgent(node) : node.kind === k
                  return <button key={k} role="tab" aria-selected={on} className={on ? 'on' : ''} onClick={() => !on && patchNode(node.id, { kind: k })}>{label}</button>
                })}
              </div>
              {isAgent(node) && (
                <>
                  <select value={node.agentId} aria-label={tr('Агент')} onChange={(e) => patchNode(node.id, { agentId: e.target.value })}>
                    {state.agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                  </select>
                  <textarea rows={6} value={node.prompt} placeholder={tr('Что агент делает на этом шаге')} aria-label={tr('Задание')} onChange={(e) => setP({ ...p, nodes: p.nodes.map((n) => (n.id === node.id ? { ...n, prompt: e.target.value } : n)) })} onBlur={() => commit(p)} />
                  <label className="check"><input type="checkbox" checked={node.kind === 'each'} onChange={(e) => patchNode(node.id, { kind: e.target.checked ? 'each' : 'agent' })} />{tr('Делать по частям')}</label>
                </>
              )}
              <h4>{node.kind === 'ask' ? tr('Мои решения') : node.kind === 'route' ? tr('Правила') : tr('После шага')}</h4>
              <div className="rules">
                {node.routes.map((r, i) => (
                  <div key={i} className="rule">
                    <span className="rule-if">{node.kind === 'ask' ? tr('Скажу') : tr('Если')}</span>
                    <textarea rows={node.kind === 'ask' ? 1 : 2} value={r.when} placeholder={node.kind === 'ask' ? tr('отдай в разработку') : tr('в остальных случаях')} onChange={(e) => setP({ ...p, nodes: p.nodes.map((n) => (n.id === node.id ? { ...n, routes: n.routes.map((x, j) => (j === i ? { ...x, when: e.target.value } : x)) } : n)) })} onBlur={() => commit(p)} />
                    <button className="icon" title={tr('Убрать')} onClick={() => patchNode(node.id, { routes: node.routes.filter((_, j) => j !== i) })}><Trash2 size={13} /></button>
                    <span className="rule-to">→</span>
                    <select value={r.to} aria-label={tr('Кому передать')} onChange={(e) => pickTarget(node, i, e.target.value)}>
                      <optgroup label={tr('Шаги')}>
                        {p.nodes.filter((n) => n.id !== node.id).map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}
                        {isAgent(node) && <option value={node.id}>{tr('Повторить этот шаг')}</option>}
                      </optgroup>
                      <optgroup label={tr('Новый шаг для агента')}>
                        {state.agents.map((a) => <option key={a.id} value={'+' + a.id}>{a.name}</option>)}
                      </optgroup>
                      <optgroup label={tr('Закончить')}>
                        {node.kind !== 'ask' && <option value="@review">{tr('Принести мне')}</option>}
                        {node.kind === 'route' && <option value="@inbox">{tr('Оставить в инбоксе')}</option>}
                        <option value="@done">{tr('Закрыть задачу')}</option>
                      </optgroup>
                    </select>
                  </div>
                ))}
              </div>
              <button onClick={() => addRule(node)}><Plus size={14} />{node.kind === 'ask' ? tr('Решение') : tr('Условие')}</button>
              <div className="actions pipe-node-actions">
                {p.start !== node.id && <button onClick={() => commit({ ...p, start: node.id })}><Flag size={14} />{tr('Начинать с него')}</button>}
                <span className="grow" />
                <button className="ghost" onClick={() => removeNode(node.id)}>{tr('Удалить шаг')}</button>
              </div>
            </>
          ) : (
            <p className="hint">{tr('Выберите шаг.')}</p>
          )}
        </aside>
      </div>
    </main>
  )
}
