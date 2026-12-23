---
type: architecture
title: Architecture
description: Modules, the injectable runner, the Herdr hook pipeline, Deno tooling and Herdr/OpenCode gotchas.
---

# Architecture

Deno + TypeScript, std library only. Entry `bin/sheepdog` (sh, resolves symlinks) → `src/cli.ts`. `deno task check` = fmt check + lint + type check + tests.

| Module | Role |
|---|---|
| `src/cli.ts` | argument dispatch, prompts (`ask()` reads stdin lines, so answers can be piped), `setup`, `project add`, `open`, `hook` |
| `plugin/` | Herdr plugin manifest (`sheepdog.hook`) and shim resolving the checkout's `bin/sheepdog hook` |
| `src/project/config.ts` | config pointer, projects directory, state directory, project entries |
| `src/project/identity.ts` | project name rule and name resolution |
| `src/task/task.ts` | task state machine: `createTask`, `readTask`, `listTasks`, `transitionTask` |
| `src/task/verify.ts` | verdict-line check (`parseVerdict`, `verifyCompletion`) and `outcomeForWorkerSignal()` |
| `src/herdr/open.ts` | Herdr helpers (`herdr()`, `findWorkspace()`) and `openLead()` |
| `src/herdr/start.ts` | `startTask()`: `task start` — Coder tab and session, prompt, task to `coding` |
| `src/task/fix.ts` | `fixTask()`: `task fix` — re-engages the task's Coder, renames `impl.md`, next round, back to `coding` |
| `src/task/worker_cleanup.ts` | `closeWorkerTabs()` (`task done`) and `deleteWorkerSessions()` (`task clean`) |
| `src/herdr/branch.ts` | `protectedBranchReason()`: refuses a protected, default or detached branch |
| `src/herdr/plugin.ts` | `ensurePluginLinked()`: the `setup` link |
| `src/opencode/agents.ts` | `ensureAgentsLinked()`: the `setup` link of this checkout's `agents/` into `~/.config/opencode/agents/sheepdog` (or under `$XDG_CONFIG_HOME` if set); never overwrites |
| `src/hook/hook.ts` | `hook` subcommand: plugin env, worker status events, startup reconciliation |
| `src/hook/worker.ts` | pure routing of a Herdr status event to the open task on that socket + pane |
| `src/hook/wake.ts` | Lead wake via the OpenCode synthetic API, to the session it is given |
| `src/hook/resume.ts` | `open` redelivery of wakes for a project's open tasks |
| `src/hook/log.ts` | append-only `hook.log` writer |
| `src/run.ts` | `Runner`: every Herdr/OpenCode/git call goes through it; tests pass a fake |

## Event pipeline

`setup` links `plugin/` (`herdr plugin link <repo>/plugin`); the plugin runs `plugin/hook.sh` on `[[startup]]` and on `pane.agent_status_changed`, and the shim runs `../bin/sheepdog hook` from the checkout. It also ensures the agents link (see `ensureAgentsLinked()`): a missing link is created, a correct one reports ok, and anything else (a file, a directory, a link elsewhere or dangling) is reported as a clash and left untouched.

- Status event: `routeEvent()` → `outcomeForWorkerSignal()` (verdict line) → wake. The hook never calls `transitionTask()`; all task-state moves belong to the CLI verbs (`task start`, `checks`, `review`, `task fix`, `task done`), which the Lead runs from `agents/lead.md`.
- Wake target: the chat saved on the task (`status.json` `lead.session_id`), from `OPENCODE_SESSION_ID` when `task start`, `checks`, `review` or `task fix` runs; a command run outside OpenCode keeps the saved value. A task without one is a failed wake, not an error. No agent name, agent type or pane is involved.
- `hook.log` gets one line per routed task outcome and per failed wake or error; events with no open task, unknown statuses and other ignored events are not logged, because the plugin fires globally.
- Startup: an open task on this socket whose worker pane is missing from `herdr agent list` is woken as blocked; startup agent status is restored metadata and never treated as completion.
- `open`: after the Lead is running, lists the project's open tasks and re-posts the wake for each task whose verdict file (`impl.md`; `review-<round>.md` in `review`) already carries a verdict, to the Lead session `open` started or reused. A running Lead that Herdr reports without a session id still lists the tasks and reports each pending wake as failed.

## `task start`

`task start <project> <brief-file>` refuses a protected branch, uncommitted changes and any open task on the project (one Coder slot), all before anything is created. It then moves the brief into the new task directory as `brief.md` with `Deno.rename`, so the draft is gone and `task clean` never sees drafts. It never creates a workspace; a missing one must be opened first.

Invariants:
- Herdr status events carry no task id, so an event belongs to the newest open task on that socket + pane. `transitionTask()` enforces one open task per worker pane.
- A Herdr `blocked` wakes the Lead with no verdict needed; every other wake needs the verdict line.
- The wake id covers task, `round`, state and outcome, so a duplicate hook is swallowed while a fix round (`impl.md` renamed to `impl-<n>.md`, `round` bumped) produces a new one.

## Herdr and OpenCode gotchas

- Herdr CLI prints results as JSON on stdout and errors as JSON on **stderr**; 0.9.5 JSON lives under `.result`.
- Agent names: lowercase letter first, `[a-z0-9_-]`, max 32 chars. The Lead is `lead-<workspace_id>`; tab and pane ids carry the workspace prefix (`wC:t1`, `wC:p1`).
- Worker names (`workerName()` in `start.ts`): `coder-<workspace>-<task timestamp>` with no round (one Coder per task, which `task fix` can find from the task and its workspace) and `reviewer-<workspace>-<task timestamp>-r<round>` (fresh every round). The full `YYYYMMDD-HHMM` keeps two tasks of the same hour apart; names stay within Herdr's 32 chars for a short workspace id.
- Plugin commands run with the plugin directory as cwd, inherit the Herdr server's environment (including `PATH`, so the hook needs `deno` there), have no shell expansion, and get `HERDR_SOCKET_PATH`, `HERDR_BIN_PATH`, `HERDR_PLUGIN_EVENT` and `HERDR_PLUGIN_EVENT_JSON`.
- `HERDR_PANE_ID`, `HERDR_TAB_ID` and `HERDR_WORKSPACE_ID` are set by the Herdr server in a pane's shell when it spawns it, and never rewritten: the shell of a moved or swapped pane still reports its birth id, which may name another pane or a dead one. OpenCode's service and PTY daemon inherit whatever shell started them and keep it, so a tool's `HERDR_PANE_ID` is not the pane of the chat; `OPENCODE_SESSION_ID` is (it matches the pane's `agent_session.value`).
- `HERDR_PLUGIN_EVENT_JSON` carries no session id, so routing keys on socket + pane. `idle` arrives as `done` for an unseen pane, and `unknown` is noise.
- The plugin is global to every Herdr session, and the hook has no way to tell which config the user runs it with: `SHEEPDOG_CONFIG` comes from the server's environment, so all sessions must agree; state is always `~/.local/state/sheepdog/`, so every session writes the same state.
- `pane report-agent --state` accepts only `idle`, `working`, `blocked` and `unknown`; Herdr derives `done`. `agent start` needs an idle shell pane, so a throwaway worker is faked with `pane report-agent --source <id> --agent <label>`.
- OpenCode 2 TUI has no `--model` flag: create the session first (`opencode api post /api/session` with `agent`, `model` and `location.directory`), then `herdr agent start <name> --kind opencode --pane <p> -- --session <sid> <dir>`.
- `opencode api` handles service discovery and auth; raw HTTP to the service is 401.

## `open` reuse logic

- Workspace = `herdr workspace list` entry whose `label` equals the project name; if none, create one with that label and rename its first tab `Lead`.
- Running Lead = `herdr agent get lead-<workspace_id>` reporting an `opencode` agent; reuse it and its pane.
- Otherwise the first pane of the workspace's `Lead` tab (create that tab if missing); resume the newest Lead session for the project path, else create one, then start the Lead agent there. The session follows the project, so it survives a closed workspace.

Known risks:
- Renaming a project workspace label by hand makes `open` create a new workspace rather than reuse the renamed one.
- Herdr workspace ids increase within a server's lifetime (a closed `w1` is not reused); [unverified] whether they stay unique across a server restart.
- `sheepdog open` still uses the `lead-<workspace_id>` agent name to see whether a Lead is already running (out of scope for the session-based wake).
