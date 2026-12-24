---
type: architecture
title: Architecture
description: Modules, the injectable runner, the Herdr hook pipeline, Deno tooling and Herdr/OpenCode gotchas.
---

# Architecture

Deno + TypeScript, std library only. Entry `bin/sheepdog` (sh, resolves symlinks) → `src/cli.ts`. `deno task check` = fmt check + lint + type check + tests.

| Module | Role |
|---|---|
| `src/cli.ts` | argument dispatch, prompts (`ask()` reads stdin lines, so answers can be piped), `setup`, `project add`, `open`, `models`, `hook` |
| `plugin/` | Herdr plugin manifest (`sheepdog.hook`) and shim resolving the checkout's `bin/sheepdog hook` |
| `src/project/config.ts` | config pointer, projects directory, state directory, project entries |
| `src/project/identity.ts` | project name rule and name resolution |
| `src/herdr/open.ts` | Herdr helpers (`herdr()`, `findWorkspace()`), `openLead()` and `runLeadHere()` |
| `src/herdr/branch.ts` | `protectedBranchReason()`: refuses a protected, default or detached branch |
| `src/herdr/plugin.ts` | `ensurePluginLinked()`: the `setup` link |
| `src/opencode/agents.ts` | `ensureAgentsLinked()`: the `setup` link of this checkout's `agents/` into `~/.config/opencode/agents/sheepdog` (or under `$XDG_CONFIG_HOME` if set); never overwrites |
| `src/worker/commands.ts` | `start`, `send` and `close` |
| `src/worker/worker.ts` | the worker's folder and record, and matching it to a Herdr pane |
| `src/worker/wake.ts` | verdict line, which outcome is due, posting the wake, `open` redelivery |
| `src/worker/hook.ts` | `hook` subcommand: status events and startup |
| `src/worker/testing.ts` | fake Herdr/OpenCode/git and temp state for the worker tests |
| `src/fzf.ts` | optional fzf picker; without a terminal or fzf, `pick()` in `cli.ts` shows a numbered list. `ask()` must not read ahead on stdin, or it swallows the first keys meant for fzf |
| `src/run.ts` | `Runner`: every Herdr/OpenCode/git call goes through it, except the OpenCode that `runLeadHere()` shows in the user's terminal; tests pass a fake |

## Event pipeline

`setup` links `plugin/` (`herdr plugin link <repo>/plugin`); the plugin runs `plugin/hook.sh` on `[[startup]]` and on `pane.agent_status_changed`, and the shim runs `../bin/sheepdog hook` from the checkout. It also ensures the agents link (see `ensureAgentsLinked()`): a missing link is created, a correct one reports ok, and anything else (a file, a directory, a link elsewhere or dangling) is reported as a clash and left untouched.

- A status event is only a trigger: the hook looks up the pane's live status in `herdr agent list`, so a late event or a tab the user closed wakes nobody.
- Outcomes (`wake.ts`): `finished`, `blocked`, `popup`, `stopped` (settled without a verdict) and, on startup, `gone`. Startup statuses are restored metadata and never count as completion.
- The wake id is worker, Lead chat, round and outcome. OpenCode keeps the first message per id, so a repeated event is harmless, and answers 409 to an id used in another session, hence the chat. A second popup in one round is not announced.
- `prompted` in the record is false from before the agent starts (or a follow-up is sent) until Herdr has seen it act on the prompt; the hook skips such workers, as Herdr already reports a fresh agent as idle. The command then checks the live status once itself, to catch what the hook skipped.
- Wakes go to the chat saved on the worker. `open` first saves the Lead chat it started, resumed or found running on every open worker of the project. Without a saved chat, the wake fails and is logged. The hook never changes a worker.
- A Coder starts only on an unprotected branch, without uncommitted changes and with no other open Coder in the project. A Reviewer needs none of this and gets the uncommitted diff (`git diff HEAD`). A refused `start` creates nothing.
- `start` saves the record before the agent runs and undoes everything if a step fails; `close` marks the worker closed before it touches the tab, so that the closing tab wakes nobody, and deletes the folder last.

## Herdr and OpenCode gotchas

- Herdr CLI prints results as JSON on stdout and errors as JSON on **stderr**; 0.9.5 JSON lives under `.result`.
- Agent names: lowercase letter first, `[a-z0-9_-]`, max 32 chars. The Lead is `lead-<workspace_id>`; tab and pane ids carry the workspace prefix (`wC:t1`, `wC:p1`).
- A worker's agent name is its id in lower case. It is lost when the agent exits, so workers are found by session id instead.
- `herdr()` returns null for `*_not_found`; a caller that needs the target must check.
- Plugin commands run with the plugin directory as cwd, inherit the Herdr server's environment (including `PATH`, so the hook needs `deno` there), have no shell expansion, and get `HERDR_SOCKET_PATH`, `HERDR_BIN_PATH`, `HERDR_PLUGIN_EVENT` and `HERDR_PLUGIN_EVENT_JSON`.
- `HERDR_PANE_ID`, `HERDR_TAB_ID` and `HERDR_WORKSPACE_ID` are set by the Herdr server in a pane's shell when it spawns it, and never rewritten: the shell of a moved or swapped pane still reports its birth id, which may name another pane or a dead one. OpenCode's service and PTY daemon inherit whatever shell started them and keep it, so a tool's `HERDR_PANE_ID` is not the pane of the chat; `OPENCODE_SESSION_ID` is (it matches the pane's `agent_session.value`).
- `HERDR_PLUGIN_EVENT_JSON` carries no session id, so the hook finds the session through the pane. `idle` arrives as `done` for an unseen pane, and `unknown` is noise.
- The plugin is global to every Herdr session, and the hook has no way to tell which config the user runs it with: `SHEEPDOG_CONFIG` comes from the server's environment, so all sessions must agree; state is always `~/.local/state/sheepdog/`, so every session writes the same state.
- `pane report-agent --state` accepts only `idle`, `working`, `blocked` and `unknown`; Herdr derives `done`. `agent start` needs an idle shell pane, so a throwaway worker is faked with `pane report-agent --source <id> --agent <label>`.
- OpenCode 2 TUI has no `--model` flag: create the session first (`opencode api post /api/session` with `agent`, `model` and `location.directory`), then `herdr agent start <name> --kind opencode --pane <p> -- --session <sid> <dir>`.
- `opencode api` handles service discovery and auth; raw HTTP to the service is 401.

## `open` reuse logic

- Workspace = `herdr workspace list` entry whose `label` equals the project name; if none, create one with that label and rename its first tab `Lead`.
- A running Lead is recognised by the `Lead` tab and a `sheepdog/lead` chat in it, however it was started, not by its agent name.
- Otherwise the newest Lead session for the project path is resumed, else one is created. The session follows the project, so it survives a closed workspace.

Known risks:
- Renaming a project workspace label by hand makes `open` create a new workspace rather than reuse the renamed one.
- Herdr workspace ids increase within a server's lifetime (a closed `w1` is not reused); [unverified] whether they stay unique across a server restart.
- A running Lead whose tab was renamed, or which was moved to another tab, is not found: `open` creates a new Lead tab, and Herdr may refuse the agent name as taken.
