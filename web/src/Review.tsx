import { tr } from './i18n.ts'
import { ArrowLeft, Check, ChevronDown, ChevronRight, MessageSquare, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import * as monaco from 'monaco-editor/editor/editor.api'
import 'monaco-editor/editor/contrib/gotoSymbol/browser/goToCommands'
import 'monaco-editor/editor/contrib/gotoSymbol/browser/link/goToDefinitionAtPosition'
import 'monaco-editor/editor/contrib/find/browser/findController'
import 'monaco-editor/editor/contrib/folding/browser/folding'
import 'monaco-editor/editor/contrib/wordHighlighter/browser/wordHighlighter'
import 'monaco-editor/editor/contrib/bracketMatching/browser/bracketMatching'
import 'monaco-editor/editor/contrib/stickyScroll/browser/stickyScrollContribution'
import 'monaco-editor/languages/definitions/register.all'
import '../../node_modules/monaco-editor/esm/vs/base/browser/ui/codicons/codicon/codicon.css'
import EditorWorker from 'monaco-editor/editor/editor.worker?worker'
import { act, api, toast, type DiffFile, type Task } from './api.ts'
import { Log } from './Detail.tsx'
import { useAttach } from './Attach.tsx'

;(self as any).MonacoEnvironment = { getWorker: () => new EditorWorker() }

type Hunk = { a0: number; a1: number; b0: number; b1: number }
type Hit = { path: string; line: number; col: number; text: string }

/** Строка результата без отступа, с подсвеченным совпадением. Длинное начало строки обрезается, чтобы совпадение было видно. */
function markHit(text: string, q: string) {
  const t = text.trim()
  const i = t.toLowerCase().indexOf(q.toLowerCase())
  if (i < 0) return t
  // режем по границе слова, чтобы строка не начиналась с обрывка
  const from = i > 28 ? Math.max(t.lastIndexOf(' ', i - 10) + 1, i - 40) : 0
  return <>{from ? '…' : ''}{t.slice(from, i)}<mark>{t.slice(i, i + q.length)}</mark>{t.slice(i + q.length)}</>
}

/** Построчное сравнение (Майерс): куски, где старый и новый текст расходятся. */
function diffLines(a: string[], b: string[]): Hunk[] {
  let s = 0
  while (s < a.length && s < b.length && a[s] === b[s]) s++
  let ea = a.length
  let eb = b.length
  while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) ea--, eb--
  const A = a.slice(s, ea)
  const B = b.slice(s, eb)
  const n = A.length
  const m = B.length
  if (!n && !m) return []
  const max = Math.min(n + m, 3000)
  const off = max + 1
  const v = new Int32Array(2 * max + 3)
  const trace: Int32Array[] = []
  let found = -1
  outer: for (let d = 0; d <= max; d++) {
    trace.push(v.slice())
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1
      let y = x - k
      while (x < n && y < m && A[x] === B[y]) x++, y++
      v[off + k] = x
      if (x >= n && y >= m) {
        found = d
        break outer
      }
    }
  }
  if (found < 0) return [{ a0: s, a1: ea, b0: s, b1: eb }]
  const edits: Hunk[] = []
  let x = n
  let y = m
  for (let d = found; d > 0; d--) {
    const pv = trace[d]
    const k = x - y
    const pk = k === -d || (k !== d && pv[off + k - 1] < pv[off + k + 1]) ? k + 1 : k - 1
    const px = pv[off + pk]
    const py = px - pk
    edits.push(pk === k + 1 ? { a0: px, a1: px, b0: py, b1: py + 1 } : { a0: px, a1: px + 1, b0: py, b1: py })
    x = px
    y = py
  }
  const hunks: Hunk[] = []
  for (const e of edits.reverse()) {
    const last = hunks.at(-1)
    if (last && e.a0 === last.a1 && e.b0 === last.b1) (last.a1 = e.a1), (last.b1 = e.b1)
    else hunks.push({ ...e })
  }
  return hunks.map((h) => ({ a0: h.a0 + s, a1: h.a1 + s, b0: h.b0 + s, b1: h.b1 + s }))
}

function languageFor(path: string) {
  const ext = '.' + (path.split('.').pop() ?? '').toLowerCase()
  const name = path.split('/').pop()!.toLowerCase()
  const lang = monaco.languages.getLanguages().find((l) => l.extensions?.includes(ext) || l.filenames?.some((f) => f.toLowerCase() === name))
  return lang?.id ?? 'plaintext'
}
const uriOf = (p: string) => monaco.Uri.from({ scheme: 'repo', path: '/' + p })
const pathOf = (u: monaco.Uri) => u.path.slice(1)
const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!)

type Node = { name: string; path: string; dirs: Map<string, Node>; files: string[] }
function buildTree(paths: string[]): Node {
  const root: Node = { name: '', path: '', dirs: new Map(), files: [] }
  for (const p of paths) {
    const parts = p.split('/')
    let n = root
    for (let i = 0; i < parts.length - 1; i++) {
      let c = n.dirs.get(parts[i])
      if (!c) n.dirs.set(parts[i], (c = { name: parts[i], path: parts.slice(0, i + 1).join('/'), dirs: new Map(), files: [] }))
      n = c
    }
    n.files.push(p)
  }
  return root
}

export default function Review({ task, onClose }: { task: Task; onClose: () => void }) {
  const [files, setFiles] = useState<DiffFile[] | null>(null)
  const [tree, setTree] = useState<{ files: string[]; root: string; branch?: string } | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [filter, setFilter] = useState('')
  const [inText, setInText] = useState<{ q: string; hits: Hit[]; more?: boolean } | null>(null)
  const searchBox = useRef<HTMLInputElement>(null)
  const [draft, setDraft] = useState('')
  const [skipped, setSkipped] = useState('')
  const [trail, setTrail] = useState<{ path: string; line: number }[]>([])
  const [hunkCount, setHunkCount] = useState(0)
  const host = useRef<HTMLDivElement>(null)
  const editor = useRef<monaco.editor.IStandaloneCodeEditor | null>(null)
  const chatBox = useRef<HTMLTextAreaElement>(null)
  const attach = useAttach()
  const zones = useRef<string[]>([])
  const decos = useRef<monaco.editor.IEditorDecorationsCollection | null>(null)
  const unsaved = useRef(new Set<string>())
  // что с ручной правкой открытого файла: ждёт записи, записана или запись не удалась
  const [saved, setSaved] = useState<'' | 'dirty' | 'saved' | 'failed'>('')
  const reloadRef = useRef<() => Promise<unknown>>(async () => {})
  const state = useRef({ files: [] as DiffFile[], open: null as string | null, running: false })
  const running = task.status === 'running'
  state.current = { files: files ?? [], open, running }
  const code = useCallback(<T,>(body: object) => api<T>('POST', `/tasks/${task.id}/code`, body), [task.id])
  const changed = useMemo(() => new Map((files ?? []).map((f) => [f.path, f])), [files])

  /** Модель файла: правленые берём из сравнения, остальные читаем из рабочей копии. */
  const ensure = useCallback(async (paths: string[]) => {
    const need = paths.filter((p) => !monaco.editor.getModel(uriOf(p)))
    const fromDiff = need.filter((p) => state.current.files.some((f) => f.path === p && !f.skipped))
    for (const p of fromDiff) monaco.editor.createModel(state.current.files.find((f) => f.path === p)!.after, languageFor(p), uriOf(p))
    const rest = need.filter((p) => !fromDiff.includes(p))
    if (!rest.length) return {}
    const r = await code<{ files: Record<string, { content: string; skipped?: string }> }>({ op: 'read', paths: rest })
    for (const p of rest) if (!monaco.editor.getModel(uriOf(p)) && !r.files[p]?.skipped) monaco.editor.createModel(r.files[p]?.content ?? '', languageFor(p), uriOf(p))
    return r.files
  }, [code])

  const show = useCallback(async (p: string, line?: number, col?: number, remember = true) => {
    const ed = editor.current
    if (!ed) return
    const from = state.current.open
    if (remember && from && from !== p) setTrail((t) => [...t.slice(-30), { path: from, line: ed.getPosition()?.lineNumber ?? 1 }])
    const info = await ensure([p]).catch(() => ({}) as Record<string, { skipped?: string }>)
    const f = state.current.files.find((x) => x.path === p)
    setSkipped(f?.skipped ?? info[p]?.skipped ?? '')
    setOpen(p)
    setExpanded((e) => {
      const n = new Set(e)
      p.split('/').slice(0, -1).reduce((acc, part) => (n.add(acc ? `${acc}/${part}` : part), acc ? `${acc}/${part}` : part), '')
      return n
    })
    const model = monaco.editor.getModel(uriOf(p))
    if (!model) return ed.setModel(null)
    if (ed.getModel() !== model) ed.setModel(model)
    if (line) {
      ed.setPosition({ lineNumber: line, column: col ?? 1 })
      ed.revealLineInCenter(line)
    }
    ed.focus()
  }, [ensure])

  const reload = useCallback(async () => {
    const d = await api<{ files: DiffFile[] }>('GET', `/tasks/${task.id}/diff`).catch(() => ({ files: [] as DiffFile[] }))
    // агент мог переписать файлы: открытые модели обновляем с диска
    for (const m of monaco.editor.getModels()) {
      if (m.uri.scheme !== 'repo') continue
      const f = d.files.find((x) => x.path === pathOf(m.uri))
      if (f && !f.skipped && !unsaved.current.has(f.path) && m.getValue() !== f.after) m.setValue(f.after)
    }
    setFiles(d.files)
    return d.files
  }, [task.id])

  reloadRef.current = reload
  const editable = !running && !!task.run?.worktree
  const editableRef = useRef(editable)
  editableRef.current = editable
  useEffect(() => editor.current?.updateOptions({ readOnly: !editable }), [editable, open])
  useEffect(() => setSaved(''), [open])

  useEffect(() => {
    if (!host.current) return
    monaco.editor.defineTheme('combaine', { base: 'vs-dark', inherit: true, rules: [], colors: { 'editor.background': '#1c1c1e', 'editorGutter.background': '#1c1c1e', 'editorStickyScroll.background': '#1c1c1e', 'editor.lineHighlightBackground': '#ffffff08', 'editorLineNumber.foreground': '#5a5a5e' } })
    const ed = monaco.editor.create(host.current, {
      readOnly: true, automaticLayout: true, minimap: { enabled: false }, fontSize: 12.5, lineHeight: 19, scrollBeyondLastLine: false,
      fontFamily: 'ui-monospace, "SF Mono", Menlo, monospace', theme: 'combaine', renderLineHighlight: 'line', glyphMargin: false,
      lineDecorationsWidth: 12, overviewRulerBorder: false, padding: { top: 8 }, model: null, definitionLinkOpensInPeek: false,
      gotoLocation: { multiple: 'goto', multipleDefinitions: 'goto' }, stickyScroll: { enabled: true },
    })
    editor.current = ed
    ed.updateOptions({ readOnly: !editableRef.current })
    decos.current = ed.createDecorationsCollection()
    // правки руками сохраняются сами в рабочую копию агента; после сохранения разница с базой пересчитывается
    const timers = new Map<string, ReturnType<typeof setTimeout>>()
    const save = (p: string) => {
      const m = monaco.editor.getModel(uriOf(p))
      if (!m) return
      const sent = m.getAlternativeVersionId()
      code({ op: 'write', path: p, content: m.getValue() })
        .then(() => {
          // пока запись шла, могли напечатать ещё: тогда файл остаётся несохранённым до следующей записи
          if (m.getAlternativeVersionId() !== sent) return
          unsaved.current.delete(p)
          if (ed.getModel() === m) setSaved('saved')
          reloadRef.current()
        })
        .catch((e: any) => (ed.getModel() === m && setSaved('failed'), toast(e.message)))
    }
    const typed = ed.onDidChangeModelContent((e) => {
      const m = ed.getModel()
      if (e.isFlush || !m) return
      const p = pathOf(m.uri)
      unsaved.current.add(p)
      setSaved('dirty')
      clearTimeout(timers.get(p))
      timers.set(p, setTimeout(() => save(p), 700))
    })
    // ⌘Y и ⌘N принимают и отклоняют правку под курсором, а если курсор не в правке — ближайшую ниже
    const onHunk = (kind: 'accept' | 'reject') => {
      const line = ed.getPosition()?.lineNumber ?? 1
      const list = hunksRef.current
      const h = list.find((x) => line > x.b0 && line <= Math.max(x.b1, x.b0 + 1)) ?? list.find((x) => x.b0 + 1 >= line) ?? list.at(-1)
      if (h && editableRef.current) applyRef.current(kind, h)
    }
    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyY, () => onHunk('accept'))
    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyN, () => onHunk('reject'))
    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
      const m = ed.getModel()
      if (m) (clearTimeout(timers.get(pathOf(m.uri))), save(pathOf(m.uri)))
    })
    const words = (model: monaco.editor.ITextModel, pos: monaco.Position) => model.getWordAtPosition(pos)?.word
    const locate = async (op: 'def' | 'refs', model: monaco.editor.ITextModel, pos: monaco.Position) => {
      const name = words(model, pos)
      if (!name) return []
      const { hits } = await code<{ hits: Hit[] }>({ op, name, path: pathOf(model.uri) })
      const here = pathOf(model.uri)
      const list = hits.filter((h) => !(op === 'def' && h.path === here && h.line === pos.lineNumber)).slice(0, op === 'def' ? 12 : 60)
      await ensure([...new Set(list.map((h) => h.path))])
      return list.filter((h) => monaco.editor.getModel(uriOf(h.path))).map((h) => ({ uri: uriOf(h.path), range: new monaco.Range(h.line, h.col, h.line, h.col + name.length) }))
    }
    const subs = [
      monaco.languages.registerDefinitionProvider('*', { provideDefinition: (m, p) => locate('def', m, p) }),
      monaco.languages.registerReferenceProvider('*', { provideReferences: (m, p) => locate('refs', m, p) }),
      monaco.editor.registerEditorOpener({
        openCodeEditor(_src, resource, sel) {
          if (resource.scheme !== 'repo') return false
          const at = sel && ('startLineNumber' in sel ? { line: sel.startLineNumber, col: sel.startColumn } : { line: sel.lineNumber, col: sel.column })
          show(pathOf(resource), at?.line, at?.col)
          return true
        },
      }),
    ]
    return () => {
      typed.dispose()
      subs.forEach((s) => s.dispose())
      ed.dispose()
      for (const m of monaco.editor.getModels()) if (m.uri.scheme === 'repo') m.dispose()
    }
  }, [code, ensure, show])

  useEffect(() => {
    code<{ files: string[]; root: string; branch?: string }>({ op: 'tree' }).then(setTree).catch(() => setTree({ files: [], root: '' }))
    reload().then((fs) => fs[0] && show(fs[0].path, undefined, undefined, false))
  }, [task.id])
  // агент закончил работу: показываем, что он изменил
  const wasRunning = useRef(running)
  useEffect(() => {
    if (wasRunning.current && !running) reload()
    wasRunning.current = running
  }, [running, reload])

  const file = open ? changed.get(open) : undefined
  const apply = async (kind: 'accept' | 'reject', h?: Hunk) => {
    const f = state.current.files.find((x) => x.path === state.current.open)
    if (!f || state.current.running) return
    const before = f.before.split('\n')
    const after = f.after.split('\n')
    try {
      if (kind === 'accept') {
        const content = h ? [...before.slice(0, h.a0), ...after.slice(h.b0, h.b1), ...before.slice(h.a1)].join('\n') : f.after
        await code({ op: 'accept', path: f.path, content })
      } else {
        const content = h ? [...after.slice(0, h.b0), ...before.slice(h.a0, h.a1), ...after.slice(h.b1)].join('\n') : f.status === 'A' ? null : f.before
        await code({ op: 'write', path: f.path, content })
        if (content === null) monaco.editor.getModel(uriOf(f.path))?.dispose()
      }
      const left = await reload()
      if (!left.some((x) => x.path === f.path) && kind === 'reject' && f.status === 'A') show(left[0]?.path ?? '', undefined, undefined, false)
    } catch (e: any) {
      toast(e.message)
    }
  }
  const hunksRef = useRef<{ a0: number; a1: number; b0: number; b1: number }[]>([])
  const applyRef = useRef(apply)
  applyRef.current = apply
  const discuss = (h: Hunk) => {
    const f = state.current.open
    setDraft((d) => `${d ? d.trimEnd() + '\n' : ''}${f}:${h.b0 + 1}${h.b1 - h.b0 > 1 ? `-${h.b1}` : ''} — `)
    setTimeout(() => chatBox.current?.focus(), 0)
  }
  const discussRef = useRef(discuss)
  discussRef.current = discuss

  // Правки агента поверх файла: удалённое красным над местом правки, добавленное зелёным, у каждого куска свои кнопки.
  useEffect(() => {
    const ed = editor.current
    if (!ed) return
    ed.changeViewZones((acc) => {
      zones.current.forEach((z) => acc.removeZone(z))
      zones.current = []
    })
    decos.current?.clear()
    setHunkCount(0)
    const model = open ? monaco.editor.getModel(uriOf(open)) : null
    if (!file || file.skipped || !model || ed.getModel() !== model) return
    const before = file.before.split('\n')
    const hunks = file.status === 'D' ? [{ a0: 0, a1: before.length, b0: 0, b1: 0 }] : diffLines(before, file.after.split('\n'))
    setHunkCount(hunks.length)
    hunksRef.current = hunks
    const lang = languageFor(file.path)
    const lh = 19
    decos.current?.set(hunks.filter((h) => h.b1 > h.b0).map((h) => ({ range: new monaco.Range(h.b0 + 1, 1, h.b1, 1), options: { isWholeLine: true, className: 'hunk-add', linesDecorationsClassName: 'hunk-add-bar', overviewRuler: { color: '#30d15880', position: monaco.editor.OverviewRulerLane.Full } } })))
    ed.changeViewZones((acc) => {
      for (const h of hunks) {
        const dom = document.createElement('div')
        dom.className = 'hunk-zone'
        dom.style.zIndex = '10'
        const bar = document.createElement('div')
        bar.className = 'hunk-bar'
        const group = document.createElement('div')
        group.className = 'hunk-actions'
        const btn = (label: string, cls: string, key: string, fn: () => void) => {
          const b = document.createElement('button')
          b.className = cls
          b.append(label)
          if (key) {
            const k = document.createElement('kbd')
            k.textContent = key
            b.append(k)
          }
          b.onmousedown = (e) => e.stopPropagation()
          b.onclick = (e) => (e.stopPropagation(), fn())
          group.appendChild(b)
        }
        btn(tr('Принять'), 'ok', '⌘Y', () => applyRef.current('accept', h))
        btn(tr('Отклонить'), 'no', '⌘N', () => applyRef.current('reject', h))
        btn(tr('Обсудить'), '', '', () => discussRef.current(h))
        bar.appendChild(group)
        dom.appendChild(bar)
        const removed = before.slice(h.a0, h.a1)
        if (removed.length) {
          const pre = document.createElement('div')
          pre.className = 'hunk-del'
          pre.innerHTML = removed.map((l) => `<div>${esc(l) || ' '}</div>`).join('')
          monaco.editor.colorize(removed.join('\n'), lang, { tabSize: 4 }).then((html) => (pre.innerHTML = html.replace(/^<div[^>]*>/, '').replace(/<\/div>\s*$/, '').split('<br/>').slice(0, removed.length).map((l) => `<div>${l || ' '}</div>`).join(''))).catch(() => {})
          dom.appendChild(pre)
        }
        zones.current.push(acc.addZone({ afterLineNumber: h.b0, heightInPx: 26 + removed.length * lh, domNode: dom }))
      }
    })
  }, [file, open, files])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      const el = e.target as HTMLElement
      if (el.closest('.monaco-editor') || el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') return
      onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  // поиск по тексту всех файлов: с небольшой задержкой, чтобы не искать на каждую букву
  useEffect(() => {
    const text = filter.trim()
    if (text.length < 2) return setInText(null)
    const timer = setTimeout(() => code<{ hits: Hit[]; more?: boolean }>({ op: 'search', q: text }).then((r) => setInText({ q: text, ...r })).catch(() => setInText({ q: text, hits: [] })), 250)
    return () => clearTimeout(timer)
  }, [filter, code])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && (e.shiftKey ? e.code === 'KeyF' : e.code === 'KeyP')) {
        e.preventDefault()
        e.stopPropagation()
        if (e.shiftKey) {
          // ⇧⌘F с выделенным словом сразу ищет его: сначала выделение в редакторе, потом на странице
          const ed = editor.current
          const sel = ed?.getSelection()
          const picked = (sel && !sel.isEmpty() ? ed!.getModel()?.getValueInRange(sel) : '') || window.getSelection()?.toString() || ''
          const word = picked.trim()
          if (word && !word.includes('\n') && word.length <= 120) setFilter(word)
        }
        searchBox.current?.focus()
        setTimeout(() => searchBox.current?.select(), 0)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  const back = () => {
    const last = trail.at(-1)
    if (!last) return
    setTrail((t) => t.slice(0, -1))
    show(last.path, last.line, 1, false)
  }
  const send = async () => {
    if (attach.busy || (!draft.trim() && !attach.has)) return
    const message = attach.withFiles(draft)
    setDraft('')
    attach.clear()
    if (!(await act('POST', `/tasks/${task.id}/run`, { message }))) setDraft(message)
  }
  // коммит в ветке агента; задача и её чат остаются открытыми, закрывает задачу только «Готово»
  const commit = async () => {
    try {
      const r = await code<{ committed: boolean; branch?: string }>({ op: 'commit' })
      toast(r.committed ? tr('Закоммичено в {0}', r.branch) : tr('Новых правок нет, всё уже в ветке'), 'ok')
      await reload()
    } catch (e: any) {
      toast(e.message)
    }
  }

  const root = useMemo(() => buildTree(tree?.files ?? []), [tree])
  const dirty = useMemo(() => {
    const s = new Set<string>()
    for (const p of changed.keys()) p.split('/').slice(0, -1).reduce((acc, part) => (s.add(acc ? `${acc}/${part}` : part), acc ? `${acc}/${part}` : part), '')
    return s
  }, [changed])
  const q = filter.trim().toLowerCase()
  const found = useMemo(() => (q ? (tree?.files ?? []).filter((p) => p.toLowerCase().includes(q)).sort((a, b) => a.length - b.length).slice(0, 120) : []), [q, tree])
  const fileRow = (p: string, depth: number, withDir = false) => {
    const st = changed.get(p)?.status
    return (
      <button key={p} className={'tree-row' + (p === open ? ' on' : '') + (st ? ' st-' + st : '')} style={{ paddingLeft: 10 + depth * 12 }} onClick={() => show(p)} title={p}>
        <span className="tree-name">{p.split('/').pop()}</span>
        {withDir && <span className="tree-dir">{p.split('/').slice(0, -1).join('/')}</span>}
        {st && <span className="tree-st">{st}</span>}
      </button>
    )
  }
  const dirRows = (n: Node, depth: number): React.ReactNode[] => [
    ...[...n.dirs.values()].sort((a, b) => a.name.localeCompare(b.name)).flatMap((d) => {
      const isOpen = expanded.has(d.path)
      return [
        <button key={'d:' + d.path} className={'tree-row dir' + (dirty.has(d.path) ? ' dirty' : '')} style={{ paddingLeft: 10 + depth * 12 }} onClick={() => setExpanded((e) => { const s = new Set(e); s.has(d.path) ? s.delete(d.path) : s.add(d.path); return s })}>
          {isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}<span className="tree-name">{d.name}</span>
        </button>,
        ...(isOpen ? dirRows(d, depth + 1) : []),
      ]
    }),
    ...n.files.sort().map((p) => fileRow(p, depth + 1)),
  ]

  return createPortal(
    <div className="code-view">
      <header>
        <button className="icon" title={tr('Закрыть (Esc)')} onClick={onClose}><X size={16} /></button>
        <b>{task.title}</b>
        {tree?.branch && <code>{tree.branch}</code>}
        <span className="grow" />
        {files && files.length > 0 && <span className="code-count">{tr('Правки в')}{' '}{files.length} {files.length === 1 ? tr('файле') : tr('файлах')}</span>}
        {task.status === 'review' && task.run?.worktree && files && files.length > 0 && <button className="primary" onClick={commit}><Check size={15} />{tr('Принять всё и закоммитить')}</button>}
      </header>
      <div className={'code-main' + (q ? ' searching' : '')}>
        <aside className="code-tree">
          {files && files.length > 0 && (
            <>
              <div className="nav-label">{tr('Правки агента')}</div>
              {files.map((f) => fileRow(f.path, 0, true))}
            </>
          )}
          <div className="nav-label">{tree ? tree.root || tr('Проект') : tr('Загружаю…')}</div>
          <div className="code-search">
            <input ref={searchBox} value={filter} placeholder={tr('Поиск по файлам и тексту  ⇧⌘F')} onChange={(e) => setFilter(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') { e.stopPropagation(); setFilter('') }
                const first = inText?.q === filter.trim() ? inText.hits[0] : undefined
                if (e.key === 'Enter') first ? show(first.path, first.line, first.col) : found[0] && show(found[0])
              }} />
            {filter && <button className="code-search-x" title={tr('Очистить')} onClick={() => (setFilter(''), searchBox.current?.focus())}>×</button>}
          </div>
          {q ? (
            <>
              {found.length > 0 && <div className="nav-label">{tr('Файлы ·')}{' '}{found.length}</div>}
              {found.slice(0, 12).map((p) => fileRow(p, 0, true))}
              {inText && inText.q === filter.trim() && !inText.hits.length && !found.length && <div className="hit-none">{tr('Ничего не найдено')}</div>}
              {inText && inText.q === filter.trim() && (
                <>
                  <div className="nav-label">{tr('В тексте ·')}{' '}{inText.hits.length}{inText.more ? '+' : ''}</div>
                  {inText.hits.map((h, i) => (
                    <div key={i} className="hit-group">
                      {h.path !== inText.hits[i - 1]?.path && <div className="hit-file" title={h.path}><b>{h.path.split('/').pop()}</b><span>{h.path.split('/').slice(0, -1).join('/')}</span></div>}
                      <button className="tree-row hit" onClick={() => show(h.path, h.line, h.col)} title={h.text.trim()}><span className="hit-line">{h.line}</span><span className="tree-name">{markHit(h.text, inText.q)}</span></button>
                    </div>
                  ))}
                </>
              )}
            </>
          ) : dirRows(root, 0)}
        </aside>
        <section className="code-editor">
          <div className="code-path">
            <button className="icon" title={tr('Назад')} disabled={!trail.length} onClick={back}><ArrowLeft size={14} /></button>
            <span>{open ?? ''}</span>
            {open && !editable && <small>{running ? tr('агент работает, только чтение') : tr('только чтение: у задачи нет рабочей копии')}</small>}
            {open && editable && saved && <small className={'save-state ' + saved}>{saved === 'dirty' ? tr('сохраняю…') : saved === 'saved' ? tr('сохранено') : tr('не сохранилось')}</small>}
            <span className="grow" />
            {file && !file.skipped && hunkCount > 0 && (
              <>
                <small>{hunkCount} {hunkCount === 1 ? tr('правка') : hunkCount < 5 ? tr('правки') : tr('правок')}</small>
                <button disabled={running} onClick={() => apply('accept')}>{tr('Принять файл')}</button>
                <button disabled={running || !task.run?.worktree} onClick={() => apply('reject')}>{tr('Отклонить файл')}</button>
              </>
            )}
          </div>
          {skipped && <div className="empty">{tr('Не показываю:')}{' '}{skipped}.</div>}
          {!open && files && <div className="empty">{files.length ? '' : tr('Правок нет. Выберите файл слева.')}</div>}
          <div ref={host} className="editor-host" style={{ visibility: open && !skipped ? 'visible' : 'hidden' }} />
        </section>
        <aside className="code-chat">
          <div className="chat"><Log task={task} open chat queue={task.queue}
            onQueue={(index, text) => act('PATCH', `/tasks/${task.id}/queue`, { index, text })}
            onEdit={(index, text) => act('POST', `/tasks/${task.id}/edit`, { index, text })} /></div>
          <div className={'composer-box' + (attach.over ? ' drop' : '')} {...attach.handlers}>
            {attach.chips}
            <textarea ref={chatBox} value={draft} placeholder={running ? tr('Агент работает. Спросите, как дела, или напишите поручение — оно встанет в очередь') : tr('Обсудить с агентом')} onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && (e.preventDefault(), send())} />
            <div className="composer-bar"><MessageSquare size={13} />{attach.button}<span className="grow" /></div>
          </div>
        </aside>
      </div>
    </div>,
    document.body,
  )
}
