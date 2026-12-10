import { LOCALE, tr } from './i18n.ts'
import { RefreshCw, Search, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { act, ago, api, MEETING_SOURCES, toast, type State } from './api.ts'
import { Md } from './Md.tsx'

type Note = { path: string; title: string; at: number }
type Rec = { id: number; type: string; text: string; topic: string; people: string; sourceTitle: string; sourceUrl: string; at: number }
const LABEL: Record<string, string> = { decision: tr('Решение'), commitment: tr('Договорённость'), fact: tr('Факт'), question: tr('Открытый вопрос'), preference: tr('Предпочтение') }
const b64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const day = (t: number) => new Date(t).toLocaleDateString(LOCALE, { day: 'numeric', month: 'long' })

/** База знаний: короткие записи с поиском и конспекты встреч. Ею пользуются агенты; человеку она нужна, чтобы проверить и убрать лишнее. */
export function Knowledge({ state }: { state: State }) {
  const [kb, setKb] = useState<{ notes: Note[]; records: Rec[]; total: number } | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [text, setText] = useState('')
  const [q, setQ] = useState('')
  const [found, setFound] = useState<Rec[] | null>(null)
  const [epoch, setEpoch] = useState(0)
  const sync = state.meetingSync
  const srcName = MEETING_SOURCES[state.settings.meetingSource] ?? 'Granola'

  useEffect(() => {
    api('GET', '/kb').then(setKb).catch((e) => toast(e.message))
  }, [state.meetings.length, sync.busy, epoch])
  useEffect(() => {
    if (!note) return
    api('GET', `/kb/file/${b64(note)}`).then((r) => setText(r.text)).catch((e) => toast(e.message))
  }, [note])
  useEffect(() => {
    if (q.trim().length < 3) return setFound(null)
    const t = setTimeout(() => api('GET', `/kb/search/${b64(q.trim())}`).then(setFound).catch((e) => toast(e.message)), 180)
    return () => clearTimeout(t)
  }, [q, epoch])

  const fetchNow = async () => {
    const r = await act('POST', '/meetings/sync')
    if (r) toast(r.added ? tr('Новых встреч: {0}', r.added) : tr('Новых встреч в {0} нет', srcName), 'ok')
  }
  const remove = async (id: number) => (await act('DELETE', `/kb/records/${id}`)) && setEpoch((x) => x + 1)
  const list = found ?? kb?.records ?? []
  const days = state.settings.retentionDays

  return (
    <div className="chats">
      <aside className="side">
        <div className="wq">
          <button className={'wq-item plain' + (note ? '' : ' on')} onClick={() => setNote(null)}>
            <span className="wq-main"><span className="wq-title">{tr('Записи')}</span><small>{kb ? `${kb.total} · ${days ? tr('хранятся {0} дн.', days) : tr('хранятся бессрочно')}` : ''}</small></span>
          </button>
        </div>
        <h3 className="label">{tr('Конспекты встреч')}</h3>
        <div className="wq">
          {kb?.notes.map((n) => (
            <button key={n.path} className={'wq-item plain' + (n.path === note ? ' on' : '')} onClick={() => setNote(n.path)}>
              <span className="wq-main"><span className="wq-title">{n.title.replace(/^\d{4}-\d\d-\d\d /, '')}</span><small>{day(Date.parse(n.title.slice(0, 10)) || n.at)}</small></span>
            </button>
          ))}
        </div>
        {kb && !kb.notes.length && <p className="hint">{tr('Появятся после встреч, которые записала')}{' '}{srcName}.</p>}
        <div className="kb-sync">
          <button disabled={sync.busy} onClick={fetchNow}><RefreshCw size={14} className={sync.busy ? 'spin' : ''} />{sync.busy ? tr('Читаю {0}…', srcName) : tr('Забрать встречи')}</button>
          {sync.error ? <p className="hint bad">{sync.error}</p> : sync.at ? <p className="hint">{tr('Проверено')}{' '}{ago(sync.at) === 'сейчас' ? tr('только что') : tr('{0} назад', ago(sync.at))}</p> : null}
        </div>
      </aside>
      <main className="kb-note">
        {note ? (
          <article><Md text={text} /></article>
        ) : (
          <article>
            <label className="kb-search"><Search size={15} /><input autoFocus value={q} placeholder={tr('Поиск по записям: тема, система, человек')} onChange={(e) => setQ(e.target.value)} /></label>
            {kb && !list.length && <p className="hint">{found ? tr('Ничего не нашлось.') : tr('Записей пока нет.')}</p>}
            <ul className="records">
              {list.map((r) => (
                <li key={r.id}>
                  <p>{r.text}</p>
                  <small>
                    {[LABEL[r.type] ?? r.type, r.topic, r.people, day(r.at)].filter(Boolean).join(' · ')} · {r.sourceUrl ? <a href={r.sourceUrl} target="_blank" rel="noreferrer">{r.sourceTitle}</a> : r.sourceTitle}
                  </small>
                  <button className="icon" title={tr('Удалить запись')} onClick={() => remove(r.id)}><Trash2 size={14} /></button>
                </li>
              ))}
            </ul>
          </article>
        )}
      </main>
    </div>
  )
}
