<p align="center">
  <img src="docs/logo.png" width="96" alt="CombAIne">
</p>

<h1 align="center">CombAIne</h1>

<p align="center">
  Agents take your work from Slack, Jira and calls and carry it to the end.<br>
  You get the decisions.
</p>

<p align="center"><a href="README.ru.md">Русская версия</a></p>

![A task goes from the plan to an agent, through the checks, to your review](docs/demo.gif)

## What it does

Count the hours you spend on operations: reading threads, turning them into tasks, starting an agent, checking that the build still passes, remembering who promised what on a call. CombAIne takes those hours. It reads Slack, Jira and your meeting notes, picks out the work that is yours, and runs it through agents without you.

With a pipeline turned on you see a task twice: when the plan needs your yes, and when the result is ready. The plan screen opens on a group called **Needs me**. Everything outside it is moving on its own.

A task goes like this:

1. **It arrives.** A collector reads Slack or Jira every N minutes and keeps only what is addressed to you. "FYI" mentions and questions to somebody else are dropped.
2. **An agent picks it up.** It finds the repository, creates a branch in a separate worktree and works there. Your checkout is never touched.
3. **The app checks the work.** After the agent stops, CombAIne runs the project's build and tests itself. If they fail, the output goes back to the agent, twice at most. Then it is your turn.
4. **You review.** Read the answer in the task chat, open the code, accept or reject each change, and reply in plain text. "Looks good, go on" moves the task forward.

![Plan: inbox, queue, tasks on hold and tasks waiting for you](docs/plan.png)

## The task chat

Every task is one conversation: the plan, your decisions, each agent's answer, the check results. Only answers are shown; the tool calls are folded under "Work log".

![A task chat with the agent's answer](docs/work.png)

## Code review

The code screen opens the whole project. The agent's changes sit inline over the old code: accept one, reject one, or select lines and discuss them with the agent. Go to definition and search across files work. You can edit the files yourself.

![Inline changes with accept and reject](docs/code.png)

## Pipelines

A pipeline says who does what and who gets the task next. Steps are agents, a dispatcher that routes by rules written in plain language, or you. A typical one: Jira ticket → an architect grooms it → you discuss the plan → a developer does it part by part, one commit per part → you look at the code → a second agent verifies → ready for review.

![The pipeline editor](docs/pipeline.png)

Things that make unattended work less scary:

- **Tests are protected.** An agent without the "writes tests" permission cannot change test files: such edits are reverted. If a test is outdated, the agent says so and a tester agent takes over.
- **A state file per task.** Plan, parts, your decisions and each agent's notes live in `~/.combaine/state/<task>/STATE.md`, outside the repository. The next agent starts from it instead of from nothing.
- **On hold.** Write "let's wait until Tom confirms the volume" in the task. CombAIne watches the thread and brings the task back when it happens, or on the date you named.

## Change it from the chat

All of CombAIne is open source under MIT, and the app can rebuild itself. The **Chat** tab talks to an agent that sees the whole system and has the source code in front of it.

- **A new agent.** Write "add an agent that reviews SQL migrations, Opus, read-only". It appears in the list with a prompt and access settings.
- **A new pipeline or source.** Describe who gets which tasks and in what order. The chat agent builds the pipeline and turns it on.
- **A change in the app.** Ask for a button, a column, a different rule for the inbox. The agent edits the source, type-checks it, boots a trial copy on your data, builds a new version and restarts into it. Every version is saved, and Settings → Versions takes you back in one click.
- **A missing integration.** Ask for a plugin. The agent starts from [`plugins/example`](plugins/example) and writes the manifest, the server code and the tab.

You shape the tool with prompts while you work in it.

## Install

You need macOS, Node.js 22.18 or newer, and [Claude Code](https://claude.com/claude-code) signed in. Agents run through it, and they use the connectors you set up there (`/mcp`).

```sh
git clone https://github.com/b1ncom/combAIne.git
cd combAIne
npm install
npm run package -- --install
```

CombAIne appears in Applications. The app is a shell around this folder, so keep the folder where it is; if you move it, run the last command again.

To run without installing:

```sh
npm run app     # the desktop window
npm run dev     # server only, with reload; the UI is at http://localhost:4317
```

Then open **Agents**, check which connectors each agent may use, and turn on the sources you want under **Task sources**.

## Plugins

A plugin is a folder with a `plugin.json`. It can describe agents and task sources, run server code (its own API methods, reactions to events, a task source written in code) and extend the interface (tabs, blocks in the task card, styles). Install one in **Settings → Plugins** from a git URL or a local folder.

There is an example in [`plugins/example`](plugins/example) and the full format in [PLUGINS.md](PLUGINS.md).

![Settings: plugins](docs/plugins.png)

## Your data

Everything lives in `~/.combaine`: tasks, settings, the knowledge base, agent worktrees, saved versions of the app. Keys for custom models and the calendar address stay there and are never returned to the interface.

Agents have the access you give them. By default an agent only plans; editing files and running commands without confirmation are settings you turn on per agent. Pushing, deploying and writing to Slack or Jira happen only when you ask for it in the task.

## Requirements today

macOS and Claude Code. Models from other vendors connect through any endpoint that speaks the Anthropic API.

## Roadmap

- **Onboarding.** A first-run guide: find Claude Code, pick connectors, add a repository, try one task.
- **More agent runtimes.** Codex first, then the CLI agents built around Qwen, Kimi, GLM and DeepSeek. You pick the runtime per agent.
- **Linux and Windows builds.**
- **Scheduled runs.** Give routine work (dependency updates, cleanup) to a pipeline at night and review the merge requests in the morning.
- **Pipeline steps from plugins.**
- **Prompts in English** as the source language.

## How it compares

Checked in December 2026. Each of these tools runs coding agents in separate git worktrees and shows you a diff. They differ in where a task comes from and what happens once the agent stops.

| | A task starts as | Agents | Runs on | Source |
|---|---|---|---|---|
| **CombAIne** | a Slack thread, a Jira ticket, a meeting note, or a line you type | Claude Code | macOS | MIT |
| [Conductor](https://www.conductor.build) | a workspace you open | Claude Code, Codex | macOS | closed, free app |
| [Vibe Kanban](https://github.com/BloopAI/vibe-kanban) | a card you write on a board | Claude Code, Codex, Gemini CLI, Qwen Code and more | `npx` | Apache-2.0 |
| [Claude Squad](https://github.com/smtg-ai/claude-squad) | a terminal session you start | Claude Code, Codex, Aider, Gemini | tmux | AGPL-3.0 |

The other three give you a place to run agents. CombAIne finds the work, runs it and checks it, and spends your attention on decisions.

## FAQ

**How is it different from Claude Code in a terminal?**
Claude Code runs one conversation. CombAIne sits on top of it: it collects tasks, queues them, gives each one a branch and a worktree, runs your build and tests after the agent, and shows the changes for review. You talk to agents per task instead of per terminal tab.

**Which agents and models does it support?**
Today agents run through Claude Code. In Settings → Models you can add any endpoint that speaks the Anthropic API and assign it to an agent, which covers self-hosted models and the providers that publish such an endpoint. Codex and other runtimes are on the roadmap.

**Does my code leave my machine?**
CombAIne has no server of its own and sends no telemetry. It runs on localhost and keeps data in `~/.combaine`. Your code goes where your agent runtime sends it: to Anthropic through Claude Code, or to the endpoint you configured.

**Do I need Slack or Jira?**
No. You can add tasks by hand and never turn a source on.

**What does it cost?**
The app is free. Agent runs are billed by your Claude Code plan or API key, and every run shows its cost in the task chat.

**Does it work on Linux or Windows?**
Not yet. Both are on the roadmap.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Roadmap items are open as issues.

## License

[MIT](LICENSE)
