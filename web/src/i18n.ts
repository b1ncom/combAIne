// Язык интерфейса. Русский текст в коде — исходник и ключ; английский берётся из словаря en.json.
// Язык читается один раз при загрузке: смена языка перезагружает окно.
import en from './en.json'

export const LANGS = { ru: 'Русский', en: 'English' } as const
export type Lang = keyof typeof LANGS
export const lang: Lang = localStorage.getItem('lang') === 'en' ? 'en' : 'ru'
/** Локаль для дат и чисел. */
export const LOCALE = lang === 'en' ? 'en-GB' : 'ru'
const dict = en as Record<string, string>

export function tr(s: string, ...args: unknown[]): string {
  const m = lang === 'en' ? (dict[s] ?? s) : s
  return args.length ? m.replace(/\{(\d+)\}/g, (_, i) => String(args[+i] ?? '')) : m
}

export function setLang(next: Lang) {
  if (next === lang) return
  localStorage.setItem('lang', next)
  location.reload()
}
