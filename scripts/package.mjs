#!/usr/bin/env node
// Собирает CombAIne.app для macOS: `npm run package`, с установкой в /Applications — `npm run package -- --install`.
//
// Приложение — оболочка вокруг этой папки проекта: код остаётся здесь, поэтому работают правка приложения из чата,
// версии и откат. Папку проекта после сборки не переносите и не удаляйте; перенесли — соберите заново.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { cwd: root, stdio: 'inherit', ...opts })
const step = (text) => console.log(`\n→ ${text}`)

if (process.platform !== 'darwin') {
  console.error('Сборка приложения пока есть только для macOS. На других системах запускайте: npm run app')
  process.exit(1)
}
const shell = path.join(root, 'node_modules/electron/dist/Electron.app')
if (!fs.existsSync(shell)) {
  step('Ставлю зависимости')
  run('npm', ['install'])
}

step('Собираю интерфейс')
run('npx', ['vite', 'build'])

step('Собираю CombAIne.app')
const out = path.join(root, 'release')
const app = path.join(out, 'CombAIne.app')
fs.rmSync(app, { recursive: true, force: true })
fs.mkdirSync(out, { recursive: true })
// ditto сохраняет ссылки и права внутри фреймворков Electron, обычное копирование их ломает
run('ditto', [shell, app])

const res = path.join(app, 'Contents/Resources')
fs.rmSync(path.join(res, 'default_app.asar'), { force: true })
fs.mkdirSync(path.join(res, 'app'), { recursive: true })
fs.writeFileSync(path.join(res, 'app/package.json'), JSON.stringify({ name: 'combaine', productName: 'CombAIne', main: 'main.cjs' }))
fs.writeFileSync(path.join(res, 'app/main.cjs'), `// Оболочка: сам CombAIne лежит в папке проекта, оттуда и запускается.
const fs = require('node:fs')
const { app, dialog } = require('electron')
const main = ${JSON.stringify(path.join(root, 'electron/main.cjs'))}
if (fs.existsSync(main)) require(main)
else app.whenReady().then(() => {
  dialog.showErrorBox('CombAIne', 'Не нашёл папку проекта:\\n${root.replace(/\\/g, '\\\\')}\\n\\nЕсли её перенесли, соберите приложение заново: npm run package')
  app.quit()
})
`)
fs.copyFileSync(path.join(root, 'electron/icon.icns'), path.join(res, 'CombAIne.icns'))

const plist = path.join(app, 'Contents/Info.plist')
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version
for (const [key, value] of Object.entries({ CFBundleName: 'CombAIne', CFBundleDisplayName: 'CombAIne', CFBundleIdentifier: 'app.combaine.desktop', CFBundleIconFile: 'CombAIne.icns', CFBundleShortVersionString: version, CFBundleVersion: version }))
  run('plutil', ['-replace', key, '-string', value, plist])

// после правки Info.plist подпись Electron недействительна, а без подписи macOS на Apple Silicon приложение не запустит
step('Подписываю (локальная подпись, без сертификата разработчика)')
run('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: ['ignore', 'ignore', 'inherit'] })

let where = app
if (process.argv.includes('--install')) {
  const target = fs.existsSync('/Applications') && (() => { try { fs.accessSync('/Applications', fs.constants.W_OK); return true } catch { return false } })() ? '/Applications' : path.join(os.homedir(), 'Applications')
  fs.mkdirSync(target, { recursive: true })
  where = path.join(target, 'CombAIne.app')
  step(`Ставлю в ${target}`)
  fs.rmSync(where, { recursive: true, force: true })
  run('ditto', [app, where])
}
console.log(`\nГотово: ${where}\nОткрыть: open ${JSON.stringify(where)}`)
