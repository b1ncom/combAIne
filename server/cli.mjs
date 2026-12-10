// Вызов API CombAIne из командной строки: node cli.mjs GET /state | node cli.mjs PATCH /tasks/<id> '{"priority":1}'
let [method = 'GET', path = '/state', body] = process.argv.slice(2)
// kb-file <путь> и kb-search <текст>: путь и запрос кодируются сами
if (method === 'kb-file' || method === 'kb-search' || method === 'kb-grep') [method, path] = ['GET', `/kb/${method.slice(3)}/${Buffer.from(path).toString('base64url')}`]
const res = await fetch(`http://localhost:${process.env.COMBAINE_PORT || 4317}/api${path}`, {
  method,
  headers: method === 'GET' ? undefined : { 'content-type': 'application/json' },
  body: method === 'GET' ? undefined : body || '{}',
})
const text = await res.text()
console.log(text.length > 80000 ? text.slice(0, 80000) + '\n…(обрезано)' : text)
process.exit(res.ok ? 0 : 1)
