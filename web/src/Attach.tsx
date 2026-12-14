import { tr } from './i18n.ts'
import { FileText, Paperclip, X } from 'lucide-react'
import { useRef, useState, type ClipboardEvent, type DragEvent, type ReactNode } from 'react'
import { toast } from './api.ts'

/** Строка вложения в тексте сообщения: агент читает файл по этому пути, разговор рисует её карточкой. */
export const ATTACH_LINE = /^(?:Вложение|Attachment): (\/.+)$/
const line = (p: string) => `${tr('Вложение')}: ${p}`
const IMAGE = /\.(png|jpe?g|gif|webp)$/i
const url = (p: string) => '/uploads/' + p.split('/uploads/').pop()!.split('/').map(encodeURIComponent).join('/')
const base = (p: string) => p.split('/').pop()!

type File1 = { key: number; name: string; path?: string; failed?: boolean }

async function upload(f: File) {
  const r = await fetch(`/api/uploads?name=${encodeURIComponent(f.name || 'image.png')}`, { method: 'PUT', body: f })
  const j = await r.json()
  if (!r.ok) throw new Error(j.error || r.statusText)
  return j.path as string
}

/** Вложения в поле ввода: скрепка, перетаскивание и вставка из буфера (скриншоты). */
export function useAttach() {
  const [files, setFiles] = useState<File1[]>([])
  const input = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  const add = (list: FileList | File[] | null) => {
    for (const f of Array.from(list ?? [])) {
      const key = Date.now() + Math.random()
      setFiles((x) => [...x, { key, name: f.name || 'image.png' }])
      upload(f).then(
        (path) => setFiles((x) => x.map((y) => (y.key === key ? { ...y, path } : y))),
        (e) => (setFiles((x) => x.filter((y) => y.key !== key)), toast(tr('Не получилось приложить {0}: {1}', f.name, e.message))),
      )
    }
  }
  const busy = files.some((f) => !f.path)
  /** текст сообщения со строками вложений */
  const withFiles = (text: string) => [text.trim(), files.filter((f) => f.path).map((f) => line(f.path!)).join('\n')].filter(Boolean).join('\n\n')
  const clear = () => setFiles([])
  const handlers = {
    onPaste: (e: ClipboardEvent) => e.clipboardData.files.length && (e.preventDefault(), add(e.clipboardData.files)),
    onDragOver: (e: DragEvent) => e.dataTransfer.types.includes('Files') && (e.preventDefault(), setOver(true)),
    onDragLeave: () => setOver(false),
    onDrop: (e: DragEvent) => e.dataTransfer.files.length && (e.preventDefault(), setOver(false), add(e.dataTransfer.files)),
  }
  const button = (
    <>
      <button type="button" className="icon attach" title={tr('Приложить файл (можно перетащить или вставить)')} onClick={() => input.current?.click()}><Paperclip size={15} /></button>
      <input ref={input} type="file" multiple hidden onChange={(e) => (add(e.target.files), (e.target.value = ''))} />
    </>
  )
  const chips: ReactNode = files.length > 0 && (
    <div className="attach-list">
      {files.map((f) => (
        <span key={f.key} className={'attach-chip' + (f.path ? '' : ' loading')}>
          {f.path && IMAGE.test(f.name) ? <img src={url(f.path)} alt="" /> : <FileText size={14} />}
          <span className="attach-name">{f.name}</span>
          <button type="button" className="icon" title={tr('Убрать')} onClick={() => setFiles((x) => x.filter((y) => y.key !== f.key))}><X size={12} /></button>
        </span>
      ))}
    </div>
  )
  return { files, busy, has: files.some((f) => f.path), withFiles, clear, handlers, button, chips, over }
}

/** Сообщение владельца в разговоре: текст и вложения карточками. */
export function MessageBody({ text }: { text: string }) {
  const lines = text.split('\n')
  const paths = lines.map((l) => ATTACH_LINE.exec(l.trim())?.[1]).filter(Boolean) as string[]
  if (!paths.length) return <>{text}</>
  const rest = lines.filter((l) => !ATTACH_LINE.test(l.trim())).join('\n').trim()
  return (
    <>
      {rest}
      <span className="msg-files">
        {paths.map((p) => IMAGE.test(p)
          ? <a key={p} href={url(p)} target="_blank" rel="noreferrer" className="msg-img"><img src={url(p)} alt={base(p)} /></a>
          : <a key={p} href={url(p)} target="_blank" rel="noreferrer" className="attach-chip"><FileText size={14} /><span className="attach-name">{base(p)}</span></a>)}
      </span>
    </>
  )
}
