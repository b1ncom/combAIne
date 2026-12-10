# Contributing

## Run it from source

You need macOS, Node.js 22.18 or newer and Claude Code signed in.

```sh
npm install
npm run dev        # server with reload, UI at http://localhost:4317
npm run app        # the desktop window
npm run typecheck
```

To try a change without touching your own tasks, start a second copy with its own data folder:

```sh
PORT=4399 COMBAINE_HOME=/tmp/combaine-test COMBAINE_CHECK=1 node server/index.ts
```

`COMBAINE_CHECK=1` turns off collectors, scheduled work and plugins, so the copy stays quiet. Add `COMBAINE_PLUGINS=1` to load plugins anyway.

## Where things are

- `server/` — the local server: tasks, agent runs, collectors, pipelines, plugins. Node runs the TypeScript files directly, there is no build step.
- `web/src/` — the React interface.
- `electron/` — the desktop shell.
- `plugins/example/` — a sample plugin. The format is in [PLUGINS.md](PLUGINS.md).

## Text and translations

Russian strings in the code are the source and the key. English lives in `web/src/en.json` and `server/en.json`. If you add a string, wrap it in `tr('…')` and add the English line to the matching file.

## Before you open a pull request

- `npm run typecheck` passes.
- You ran the app and looked at the screen you changed.
- One pull request does one thing.
- If you can build it as a plugin, build a plugin. The core stays free of anything tied to one company or one person's setup.

## Ideas and bugs

Open an issue. For a bug, write what you did, what you expected and what happened. The roadmap items are issues too; say so in the issue before you start on one, so two people don't build the same thing.
