// Вход в Claude Code из приложения: `claude auth login` открывает браузер, приложение показывает, чем кончилось.
// Пароли и токены сюда не попадают: вход идёт на странице Anthropic, Claude Code сам хранит сессию.
import { spawn, execFile, type ChildProcess } from 'node:child_process'
import { claudeBin } from './agent.ts'
import { touch, tr } from './store.ts'

export type AuthState = {
  loggedIn?: boolean
  /** как вошли: claude.ai, console, ключ API */
  method?: string
  login?: { busy: boolean; url?: string; askCode?: boolean; error?: string; at: number }
}
export const auth: AuthState = {}
let proc: ChildProcess | null = null

/** Ошибки Claude Code, которые лечатся повторным входом. */
export const AUTH_ERROR = /Failed to authenticate|claude auth login|Not logged in|Invalid API key|OAuth token (has )?expired|login reached its time limit|Please run \/login/i

export function authStatus(): Promise<AuthState> {
  return new Promise((resolve) => {
    execFile(claudeBin(), ['auth', 'status'], { timeout: 15000 }, (_e, out) => {
      try {
        const j = JSON.parse(String(out))
        auth.loggedIn = !!j.loggedIn
        auth.method = j.authMethod
      } catch {
        auth.loggedIn = undefined
      }
      touch()
      resolve(auth)
    })
  })
}

export function startLogin(kind: 'claudeai' | 'console' | 'sso' = 'claudeai') {
  if (proc) return auth
  auth.login = { busy: true, at: Date.now() }
  touch()
  const child = spawn(claudeBin(), ['auth', 'login', `--${kind}`], { stdio: ['pipe', 'pipe', 'pipe'] })
  proc = child
  let out = ''
  const read = (d: Buffer) => {
    out = (out + d.toString()).slice(-4000)
    // ссылку показываем, если браузер не открылся сам; код просим, если Claude Code его ждёт
    const url = /https:\/\/[^\s'"]*(?:oauth|authorize|login)[^\s'"]*/i.exec(out)?.[0]
    if (url && auth.login) auth.login.url = url
    if (auth.login) auth.login.askCode = /paste|code/i.test(out.split('\n').slice(-3).join('\n'))
    touch()
  }
  child.stdout!.on('data', read)
  child.stderr!.on('data', read)
  const done = async (code: number | null, err?: string) => {
    if (proc !== child) return
    proc = null
    await authStatus()
    auth.login = auth.loggedIn && !err && code === 0
      ? undefined
      : { busy: false, at: Date.now(), error: err || out.replace(/\x1b\[[0-9;]*m/g, '').trim().split('\n').filter(Boolean).at(-1) || tr('Вход не завершился') }
    touch()
  }
  child.on('error', (e) => done(null, tr('Не удалось запустить claude: {0}', e.message)))
  child.on('close', (c) => done(c))
  // не закончили за 10 минут — бросаем
  setTimeout(() => proc === child && (child.kill('SIGTERM'), done(null, tr('Вход не завершился за 10 минут'))), 600_000)
  return auth
}

/** Код со страницы входа, если Claude Code попросил вставить его. */
export function sendCode(code: string) {
  if (!proc?.stdin) return auth
  proc.stdin.write(code.trim() + '\n')
  return auth
}

export function cancelLogin() {
  proc?.kill('SIGTERM')
  proc = null
  auth.login = undefined
  touch()
  return auth
}

if (!process.env.COMBAINE_CHECK) void authStatus()
