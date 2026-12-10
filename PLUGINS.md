# Plugins

A plugin is a folder with a `plugin.json`. It can do three things, in any combination:

- **describe** agents and task sources in `plugin.json` (no code needed);
- **run server code** from `server.js`: its own API methods, reactions to events, task sources written in code;
- **extend the interface** from `ui.js`: tabs, blocks in the task card, styles.

## Install

**Settings → Plugins**, paste a git repository URL (`https://…`) or a local folder path, press **Install**. The plugin arrives switched off. Look at what it adds, then switch it on.

- **On** adds the plugin's agents and sources. Sources arrive disabled and without connectors: you decide what they may read.
- **Off** removes them. An agent used in your pipeline stays, so the pipeline keeps working.
- **Update** pulls the repository again (git plugins only).
- **Delete** removes the plugin folder and everything it added.

Plugins live in `~/.combaine/plugins/<name>/`.

## Write one

Copy [`plugins/example`](plugins/example) and edit `plugin.json`:

```json
{
  "name": "My plugin",
  "version": "0.1.0",
  "description": "One or two sentences shown in Settings.",
  "author": "you",
  "homepage": "https://github.com/you/combaine-my-plugin",
  "agents": [
    {
      "id": "reviewer",
      "name": "Security reviewer",
      "about": "One line shown in the agent list",
      "model": "opus",
      "autonomy": "plan",
      "tests": false,
      "prompt": "Who the agent is, how it works, what it returns."
    }
  ],
  "sources": {
    "my-source": {
      "name": "My source",
      "everyMin": 60,
      "prompt": "What to look for in the source.",
      "rules": "Optional: what counts as the owner's task."
    }
  }
}
```

| Field | Values |
|---|---|
| `model` | `haiku`, `sonnet`, `opus`, `fable` |
| `autonomy` | `plan` (reads, writes no files; the default), `edits` (edits files in its worktree), `full` (any command without confirmation) |
| `tests` | `true` lets the agent write and change tests |
| `everyMin` | how often the source runs; `0` means manual only |

Only `name` is required at the top level; an agent needs `name`, a source needs `name` and `prompt`.

## Settings for a plugin

List the values your plugin needs; the user fills them in under Settings → Plugins. Secrets are never sent back to the interface.

```json
"config": [
  { "key": "token", "label": "API token", "secret": true },
  { "key": "project", "label": "Project" }
]
```

## Server code: `server.js`

An ES module (`server.js`, `server.mjs` or `server.ts`) that exports `activate(ctx)`. It runs inside CombAIne when the plugin is switched on. Return a function if you need to clean up when it is switched off; everything registered through `ctx` is removed for you.

```js
export function activate(ctx) {
  // GET /api/x/<plugin>/stats
  ctx.route('GET', '/stats', () => ({ tasks: ctx.data.tasks.length }))

  // react to what happens in the app
  ctx.on('runDone', (task, run) => ctx.say(task.id, `Run finished: ${run.status}`))

  // a task source in code: new items (by url) land in the inbox
  ctx.source({
    name: 'My tracker',
    everyMin: 30,
    fetch: async () => {
      const r = await fetch('https://tracker.example.com/api/mine', { headers: { authorization: `Bearer ${ctx.config.token}` } })
      return (await r.json()).map((i) => ({ title: i.title, body: i.text, url: i.link, who: i.author }))
    },
  })
}
```

| `ctx` | |
|---|---|
| `data`, `touch()` | all app data (tasks, agents, settings, pipelines); call `touch()` after changing it |
| `config` | values of the plugin's settings |
| `storage.get(key)`, `storage.set(key, value)` | the plugin's own JSON file |
| `on(event, fn)` | `taskCreated(task)`, `runDone(task, run)`, `log(taskId, event)` |
| `route(method, path, fn)` | API method under `/api/x/<plugin>`; `fn({ body, params, query })` returns JSON; `:id` in the path goes to `params` |
| `source({ name, everyMin, fetch })` | task source in code |
| `addTask({ title, body, url, who, type, priority, due })` | put a task in the inbox |
| `getTask(id)`, `say(taskId, text)` | read a task; write a line to its chat |
| `run(taskId, { message, agentId })` | give the task to an agent |
| `ask(prompt, { model, schema, tools })` | ask a model; with `schema` the answer is parsed JSON |
| `every(ms, fn)` | a timer that stops with the plugin |
| `note(text, taskId?)` | a line in the activity log |

## Interface code: `ui.js`

A plain ES module, no build step, that exports `activate(app)`. Use the app's own React through `app.React` and `app.h`.

```js
export function activate(app) {
  const { h } = app
  app.addTab({ id: 'stats', title: 'Stats', render: ({ state }) => h('div', { className: 'agent-form' }, `${state.tasks.length} tasks`) })
  app.addTaskPanel({ id: 'info', title: 'My block', render: ({ task }) => h('p', null, task.title) })
  app.addStyle(':root { --accent: #30d158; }')
}
```

| `app` | |
|---|---|
| `React`, `h` | the app's React and `createElement` |
| `state()` | current app state |
| `request(method, path, body)` | call the API: the app's (`/tasks`, `/state`) or your own (`/x/<plugin>/stats`) |
| `act(method, path, body)` | same, but shows the error as a toast and returns `undefined` |
| `addTab`, `addTaskPanel` | a tab in the top bar; a block in the task card |
| `addStyle(css)` | restyle anything |
| `toast(text, 'ok' \| 'error')`, `lang` | a message; the interface language |

Other files in the folder (styles, images, more modules) are served at `/plugins/<plugin>/…`, so `ui.js` can import them.

Both APIs are version 1 (`ctx.api`, `app.api`): fields get added, existing ones do not change.

## Publish

Push the folder to a public git repository with `plugin.json` at its root. Anyone installs it by pasting the URL.

## Safety

A plugin with `server.js` or `ui.js` runs with the same permissions as CombAIne itself: it can read your tasks, call your agents and reach the network. Such plugins are marked **runs code** in Settings. Install only plugins whose code you have read or whose author you trust.

A plugin without code is still not harmless: its prompts instruct agents that may run commands on your machine. Read them before switching the plugin on, and prefer `plan` autonomy for agents you did not write.

Every plugin arrives switched off, and its code does not run until you switch it on.
