// Тонкая оболочка: поднимает тот же сервер внутри приложения и открывает его в окне.
const { app, BrowserWindow, Notification, shell } = require('electron')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

app.whenReady().then(async () => {
  const { ready } = await import(pathToFileURL(path.join(__dirname, '../server/index.ts')).href)
  const port = await ready
  const open = () => {
    const win = new BrowserWindow({ width: 1360, height: 860, minWidth: 900, minHeight: 560, title: 'CombAIne', titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 17 }, backgroundColor: '#1c1c1e' })
    win.webContents.setWindowOpenHandler(({ url }) => (shell.openExternal(url), { action: 'deny' }))
    win.loadURL(`http://localhost:${port}`)
  }
  open()

  // Уведомление за две минуты до встречи; нажатие подключает к созвону.
  const notified = new Set()
  const api = (p, init) => fetch(`http://localhost:${port}/api${p}`, init).then((r) => r.json())
  const join = async (e) => {
    const r = await api(`/events/${e.id}/join`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(() => null)
    if (r?.url) shell.openExternal(r.url)
  }
  setInterval(async () => {
    const state = await api('/state').catch(() => null)
    for (const e of state?.events ?? []) {
      const left = Date.parse(e.start) - Date.now()
      const key = `${e.id}|${e.start}`
      if (left > 2 * 60_000 || left < -60_000 || e.response === 'declined' || e.joinedAt || notified.has(key)) continue
      notified.add(key)
      if (!Notification.isSupported()) continue
      const n = new Notification({ title: e.title, body: (left > 30_000 ? `Начнётся через ${Math.round(left / 60_000)} мин.` : 'Начинается.') + (e.join ? ' Нажмите, чтобы подключиться.' : ''), silent: false })
      n.on('click', () => {
        const win = BrowserWindow.getAllWindows()[0]
        if (e.join) join(e)
        else win ? win.show() : open()
      })
      n.show()
    }
  }, 20_000)
  app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && open())
})
app.on('window-all-closed', () => process.platform !== 'darwin' && app.quit())
