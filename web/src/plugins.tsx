// Код плагинов в интерфейсе. У включённого плагина загружается ui.js — обычный ES-модуль с функцией activate(app).
// Через app плагин добавляет вкладки, панели в карточку задачи и стили, зовёт API приложения и свои методы.
import * as React from 'react'
import { act, api, toast, type State, type Task } from './api.ts'
import { lang } from './i18n.ts'

type Render<P> = (props: P) => React.ReactNode
export type PluginTab = { plugin: string; id: string; title: string; render: Render<{ state: State }> }
export type PluginPanel = { plugin: string; id: string; title: string; render: Render<{ state: State; task: Task }> }

export const ext: { tabs: PluginTab[]; panels: PluginPanel[] } = { tabs: [], panels: [] }
const loaded = new Map<string, number>()
let current: State | null = null
let changed = () => {}
/** Приложение перерисовывается, когда плагин что-то добавил. */
export const onPluginsChange = (fn: () => void) => void (changed = fn)

/** То, что получает плагин в activate(app). Версия 1: поля добавляются, но не меняются. */
const appFor = (plugin: string) => ({
  api: 1,
  /** React приложения: свой экземпляр плагину подключать не нужно */
  React,
  h: React.createElement,
  lang,
  /** текущее состояние приложения: задачи, агенты, настройки */
  state: () => current,
  /** запрос к API приложения: request('GET', '/state'); к своим методам плагина — путь /x/<плагин>/… */
  request: api,
  /** то же, но ошибку показывает всплывающим сообщением и возвращает undefined */
  act,
  toast,
  /** вкладка в верхней панели */
  addTab: (t: { id: string; title: string; render: PluginTab['render'] }) => void (ext.tabs.push({ ...t, plugin }), changed()),
  /** блок в карточке задачи */
  addTaskPanel: (p: { id: string; title: string; render: PluginPanel['render'] }) => void (ext.panels.push({ ...p, plugin }), changed()),
  /** свои стили: можно перекрасить и перестроить что угодно */
  addStyle: (css: string) => {
    const el = document.createElement('style')
    el.dataset.plugin = plugin
    el.textContent = css
    document.head.append(el)
  },
})
export type PluginApp = ReturnType<typeof appFor>

/** Сверяет загруженные плагины со списком с сервера. Плагин выключили или обновили — окно перезагружается: так проще и надёжнее, чем выгружать код. */
export function syncPlugins(state: State) {
  current = state
  const list = state.pluginUi ?? []
  if ([...loaded].some(([id, v]) => list.find((p) => p.id === id)?.v !== v)) return location.reload()
  for (const p of list) {
    if (loaded.has(p.id)) continue
    loaded.set(p.id, p.v)
    import(/* @vite-ignore */ `/plugins/${p.id}/ui.js?v=${p.v}`)
      .then((m) => (m.activate ?? m.default)?.(appFor(p.id)))
      .catch((e) => toast(`${p.id}: ${e.message}`))
  }
}

/** Ошибка в коде плагина не должна ронять всё приложение. */
export class PluginBoundary extends React.Component<{ name: string; children: React.ReactNode }, { error?: string }> {
  state: { error?: string } = {}
  static getDerivedStateFromError(e: Error) {
    return { error: e.message }
  }
  render() {
    return this.state.error ? <p className="test-bad">{this.props.name}: {this.state.error}</p> : this.props.children
  }
}

export function PluginPanels({ state, task }: { state: State; task: Task }) {
  return (
    <>
      {ext.panels.map((p) => (
        <section key={p.plugin + p.id} className="task-context">
          <h3 className="label">{p.title}</h3>
          <PluginBoundary name={p.plugin}>{p.render({ state, task })}</PluginBoundary>
        </section>
      ))}
    </>
  )
}
