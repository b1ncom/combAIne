import type { ReactNode } from 'react'

// Небольшой рендер markdown для отчётов агента: заголовки, списки, таблицы, цитаты, код, жирный, курсив, ссылки.
function inline(s: string, key: number): ReactNode {
  const out: ReactNode[] = []
  const re = /`([^`]+)`|\*\*([^*]+)\*\*|\[([^\]]+)\]\((https?:[^)\s]+)\)|(?<![\w*])[*_]([^\s*_][^*_]*?)[*_](?![\w*])|~~([^~]+)~~|(?<![\w(\["'])(https?:\/\/[^\s<>)\]]+[^\s<>)\].,;:!?])/g
  let last = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(s))) {
    if (m.index > last) out.push(s.slice(last, m.index))
    if (m[1]) out.push(<code key={m.index}>{m[1]}</code>)
    else if (m[2]) out.push(<strong key={m.index}>{m[2]}</strong>)
    else if (m[3]) out.push(<a key={m.index} href={m[4]} target="_blank" rel="noreferrer">{m[3]}</a>)
    else if (m[5]) out.push(<em key={m.index}>{m[5]}</em>)
    else if (m[6]) out.push(<del key={m.index}>{m[6]}</del>)
    else out.push(<a key={m.index} href={m[7]} target="_blank" rel="noreferrer">{m[7]}</a>)
    last = re.lastIndex
  }
  if (last < s.length) out.push(s.slice(last))
  return <span key={key}>{out}</span>
}

export function Md({ text }: { text: string }) {
  const blocks: ReactNode[] = []
  const lines = text.replace(/\r/g, '').split('\n')
  let list: ReactNode[] = []
  let ordered = false
  const cells = (l: string) => l.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'))
  const isRow = (l?: string) => !!l && l.includes('|') && /^\s*\|.*\|\s*$/.test(l)
  const isRule = (l?: string) => !!l && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l) && l.includes('-')
  let para: string[] = []
  const flush = () => {
    if (para.length) blocks.push(<p key={blocks.length}>{inline(para.join(' '), 0)}</p>)
    if (list.length) blocks.push(ordered ? <ol key={blocks.length}>{list}</ol> : <ul key={blocks.length}>{list}</ul>)
    para = []
    list = []
  }
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]
    if (l.startsWith('```')) {
      flush()
      const code: string[] = []
      while (++i < lines.length && !lines[i].startsWith('```')) code.push(lines[i])
      blocks.push(<pre key={blocks.length}>{code.join('\n')}</pre>)
    } else if (isRow(l) && isRule(lines[i + 1]) && lines[i + 1].includes('|')) {
      flush()
      const head = cells(l)
      const rows: string[][] = []
      i++
      while (isRow(lines[i + 1])) rows.push(cells(lines[++i]))
      blocks.push(
        <div className="md-table" key={blocks.length}>
          <table>
            <thead><tr>{head.map((c, k) => <th key={k}>{inline(c, k)}</th>)}</tr></thead>
            <tbody>{rows.map((r, n) => <tr key={n}>{head.map((_, k) => <td key={k}>{inline(r[k] ?? '', k)}</td>)}</tr>)}</tbody>
          </table>
        </div>,
      )
    } else if (/^\s*([-*_])\s*(\1\s*){2,}$/.test(l)) {
      flush()
      blocks.push(<hr key={blocks.length} />)
    } else if (/^\s*>\s?/.test(l)) {
      flush()
      const quote = [l.replace(/^\s*>\s?/, '')]
      while (/^\s*>\s?/.test(lines[i + 1] ?? '')) quote.push(lines[++i].replace(/^\s*>\s?/, ''))
      blocks.push(<blockquote key={blocks.length}>{inline(quote.join(' '), 0)}</blockquote>)
    } else if (/^#{1,6}\s/.test(l)) {
      flush()
      blocks.push(<h4 key={blocks.length} data-level={l.match(/^#+/)![0].length}>{inline(l.replace(/^#+\s/, ''), 0)}</h4>)
    } else if (/^\s*([-*•]|\d+[.)])\s+/.test(l)) {
      const num = /^\s*\d+[.)]\s/.test(l)
      if (para.length || (list.length && num !== ordered)) flush()
      ordered = num
      list.push(<li key={i}>{inline(l.replace(/^\s*([-*•]|\d+[.)])\s+/, ''), 0)}</li>)
    } else if (!l.trim()) flush()
    else {
      if (list.length) flush()
      para.push(l.trim())
    }
  }
  flush()
  return <div className="md">{blocks}</div>
}
