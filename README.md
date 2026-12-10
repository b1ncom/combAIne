<p align="center">
  <img src="docs/logo.png" width="96" alt="CombAIne">
</p>

<h1 align="center">CombAIne</h1>

<p align="center">
  A desktop workbench where tasks arrive from Slack, Jira and meetings,<br>
  Claude Code agents work through them, and you review what they did.
</p>

<p align="center"><a href="README.ru.md">Русская версия</a></p>

![Plan: inbox, queue, tasks on hold and tasks waiting for you](docs/plan.png)

## What it does

You have a queue of work scattered over Slack threads, Jira tickets and things you promised in meetings. CombAIne collects it into one inbox. You accept a task, an agent takes it into its own git worktree, and the task comes back to you with an answer and a diff.

A task goes like this:

1. **It arrives.** A collector reads Slack or Jira every N minutes and keeps only what is addressed to you. "FYI" mentions and questions to somebody else are dropped.
2. **An agent picks it up.** It finds the repository, creates a branch in a separate worktree and works there. Your checkout is never touched.
3. **The app checks the work.** After the agent stops, CombAIne runs the project's build and tests itself. If they fail, the output goes back to the agent, twice at most. Then it is your turn.
4. **You review.** Read the answer in the task chat, open the code, accept or reject each change, and reply in plain text. "Looks good, go on" moves the task forward.

## The task chat

Every task is one conversation: the plan, your decisions, each agent's answer, the check results. Only answers are shown; the tool calls are folded under "Work log".

![A task chat with the agent's answer](docs/work.png)

## Code review

The whole project is open, not just a list of diffs. Changes are shown inline over the old code: accept one, reject one, or select lines and discuss them with the agent. Go to definition and search across files work. You can edit the files yourself.

![Inline changes with accept and reject](docs/code.png)

## Pipelines

A pipeline says who does what and who gets the task next. Steps are agents, a dispatcher that routes by rules written in plain language, or you. A typical one: Jira ticket → an architect grooms it → you discuss the plan → a developer does it part by part, one commit per part → you look at the code → a second agent verifies → ready for review.

![The pipeline editor](docs/pipeline.png)

Things that make unattended work less scary:

- **Tests are protected.** An agent without the "writes tests" permission cannot change test files: such edits are reverted. If a test is outdated, the agent says so and a tester agent takes over.
- **A state file per task.** Plan, parts, your decisions and each agent's notes live in `~/.combaine/state/<task>/STATE.md`, outside the repository. The next agent starts from it instead of from nothing.
- **On hold.** Write "let's wait until Tom confirms the volume" in the task. CombAIne watches the thread and brings the task back when it happens, or on the date you named.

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

## Where it stands

This is a young project that one person uses every day. What works today is described above. What does not:

- macOS only.
- Claude Code is the only agent runtime.
- Setup is manual: there is no first-run guide.
- The interface is in English and Russian. The prompts the app sends to models are written in Russian; in English mode the models are told to answer in English.

## Roadmap

- **Onboarding.** A first-run guide: find Claude Code, pick connectors, add a repository, try one task.
- **Codex support.** A second agent runtime next to Claude Code, selectable per agent.
- **Linux and Windows builds.**
- **Scheduled runs.** Give routine work (dependency updates, cleanup) to a pipeline at night and review the merge requests in the morning.
- **Pipeline steps from plugins.**
- **Prompts in English** as the source language.

## License

[MIT](LICENSE)
