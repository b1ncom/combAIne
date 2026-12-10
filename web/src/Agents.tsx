import { tr } from './i18n.ts'
import { ChevronRight, Plus, RefreshCw, Trash2, Video } from 'lucide-react'
import { useEffect, useState } from 'react'
import { act, ago, MODELS, type State, toast, MEETING_SOURCES } from './api.ts'
import { collectNow, SourceIcon } from './App.tsx'
import { PipelineEditor } from './Pipelines.tsx'

type Agent = State['agents'][number]
type Collector = State['settings']['collectors'][string]
type Connectors = Agent['connectors']

const since = (t: number) => (ago(t) === tr('сейчас') ? tr('только что') : tr('{0} назад', ago(t)))
const pretty = (server: string) => server.replace(/^claude_ai_/, '').replace(/[_-]+/g, ' ')

function ConnectorPicker({ state, value, onChange }: { state: State; value: Connectors; onChange: (c: Connectors) => void }) {
  const [open, setOpen] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const servers = state.connectors.servers
  // показываем и те, что выбраны раньше, но сейчас не найдены
  const names = [...new Set([...Object.keys(servers), ...Object.keys(value)])].sort((a, b) => Number(!!value[b]) - Number(!!value[a]) || pretty(a).localeCompare(pretty(b)))
  const refresh = async () => {
    setBusy(true)
    await act('POST', '/connectors/refresh')
    setBusy(false)
  }
  useEffect(() => {
    if (!state.connectors.at) refresh()
  }, [])
  const set = (server: string, v: 'all' | string[] | undefined) => {
    const next = { ...value }
    if (v === undefined || (Array.isArray(v) && !v.length)) delete next[server]
    else next[server] = v
    onChange(next)
  }

  return (
    <div className="connectors">
      <div className="connectors-head">
        <h3>{tr('Коннекторы')}</h3>
        <button className="ghost" disabled={busy} onClick={refresh}>
          <RefreshCw size={13} className={busy ? 'spin' : ''} />
          {busy ? tr('Спрашиваю Claude Code…') : state.connectors.at ? tr('Обновлено {0}', since(state.connectors.at)) : tr('Обновить')}
        </button>
      </div>
      {names.map((server) => {
        const tools = servers[server] ?? []
        const v = value[server]
        const count = v === 'all' ? tools.length : (v?.length ?? 0)
        return (
          <div key={server} className={'connector' + (v ? ' on' : '')}>
            <div className="connector-row">
              <label className="check">
                <input type="checkbox" checked={!!v} onChange={(e) => set(server, e.target.checked ? 'all' : undefined)} />
                <span>{pretty(server)}</span>
              </label>
              {!servers[server] && <small>{tr('не найден в Claude Code')}</small>}
              {tools.length > 0 && (
                <button className="ghost tools-toggle" onClick={() => setOpen(open === server ? null : server)}>
                  {v ? (v === 'all' ? tr('все инструменты') : tr('{0} из {1}', count, tools.length)) : tr('{0} инструментов', tools.length)}
                  <ChevronRight size={13} className={'chev' + (open === server ? ' open' : '')} />
                </button>
              )}
            </div>
            {open === server && (
              <div className="tools">
                {tools.map((t) => {
                  const checked = v === 'all' || !!v?.includes(t)
                  return (
                    <label key={t} className="check">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => {
                          const cur = v === 'all' ? tools : (v ?? [])
                          const next = e.target.checked ? [...cur, t] : cur.filter((x) => x !== t)
                          set(server, next.length === tools.length ? 'all' : next)
                        }}
                      />
                      <code>{t}</code>
                    </label>
                  )
                })}
              </div>
            )}
          </div>
        )
      })}
      {!names.length && !busy && <p className="hint">{tr('Коннекторов не найдено. Подключите их в Claude Code и нажмите «Обновить».')}</p>}
    </div>
  )
}

export function Agents({ state }: { state: State }) {
  const [sel, setSel] = useState<string>(`a:${state.agents[0]?.id ?? ''}`)
  const collectors = state.settings.collectors
  const agent = sel.startsWith('a:') ? state.agents.find((a) => a.id === sel.slice(2)) : undefined
  const srcName = MEETING_SOURCES[state.settings.meetingSource] ?? 'Granola'
  const cid = sel.startsWith('c:') ? sel.slice(2) : ''
  const collector: Collector | undefined = collectors[cid]

  const saveAgents = (agents: Agent[]) => act('POST', '/agents', { agents })
  const patchAgent = (b: Partial<Agent>) => agent && saveAgents(state.agents.map((a) => (a.id === agent.id ? { ...a, ...b } : a)))
  const saveCollectors = (c: typeof collectors) => act('PATCH', '/settings', { collectors: c })
  const patchCollector = (b: Partial<Collector>) => collector && saveCollectors({ ...collectors, [cid]: { ...collector, ...b } })

  const addAgent = async () => {
    const id = 'ag' + Date.now().toString(36)
    await saveAgents([...state.agents, { id, name: tr('Новый агент'), about: '', prompt: '', model: 'sonnet', autonomy: 'full', types: [], connectors: Object.fromEntries(Object.keys(state.connectors.servers).map((k) => [k, 'all' as const])) }])
    setSel('a:' + id)
  }
  const addCollector = async () => {
    const id = 'src' + Date.now().toString(36)
    await saveCollectors({ ...collectors, [id]: { name: tr('Новый источник'), enabled: false, everyMin: 60, prompt: '', connectors: {} } })
    setSel('c:' + id)
  }
  const st = state.collectorState[cid]

  return (
    <div className="agents">
      <aside className="side">
        <h3 className="label">{tr('Исполнители')}<button className="icon add-btn" title={tr('Новый агент')} onClick={addAgent}><Plus size={14} /></button></h3>
        <div className="wq">
          {state.agents.map((a) => (
            <button key={a.id} className={'wq-item plain' + (sel === 'a:' + a.id ? ' on' : '')} onClick={() => setSel('a:' + a.id)}>
              <span className="wq-main">
                <span className="wq-title">{a.name}</span>
                <small>{[MODELS[a.model] ?? a.model, a.about].filter(Boolean).join(' · ')}</small>
              </span>
            </button>
          ))}
        </div>
        <h3 className="label">{tr('Сбор задач')}<button className="icon add-btn" title={tr('Новый источник')} onClick={addCollector}><Plus size={14} /></button></h3>
        <div className="wq">
          {Object.entries(collectors).map(([id, c]) => (
            <button key={id} className={'wq-item plain' + (sel === 'c:' + id ? ' on' : '')} onClick={() => setSel('c:' + id)}>
              <span className="wq-main">
                <span className="wq-title"><SourceIcon id={id} /> {c.name}</span>
                <small>{c.enabled ? (c.everyMin ? (c.everyMin % 1440 === 0 ? (c.everyMin === 1440 ? tr('раз в день') : tr('раз в {0} дн.', c.everyMin / 1440)) : c.everyMin % 60 === 0 ? (c.everyMin === 60 ? tr('раз в час') : tr('каждые {0} ч', c.everyMin / 60)) : tr('каждые {0} мин', c.everyMin)) : tr('только вручную')) : tr('выключен')}</small>
              </span>
            </button>
          ))}
          <button className={'wq-item plain' + (sel === 'meetings' ? ' on' : '')} onClick={() => setSel('meetings')}>
            <span className="wq-main">
              <span className="wq-title"><Video size={14} />{' '}{tr('Встречи')}</span>
              <small>{state.settings.meetingTasks ? tr('из выжимки встреч') : tr('выключен')}</small>
            </span>
          </button>
        </div>
        <h3 className="label">{tr('Схема')}</h3>
        <div className="wq">
          <button className={'wq-item plain' + (sel === 'board' ? ' on' : '')} onClick={() => setSel('board')}>
            <span className="wq-main">
              <span className="wq-title">{tr('Схема работы')}</span>
              <small>{state.pipelines?.[0] ? (state.pipelines[0].enabled ? tr('включена') : tr('выключена')) + tr(' · шагов {0}', state.pipelines[0].nodes.length) : tr('кто что делает и кому передаёт')}</small>
            </span>
          </button>
        </div>
      </aside>

      {sel === 'board' ? <PipelineEditor state={state} /> : (
      <main className="agent-form" key={sel}>
        {agent && (
          <>
            <header>
              <input className="title" defaultValue={agent.name} aria-label={tr('Имя агента')} onBlur={(e) => e.target.value !== agent.name && patchAgent({ name: e.target.value })} />
              <button className="icon" title={tr('Удалить агента')} disabled={state.agents.length < 2} onClick={() => (saveAgents(state.agents.filter((a) => a.id !== agent.id)), setSel('a:' + state.agents.find((a) => a.id !== agent.id)!.id))}><Trash2 size={15} /></button>
            </header>
            <input className="about" defaultValue={agent.about} placeholder={tr('Чем занимается, одной строкой')} aria-label={tr('Описание')} onBlur={(e) => e.target.value !== agent.about && patchAgent({ about: e.target.value })} />

            <div className="props">
              <label>{tr('Модель')}
                <select value={agent.model} onChange={(e) => patchAgent({ model: e.target.value })}>
                  {Object.entries(MODELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </label>
              <label>{tr('Пишет тесты')}<input type="checkbox" className="box" checked={!!agent.tests} onChange={(e) => patchAgent({ tests: e.target.checked })} /></label>
              <label title={tr('Агент видит и нажимает в вашем Chrome через расширение Claude in Chrome')}>{tr('Управляет браузером')}<input type="checkbox" className="box" checked={!!agent.browser} onChange={(e) => patchAgent({ browser: e.target.checked })} /></label>
            </div>

            <h3>{tr('Промт')}</h3>
            <textarea className="prompt" defaultValue={agent.prompt} placeholder={tr('Кто этот агент, как он работает и что должен вернуть.')} onBlur={(e) => e.target.value !== agent.prompt && patchAgent({ prompt: e.target.value })} />

            <ConnectorPicker state={state} value={agent.connectors} onChange={(connectors) => patchAgent({ connectors })} />
          </>
        )}

        {sel === 'meetings' && (
          <>
            <header><h2 className="title">{tr('Встречи')}</h2></header>
            <div className="props">
              <label>{tr('Расшифровки из')}
                <select value={state.settings.meetingSource} onChange={(e) => act('PATCH', '/settings', { meetingSource: e.target.value })}>
                  {Object.entries(MEETING_SOURCES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </label>
              <label>{tr('Заводить задачи')}
                <span><input type="checkbox" checked={state.settings.meetingTasks} onChange={(e) => act('PATCH', '/settings', { meetingTasks: e.target.checked })} /></span>
              </label>
              <label>{tr('Выжимку делает')}
                <select value={state.settings.summaryModel} onChange={(e) => act('PATCH', '/settings', { summaryModel: e.target.value })}>
                  {Object.entries(MODELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </label>
              <div className="prop">{tr('Последняя проверка')}
                <span>{state.meetingSync.busy ? tr('идёт сейчас') : state.meetingSync.error ? state.meetingSync.error : state.meetingSync.at ? since(state.meetingSync.at) : tr('ещё не было')}</span>
              </div>
              <div className="prop">{tr('Перенесено встреч')}
                <span>{state.meetings.length}</span>
              </div>
            </div>
            <div className="actions">
              <button disabled={state.meetingSync.busy} onClick={async () => { const r = await act('POST', '/meetings/sync'); if (r) toast(r.added ? tr('Новых встреч: {0}', r.added) : tr('Новых встреч в {0} нет', srcName), 'ok') }}>{tr('Забрать сейчас')}</button>
            </div>
          </>
        )}

        {collector && (
          <>
            <header>
              <input className="title" defaultValue={collector.name} aria-label={tr('Название источника')} onBlur={(e) => e.target.value !== collector.name && patchCollector({ name: e.target.value })} />
              <button className="icon" title={tr('Удалить источник')} onClick={() => { const { [cid]: _, ...rest } = collectors; saveCollectors(rest); setSel('a:' + state.agents[0].id) }}><Trash2 size={15} /></button>
            </header>
            <div className="props">
              <label>{tr('Включён')}
                <span><input type="checkbox" checked={collector.enabled} onChange={(e) => patchCollector({ enabled: e.target.checked })} /></span>
              </label>
              <label>{tr('Собирать каждые, мин')}
                <input type="number" min={0} defaultValue={collector.everyMin} onBlur={(e) => patchCollector({ everyMin: Math.max(0, Number(e.target.value) || 0) })} />
              </label>
              <label>{tr('Писать контекст в базу знаний')}
                <span><input type="checkbox" checked={collector.saveContext !== false} onChange={(e) => patchCollector({ saveContext: e.target.checked })} /></span>
              </label>
              <label>{tr('Модель')}
                <select value={collector.model ?? 'sonnet'} onChange={(e) => patchCollector({ model: e.target.value })}>
                  {Object.entries(MODELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </label>
              <div className="prop">{tr('Последний сбор')}
                <span>{state.collecting.includes(cid) ? tr('идёт сейчас') : st?.lastRun ? tr('{0}: прочитано {1}, из них новых {2}; задач {3}{4}{5}', since(st.lastRun), st.lastFound ?? 0, st.lastFresh ?? 0, st.lastAdded ?? 0, st.lastUpdated ? tr(', дополнено {0}', st.lastUpdated) : '', st.lastRecords ? tr(', записей в базу {0}', st.lastRecords) : '') : tr('ещё не запускался')}</span>
              </div>
            </div>
            {st?.lastError && <div className="log-error">{st.lastError}</div>}
            <div className="actions">
              <button disabled={state.collecting.includes(cid)} onClick={() => collectNow(cid, collector.name)}>{tr('Собрать сейчас')}</button>
            </div>

            <h3>{tr('Что искать')}</h3>
            <textarea className="prompt" defaultValue={collector.prompt} placeholder={tr('Что искать в источнике и что считать задачей для меня.')} onBlur={(e) => e.target.value !== collector.prompt && patchCollector({ prompt: e.target.value })} />

            {cid !== 'jira' && (
              <>
                <h3 className="with-action">{tr('Что считать моей задачей')}
                  {collector.rules?.trim() && <button className="ghost" onClick={() => patchCollector({ rules: undefined })}>{tr('Вернуть стандартные')}</button>}
                </h3>
                <textarea key={collector.rules ? 'own' : 'default'} className="prompt rules" defaultValue={collector.rules?.trim() || state.defaultRules} onBlur={(e) => { const v = e.target.value.trim(); if (v !== (collector.rules?.trim() || state.defaultRules.trim())) patchCollector({ rules: v && v !== state.defaultRules.trim() ? v : undefined }) }} />
              </>
            )}

            <ConnectorPicker state={state} value={collector.connectors} onChange={(connectors) => patchCollector({ connectors })} />
          </>
        )}
      </main>
      )}
    </div>
  )
}
