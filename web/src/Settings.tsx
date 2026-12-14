import { lang, LANGS, LOCALE, setLang, tr, type Lang } from './i18n.ts'
import { X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { act, api, AUTONOMY, bus, clock, MODELS, toast, type State } from './api.ts'
import { collectNow } from './App.tsx'
import { Login } from './Login.tsx'

type P = State['settings']['providers'][number]

function Provider({ p, onChange, onDelete }: { p: P; onChange: (b: Partial<P>) => void; onDelete: () => void }) {
  const [test, setTest] = useState<{ ok: boolean; text: string } | 'busy' | null>(null)
  const field = (key: 'name' | 'baseUrl' | 'model', label: string, placeholder: string) => (
    <label>{label}
      <input defaultValue={p[key]} placeholder={placeholder} spellCheck={false} onBlur={(e) => e.target.value !== p[key] && onChange({ [key]: e.target.value })} />
    </label>
  )
  return (
    <div className="provider">
      <div className="props">
        {field('name', tr('Название'), tr('Локальная модель'))}
        {field('baseUrl', tr('Адрес сервера'), 'https://litellm.example.com')}
        {field('model', tr('Имя модели на сервере'), 'qwen3-coder')}
        <label>{tr('Ключ')}
          <input type="password" autoComplete="off" placeholder={p.hasKey ? tr('сохранён, введите новый для замены') : 'sk-…'} onBlur={(e) => e.target.value && (onChange({ apiKey: e.target.value }), (e.target.value = ''))} />
        </label>
      </div>
      <div className="actions">
        <button disabled={test === 'busy' || !p.baseUrl || !p.model} onClick={async () => (setTest('busy'), setTest((await act('POST', `/providers/${p.id}/test`)) ?? null))}>{test === 'busy' ? tr('Проверяю…') : tr('Проверить')}</button>
        <button className="ghost" onClick={onDelete}>{tr('Удалить')}</button>
        {test && test !== 'busy' && <span className={test.ok ? 'test-ok' : 'test-bad'}>{test.ok ? tr('Отвечает: {0}', test.text) : test.text}</span>}
      </div>
    </div>
  )
}

type Ver = { id: number; at: number; note: string; current?: boolean }

/** Версии самого приложения: их делает главный агент в чате, здесь можно вернуться к любой. */
function Versions() {
  const [list, setList] = useState<Ver[] | null>(null)
  const [busy, setBusy] = useState(0)
  useEffect(() => { api('GET', '/app/versions').then(setList).catch(() => setList([])) }, [])
  const back = async (v: Ver) => {
    setBusy(v.id)
    const r = await api('POST', '/app/rollback', { id: v.id }).catch((e: Error) => ({ applied: false, error: e.message }))
    setBusy(0)
    toast(r.applied ? tr('Возвращаю версию {0}, приложение перезапустится', v.id) : tr('Откат не удался, всё осталось как было: {0}', String(r.error ?? '').slice(0, 200)))
  }
  return (
    <>
      <ul className="versions">
        {(list ?? []).slice(0, 12).map((v) => (
          <li key={v.id}>
            <b>{v.id}</b>
            <div><span>{v.note}</span><small>{new Date(v.at).toLocaleString(LOCALE, { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}</small></div>
            {v.current ? <small className="now">{tr('работает сейчас')}</small> : <button disabled={!!busy} onClick={() => back(v)}>{busy === v.id ? tr('Возвращаю…') : tr('Вернуть')}</button>}
          </li>
        ))}
      </ul>
    </>
  )
}

type Plugin = { server: boolean; ui: boolean; config: { key: string; label: string; secret: boolean; value: string; set: boolean }[]; id: string; name: string; version?: string; description?: string; author?: string; homepage?: string; enabled: boolean; git: boolean; agents: string[]; sources: string[]; error?: string }

/** Плагины: готовые агенты и источники задач из папки или git-репозитория. */
function Plugins() {
  const [list, setList] = useState<Plugin[] | null>(null)
  const [from, setFrom] = useState('')
  const [busy, setBusy] = useState('')
  useEffect(() => { api('GET', '/plugins').then(setList).catch(() => setList([])) }, [])
  const call = async (key: string, method: string, path: string, body?: object) => {
    setBusy(key)
    const r = await act(method, path, body)
    setBusy('')
    if (Array.isArray(r)) setList(r)
    return r
  }
  const install = async () => from.trim() && (await call('install', 'POST', '/plugins', { from })) && setFrom('')
  return (
    <>
      <div className="inline">
        <input value={from} placeholder={tr('Адрес git-репозитория (https://…) или папка')} spellCheck={false} onChange={(e) => setFrom(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && install()} />
        <button disabled={busy === 'install' || !from.trim()} onClick={install}>{busy === 'install' ? tr('Ставлю…') : tr('Установить')}</button>
      </div>
      {list && !list.length && <p className="hint">{tr('Плагинов пока нет.')}</p>}
      {(list ?? []).map((p) => (
        <div key={p.id} className="plugin">
          <div className="plugin-head">
            <b>{p.name}</b>
            {p.version && <small>{p.version}</small>}
            {p.author && <small>{p.author}</small>}
            {(p.server || p.ui) && <small className="plugin-code" title={tr('Плагин выполняет свой код с правами приложения. Включайте только те, которым доверяете')}>{tr('свой код')}</small>}
            <span className="grow" />
            {!p.error && <input type="checkbox" className="box" title={tr('Включён')} checked={p.enabled} disabled={!!busy} onChange={(e) => call(p.id, 'POST', `/plugins/${p.id}`, { enabled: e.target.checked })} />}
          </div>
          {p.error ? <p className="test-bad">{p.error}</p> : p.description && <p>{p.description}</p>}
          {!p.error && (p.agents.length > 0 || p.sources.length > 0) && (
            <p className="hint">
              {p.agents.length > 0 && <>{tr('Агенты')}: {p.agents.join(', ')}</>}
              {p.agents.length > 0 && p.sources.length > 0 && ' · '}
              {p.sources.length > 0 && <>{tr('Сбор задач')}: {p.sources.join(', ')}</>}
            </p>
          )}
          {p.config.length > 0 && (
            <div className="props">
              {p.config.map((f) => (
                <label key={f.key}>{f.label}
                  <input type={f.secret ? 'password' : 'text'} autoComplete="off" spellCheck={false} defaultValue={f.value} placeholder={f.secret && f.set ? tr('сохранён, введите новый для замены') : ''} onBlur={(e) => (f.secret ? e.target.value : e.target.value !== f.value) && call(p.id, 'POST', `/plugins/${p.id}`, { config: { [f.key]: e.target.value } })} />
                </label>
              ))}
            </div>
          )}
          <div className="actions">
            {p.git && <button disabled={!!busy} onClick={() => call(p.id, 'POST', `/plugins/${p.id}`, { update: true })}>{busy === p.id ? tr('Обновляю…') : tr('Обновить')}</button>}
            {p.homepage && <a href={p.homepage} target="_blank" rel="noreferrer">{tr('Страница плагина')}</a>}
            <span className="grow" />
            <button className="ghost" disabled={!!busy} onClick={() => call(p.id, 'DELETE', `/plugins/${p.id}`)}>{tr('Удалить')}</button>
          </div>
        </div>
      ))}
    </>
  )
}

const SECTIONS = [
  ['general', tr('Общие')],
  ['projects', tr('Проекты')],
  ['models', tr('Модели')],
  ['calendar', tr('Календарь')],
  ['plugins', tr('Плагины')],
  ['versions', tr('Версии')],
] as const

export function Settings({ state, onClose }: { state: State; onClose: () => void }) {
  const s = state.settings
  const [path, setPath] = useState('')
  const [tab, setTab] = useState<(typeof SECTIONS)[number][0]>('general')
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  const save = (body: Partial<State['settings']>) => act('PATCH', '/settings', body)
  const addProject = async () => {
    if (path.trim() && (await act('POST', '/projects', { path }))) setPath('')
  }
  const models = (value: string, onChange: (v: string) => void) => (
    <select value={value} onChange={(e) => onChange(e.target.value)}>
      {Object.entries(MODELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
    </select>
  )

  return (
    <div className="agents">
      <aside className="side">
        <h3 className="label">{tr('Настройки')}</h3>
        <div className="wq">
          {SECTIONS.map(([id, label]) => (
            <button key={id} className={'wq-item plain' + (tab === id ? ' on' : '')} onClick={() => setTab(id)}>
              <span className="wq-main"><span className="wq-title">{label}</span></span>
            </button>
          ))}
        </div>
      </aside>
      <main className="agent-form set-body">
          <header>
            <h2>{SECTIONS.find(([id]) => id === tab)![1]}</h2>
            <span className="grow" />
            <button className="icon" title={tr('Закрыть (Esc)')} onClick={onClose}><X size={16} /></button>
          </header>

          {tab === 'general' && (
            <div className="props">
              <label>{tr('Язык')}
                <select value={lang} onChange={async (e) => { const next = e.target.value as Lang; if (await save({ lang: next })) setLang(next) }}>
                  {Object.entries(LANGS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </label>
              <label>{tr('Задач в работе одновременно')}
                <input type="number" min={1} max={12} value={s.wipLimit} onChange={(e) => save({ wipLimit: Math.max(1, Number(e.target.value) || 1) })} />
              </label>
              <label title={tr('{key} — номер тикета, {slug} — название, {id} — номер задачи, {date} — день-месяц-год')}>{tr('Имя ветки агента')}
                <input defaultValue={s.branchTemplate ?? ''} placeholder="feature/{key}" onBlur={(e) => save({ branchTemplate: e.target.value.trim() })} />
              </label>
              <label>{tr('Хранить записи базы знаний')}
                <select value={s.retentionDays} onChange={(e) => save({ retentionDays: Number(e.target.value) })}>
                  <option value={30}>{tr('1 месяц')}</option>
                  <option value={60}>{tr('2 месяца')}</option>
                  <option value={180}>{tr('полгода')}</option>
                  <option value={0}>{tr('бессрочно')}</option>
                </select>
              </label>
            </div>
          )}
          {tab === 'general' && (
            <>
              <h3>{tr('Памятка агентам')}</h3>
              <textarea className="prompt" defaultValue={s.agentNote ?? ''} placeholder={tr('Что каждый агент должен знать о ваших инструментах и правилах: где логи, как выкатывать, чего не трогать.')} onBlur={(e) => e.target.value.trim() !== (s.agentNote ?? '') && save({ agentNote: e.target.value })} />
            </>
          )}

          {tab === 'projects' && (
            <>
              <div className="props">
                <label>{tr('Папка с репозиториями')}
                  <input defaultValue={s.reposDir ?? ''} placeholder="~/code" onBlur={(e) => e.target.value.trim() !== (s.reposDir ?? '') && save({ reposDir: e.target.value.trim() })} />
                </label>
              </div>
              <div className="inline">
                <input value={path} placeholder="~/code/my-repo" onChange={(e) => setPath(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && addProject()} />
                <button onClick={addProject}>{tr('Добавить')}</button>
              </div>
              {state.projects.map((p) => (
                <div key={p.id} className="project">
                  <div className="project-name"><b>{p.name}</b><code>{p.path}</code></div>
                  <input className="project-check" defaultValue={p.check ?? ''} placeholder={tr('Проверка: авто')} title={tr('Команда сборки и тестов после работы агента. Пусто — подобрать по репозиторию, «-» — не проверять')} onBlur={(e) => e.target.value.trim() !== (p.check ?? '') && act('PATCH', `/projects/${p.id}`, { check: e.target.value })} />
                  <button className="ghost" onClick={() => act('DELETE', `/projects/${p.id}`)}>{tr('Убрать')}</button>
                </div>
              ))}
            </>
          )}

          {tab === 'models' && (
            <>
              <div className="props">
                <label>{tr('План по задаче пишет')}{models(s.planModel ?? 'sonnet', (v) => save({ planModel: v }))}</label>
                <label>{tr('Выжимку делает')}{models(s.summaryModel, (v) => save({ summaryModel: v }))}</label>
              </div>
              <h3>{tr('Claude Code')}</h3>
              <Login />
              <h3>{tr('Свои модели')}</h3>
              {s.providers.map((p) => (
                <Provider key={p.id} p={p} onChange={(b) => save({ providers: s.providers.map((x) => (x.id === p.id ? { ...x, ...b } : x)) })} onDelete={() => save({ providers: s.providers.filter((x) => x.id !== p.id) })} />
              ))}
              <div className="actions">
                <button onClick={() => save({ providers: [...s.providers, { id: 'm' + Date.now().toString(36), name: tr('Локальная модель'), baseUrl: '', model: '' }] })}>{tr('Добавить модель')}</button>
              </div>
            </>
          )}

          {tab === 'calendar' && (state.calendar.connected ? (
            <>
              <p className={state.calendar.error ? 'test-bad' : 'test-ok'}>{state.calendar.error ?? (state.calendar.at ? tr('Подключён. Встреч на три дня: {0}, обновлено в {1}', state.events.length, clock(state.calendar.at)) : tr('Читаю календарь…'))}</p>
              <div className="actions">
                <button onClick={() => act('POST', '/calendar/sync')}>{tr('Обновить')}</button>
                <button onClick={() => bus.dispatchEvent(new CustomEvent('calendar'))}>{tr('Поменять адрес')}</button>
                <span className="grow" />
                <button className="ghost" onClick={() => save({ calendarUrl: '' })}>{tr('Отключить')}</button>
              </div>
            </>
          ) : (
            <div className="actions">
              <span className="hint">{tr('Не подключён.')}</span>
              <span className="grow" />
              <button onClick={() => bus.dispatchEvent(new CustomEvent('calendar'))}>{tr('Подключить')}</button>
            </div>
          ))}

          {tab === 'plugins' && <Plugins />}
          {tab === 'versions' && <Versions />}
      </main>
    </div>
  )
}

/** Окно подключения календаря: одно поле для секретного адреса. */
export function CalendarConnect({ connected, onClose }: { connected: boolean; onClose: () => void }) {
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  const connect = async () => {
    if (!url.trim() || busy) return
    setBusy(true)
    const ok = await act('PATCH', '/settings', { calendarUrl: url })
    setBusy(false)
    if (ok) onClose()
  }
  return (
    <div className="overlay modal" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sheet small">
        <header>
          <h2>{connected ? tr('Поменять адрес календаря') : tr('Подключить календарь')}</h2>
          <button className="icon" title={tr('Закрыть')} onClick={onClose}><X size={16} /></button>
        </header>
        <p className="hint">{tr('Google Calendar → настройки календаря → «Секретный адрес в формате iCal».')}</p>
        <input autoFocus type="password" autoComplete="off" spellCheck={false} value={url} placeholder="https://calendar.google.com/calendar/ical/…/basic.ics" onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && connect()} />
        <div className="actions end">
          <button className="ghost" onClick={onClose}>{tr('Отмена')}</button>
          <button className="primary" disabled={!url.trim() || busy} onClick={connect}>{busy ? tr('Подключаю…') : tr('Подключить')}</button>
        </div>
      </div>
    </div>
  )
}
