<p align="center">
  <img src="docs/logo.png" width="96" alt="CombAIne">
</p>

<h1 align="center">CombAIne</h1>

<p align="center">
  <b>The first IDE for autonomous development with AI agents.</b>
</p>

<p align="center">
  You set up the process, plan and make the decisions.<br>
  AI agents do the rest of the work, the part that does not need you.<br>
  Open source. You rebuild it for yourself while you work in it.
</p>

<p align="center"><a href="README.ru.md">Русская версия</a></p>

![A task goes from the plan to an agent, through the checks, to your review](docs/demo.gif)

## What it does

A code editor is built around the file you type in. CombAIne is built around the work agents do while you are busy with something else.

It reads Slack, Jira and your meeting notes and picks out the work addressed to you. Agents do that work in your repositories, and the app runs the build and the tests after them. You stop reading threads to find tasks, starting agents by hand and checking whether the build survived.

Your part is three things:

- **Set up the process.** You draw a pipeline: which agent grooms a ticket, which one writes the code, which one verifies, and where the task stops for you.
- **Plan.** An agent proposes a plan for a big task. You discuss it and approve it.
- **Decide.** The plan screen lists the tasks that wait for you first, in a group called **Needs me**. With a pipeline turned on, a task reaches you twice: once for the plan and once for the result.

A task goes like this:

1. **It arrives.** A collector reads Slack or Jira every N minutes and keeps the messages addressed to you. It drops "FYI" mentions and questions to other people.
2. **An agent picks it up.** It finds the repository, creates a branch in a separate worktree and works there. It leaves your checkout alone.
3. **The app checks the work.** When the agent stops, CombAIne runs the project's build and tests. If they fail, the agent gets the output and fixes the code, twice at most.
4. **You review.** You read the answer in the task chat, open the code, accept or reject each change and reply in plain text. "Looks good, go on" sends the task to the next step.

![Plan: inbox, queue, tasks on hold and tasks waiting for you](docs/plan.png)

## The task chat

Each task has one conversation: the plan, your decisions, each agent's answer, the check results. You see the answers. The app folds the tool calls under "Work log".

![A task chat with the agent's answer](docs/work.png)

## Code review

The code screen opens the whole project and lays the agent's changes over the old code. You accept a change, reject it, or select lines and ask the agent about them. Go to definition and search across files work, and you can edit any file yourself.

![Inline changes with accept and reject](docs/code.png)

## Pipelines

A pipeline says who does what and who gets the task next. A step is an agent, a dispatcher that routes by rules you write in plain language, or you. An example: Jira ticket → an architect grooms it → you discuss the plan → a developer does it part by part, one commit per part → you look at the code → a second agent verifies → the task waits for your review.

![The pipeline editor](docs/pipeline.png)

Three things let you leave agents alone:

- **Agents cannot rewrite tests to make them pass.** CombAIne reverts test edits from any agent without the "writes tests" permission. If a test is outdated, the agent says so and a tester agent takes the task.
- **Each task has a state file.** The plan, the parts, your decisions and each agent's notes live in `~/.combaine/state/<task>/STATE.md`, outside the repository. The next agent reads it and continues from there.
- **A task can wait.** Write "let's wait until Tom confirms the volume" in the task. CombAIne watches the thread and brings the task back when Tom answers, or on the date you named.

## Change it from the chat

CombAIne is open source under MIT. The **Chat** tab talks to an agent that sees the state of the app and can edit its source code.

- **A new agent.** Write "add an agent that reviews SQL migrations, Opus, read-only". It appears in the list with a prompt and access settings.
- **A new pipeline or source.** Describe who gets which tasks and in what order. The chat agent builds the pipeline and turns it on.
- **A change in the app.** Ask for a button, a column, a different rule for the inbox. The agent edits the source, type-checks it, boots a trial copy on your data, builds a new version and restarts into it. CombAIne keeps every version, and Settings → Versions takes you back.
- **A missing integration.** Ask for a plugin. The agent starts from [`plugins/example`](plugins/example) and writes the manifest, the server code and the tab.

## Install

You need macOS, Node.js 22.18 or newer, and [Claude Code](https://claude.com/claude-code) signed in. Agents run through it and use the connectors you set up there (`/mcp`). Models from other vendors connect through any endpoint that speaks the Anthropic API.

```sh
git clone https://github.com/b1ncom/combAIne.git
cd combAIne
npm install
npm run package -- --install
```

CombAIne appears in Applications. The app is a shell around this folder, so keep the folder in place. If you move it, run the last command again.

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

CombAIne keeps everything in `~/.combaine`: tasks, settings, the knowledge base, agent worktrees, saved versions of the app. Keys for custom models and the calendar address stay there, and the app never sends them to the interface.

You decide what each agent may do. A new agent plans and changes nothing. You turn on file edits and commands without confirmation per agent. An agent pushes, deploys or writes to Slack and Jira when you ask for that in the task.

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

Conductor, Vibe Kanban and Claude Squad run the task you hand them. CombAIne also finds the task, checks the result and decides whether it needs you.

## FAQ

**How is it different from Claude Code in a terminal?**
Claude Code runs one conversation. CombAIne runs on top of it: it collects tasks, queues them, gives each one a branch and a worktree, runs your build and tests after the agent, and shows you the changes. You talk to agents task by task.

**Which agents and models does it support?**
Agents run through Claude Code. In Settings → Models you add any endpoint that speaks the Anthropic API and assign it to an agent. That covers self-hosted models and the vendors that publish such an endpoint. Codex and other runtimes are on the roadmap.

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
