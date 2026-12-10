import { tr } from './store.ts'
import ical from 'node-ical'
import { data, newId, touch, type CalEvent } from './store.ts'

// Прямое чтение календаря по секретному адресу iCal: без модели, раз в десять минут.
export const calendarStatus: { at?: number; error?: string; busy?: boolean } = {}

const LINK = /https:\/\/(?:meet\.google\.com\/[a-z0-9-]+|[\w.-]*zoom\.us\/j\/[^\s"<>]+|teams\.microsoft\.com\/l\/meetup-join\/[^\s"<>]+|teams\.live\.com\/meet\/[^\s"<>]+)/i
const text = (v: unknown): string => (typeof v === 'string' ? v : v && typeof v === 'object' && 'val' in v ? String((v as any).val) : '')

export function parseCalendar(ics: string, now = new Date()): CalEvent[] {
  const parsed = ical.sync.parseICS(ics) as Record<string, any>
  const calName = text(Object.values(parsed).find((v) => v.type === 'VCALENDAR')?.['WR-CALNAME']).toLowerCase()
  const from = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const to = new Date(from.getTime() + 3 * 864e5 - 1)
  const old = new Map(data.events.map((e) => [e.key ?? '', e]))
  const out: CalEvent[] = []
  for (const ev of Object.values(parsed)) {
    if (ev.type !== 'VEVENT' || ev.recurrenceid) continue // правки отдельных повторов библиотека подставляет сама
    for (const inst of ical.expandRecurringEvent(ev, { from, to }) as any[]) {
      const e = inst.event ?? ev
      if (inst.isFullDay || String(e.status).toUpperCase() === 'CANCELLED') continue
      const attendees: any[] = [e.attendee ?? []].flat()
      const me = attendees.find((a) => calName && text(a).toLowerCase() === `mailto:${calName}`)
      const partstat = String(me?.params?.PARTSTAT ?? '').toUpperCase()
      const others = attendees.filter((a) => a !== me).map((a) => String(a?.params?.CN || text(a).replace(/^mailto:/i, '')).split('@')[0])
      const key = `${e.uid}|${inst.start.toISOString()}`
      const was = old.get(key)
      out.push({
        id: was?.id ?? newId(), key, title: text(inst.summary) || 'Без названия', start: inst.start.toISOString(), end: inst.end?.toISOString(),
        join: text(e['GOOGLE-CONFERENCE']).match(LINK)?.[0] ?? `${text(e.location)} ${text(e.description)}`.match(LINK)?.[0],
        people: others.length ? (others.length > 3 ? `${others.slice(0, 2).join(', ')} и ещё ${others.length - 2}` : others.join(', ')) : undefined,
        response: partstat === 'DECLINED' ? 'declined' : partstat === 'TENTATIVE' ? 'tentative' : partstat === 'NEEDS-ACTION' ? 'needsAction' : 'accepted',
        joinedAt: was?.joinedAt,
      })
    }
  }
  return out.sort((a, b) => Date.parse(a.start) - Date.parse(b.start))
}

const EVERY = 10 * 60_000
let retryAt = 0 // раньше этого времени Google не трогаем
let backoff = 0

export async function syncCalendar(force = false) {
  const url = data.settings.calendarUrl
  if (!url || calendarStatus.busy) return
  if (!force && Date.now() < retryAt) return
  calendarStatus.busy = true
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(30_000), redirect: 'error', headers: { 'user-agent': 'CombAIne/1.0 (calendar sync)', accept: 'text/calendar' } })
    if (res.status === 429) {
      // Google ограничил частоту: ждём сколько просит, иначе удваиваем паузу от 15 минут до 2 часов. Уже загруженные встречи остаются.
      const asked = Number(res.headers.get('retry-after')) * 1000
      backoff = Math.min(backoff ? backoff * 2 : 15 * 60_000, 2 * 3600_000)
      retryAt = Date.now() + Math.max(asked || 0, backoff)
      data.calendarRetryAt = retryAt // пауза переживает перезапуск приложения
      throw new Error(tr('Google временно ограничил запросы к календарю. Повторю в {0}; встречи показаны по последнему удачному чтению.', new Date(retryAt).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' })))
    }
    if (!res.ok) throw new Error(res.status === 404 ? tr('Google не знает такого адреса. Проверьте, что скопирован секретный адрес целиком.') : tr('Календарь ответил ошибкой {0}', res.status))
    const body = await res.text()
    if (!body.includes('BEGIN:VCALENDAR')) throw new Error(tr('По этому адресу не календарь. Нужен «Секретный адрес в формате iCal».'))
    data.events = parseCalendar(body)
    data.calendarAt = Date.now()
    backoff = 0
    retryAt = 0
    data.calendarRetryAt = undefined
    Object.assign(calendarStatus, { at: data.calendarAt, error: undefined })
  } catch (e: any) {
    // адрес секретный: в текст ошибки он попасть не должен
    calendarStatus.error = String(e.name === 'TimeoutError' ? 'Календарь не ответил за 30 секунд' : e.message).split(url).join('…').slice(0, 240)
  } finally {
    calendarStatus.busy = false
    touch()
  }
}

let timer: NodeJS.Timeout | undefined
/** Читаем раз в десять минут. После перезапуска не дёргаем Google, если последнее чтение было недавно. */
export function scheduleCalendar(now = false) {
  clearInterval(timer)
  if (!data.settings.calendarUrl) return
  calendarStatus.at = data.calendarAt
  const age = Date.now() - (data.calendarAt ?? 0)
  if (!now && (data.calendarRetryAt ?? 0) > Date.now()) {
    retryAt = data.calendarRetryAt!
    calendarStatus.error = `Google временно ограничил запросы к календарю. Повторю в ${new Date(retryAt).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' })}; встречи показаны по последнему удачному чтению.`
  } else if (now || age >= EVERY) syncCalendar(now)
  else retryAt = Date.now() + (EVERY - age) - 30_000
  timer = setInterval(() => syncCalendar(), EVERY)
}
