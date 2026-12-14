import { tr } from './i18n.ts'
import { useEffect, useState } from 'react'
import { act, authNow, bus, type State } from './api.ts'

export function useAuth() {
  const [a, setA] = useState(authNow)
  useEffect(() => {
    const on = () => setA(authNow)
    bus.addEventListener('auth', on)
    return () => bus.removeEventListener('auth', on)
  }, [])
  return a
}

/** Ошибки Claude Code, которые лечатся повторным входом (как AUTH_ERROR на сервере). */
export const AUTH_ERROR = /Failed to authenticate|claude auth login|Not logged in|Invalid API key|OAuth token (has )?expired|login reached its time limit|Please run \/login/i

/** Вход в Claude Code: браузер открывается сам, здесь видно, идёт ли вход и чем кончился. */
export function Login({ compact }: { compact?: boolean }) {
  const auth: State['auth'] | undefined = useAuth()
  const [code, setCode] = useState('')
  const l = auth?.login
  if (l?.busy) return (
    <div className="login">
      <span className="live">{tr('Жду входа в браузере…')}</span>
      {l.url && <a href={l.url} target="_blank" rel="noreferrer">{tr('открыть страницу входа')}</a>}
      {l.askCode && (
        <span className="login-code">
          <input value={code} placeholder={tr('Код со страницы входа')} onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && code.trim() && (act('POST', '/claude/login/code', { code }), setCode(''))} />
        </span>
      )}
      <button className="ghost" onClick={() => act('POST', '/claude/login/cancel')}>{tr('Отмена')}</button>
    </div>
  )
  return (
    <div className="login">
      <button className={compact ? '' : 'primary'} onClick={() => act('POST', '/claude/login', {})}>{auth?.loggedIn ? tr('Войти заново') : tr('Войти в Claude')}</button>
      {l?.error && <span className="login-error">{l.error}</span>}
      {!compact && auth?.loggedIn !== undefined && !l?.error && <span className="login-state">{auth.loggedIn ? tr('Вход выполнен{0}', auth.method ? ` · ${auth.method}` : '') : tr('Не выполнен вход')}</span>}
    </div>
  )
}
