import { tr } from './i18n.ts'
import { ArrowUp, Square, SquarePen, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { act, ago, MODELS, type State } from './api.ts'
import { Log } from './Detail.tsx'
import { useAttach } from './Attach.tsx'

const STARTERS = [tr('Что сейчас ждёт моего решения?'), tr('Разбери инбокс: что срочное, а что можно выкинуть?'), tr('Что сделали агенты за сегодня?'), tr('Собери задачи из Jira')]

export function Chat({ state }: { state: State }) {
  const chats = [...state.chats].sort((a, b) => b.updatedAt - a.updatedAt)
  const [selected, setSelected] = useState<string | null>(localStorage.getItem('chat'))
  const [text, setText] = useState('')
  const input = useRef<HTMLTextAreaElement>(null)
  const attach = useAttach()
  const chat = chats.find((c) => c.id === selected)
  const busy = !!chat && state.chiefBusy.includes(chat.id)

  useEffect(() => (selected ? localStorage.setItem('chat', selected) : localStorage.removeItem('chat')), [selected])
  useEffect(() => input.current?.focus(), [selected])

  const send = async (t = text) => {
    if (attach.busy) return
    const msg = attach.withFiles(t)
    if (!msg) return
    setText('')
    attach.clear()
    const r = await act('POST', '/chief/send', { text: msg, chatId: chat?.id })
    if (r) setSelected(r.chatId)
    else setText(msg)
  }
  const remove = async (id: string) => {
    await act('DELETE', `/chief/chats/${id}`)
    if (id === selected) setSelected(null)
  }

  return (
    <div className="chats">
      <aside className="side">
        <button className={'new-chat' + (chat ? '' : ' on')} onClick={() => setSelected(null)}><SquarePen size={15} />{tr('Новый разговор')}</button>
        <div className="wq">
          {chats.map((c) => (
            <div key={c.id} className={'wq-item plain chat-item' + (c.id === chat?.id ? ' on' : '')} role="button" tabIndex={0} onClick={() => setSelected(c.id)} onKeyDown={(e) => e.key === 'Enter' && setSelected(c.id)}>
              <span className="wq-main">
                <span className="wq-title">{c.title}</span>
                <small>{state.chiefBusy.includes(c.id) ? tr('отвечает…') : ago(c.updatedAt)}</small>
              </span>
              <button className="icon" title={tr('Удалить разговор')} onClick={(e) => (e.stopPropagation(), remove(c.id))}><Trash2 size={14} /></button>
            </div>
          ))}
        </div>
      </aside>

      <main className="desk chief" key={chat?.id ?? 'new'}>
        <div className="chat">
          {chat ? (
            <Log task={{ id: 'chat-' + chat.id, status: busy ? 'running' : 'done' }} open chat queue={chat.queue}
              onQueue={(index, text) => act('PATCH', `/chief/chats/${chat.id}/queue`, { index, text })}
              onEdit={(index, text) => act('POST', `/chief/chats/${chat.id}/edit`, { index, text })} />
          ) : (
            <div className="starters">
              <h1>{tr('Главный агент')}</h1>
              {STARTERS.map((s) => <button key={s} onClick={() => send(s)}>{s}</button>)}
            </div>
          )}
        </div>

        <footer className="composer">
          <div className={'composer-box' + (attach.over ? ' drop' : '')} {...attach.handlers}>
            {attach.chips}
            <textarea
              ref={input}
              value={text}
              placeholder={busy ? tr('Агент отвечает. Сообщение встанет в очередь') : tr('Спросите или попросите что-нибудь сделать')}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && (e.preventDefault(), send())}
            />
            <div className="composer-bar">
              <select value={state.settings.chiefModel} onChange={(e) => act('PATCH', '/settings', { chiefModel: e.target.value })} title={tr('Модель главного агента')}>
                {Object.entries(MODELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
              {attach.button}
              <span className="grow" />
              {busy && !text.trim() && !attach.has ? (
                <button className="send" title={tr('Остановить')} onClick={() => act('POST', '/chief/stop', { chatId: chat!.id })}><Square size={12} fill="currentColor" /></button>
              ) : (
                <button className="send" title={tr('Отправить (Enter)')} disabled={(!text.trim() && !attach.has) || attach.busy} onClick={() => send()}><ArrowUp size={16} strokeWidth={2.5} /></button>
              )}
            </div>
          </div>
        </footer>
      </main>
    </div>
  )
}
