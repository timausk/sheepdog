---
type: architecture
title: Architecture
description: Modules, the injectable runner, event pipeline, Deno tooling and Herdr/OpenCode gotchas.
---

# Architecture

Deno + TypeScript, std library only. Entry `bin/sheepdog` (sh, resolves symlinks) → `src/cli.ts`. `deno task check` = fmt check + lint + type check + tests.

| Module | Role |
|---|---|
| `src/cli.ts` | argument dispatch, prompts (`ask()` reads stdin lines, so answers can be piped), `setup`, `project add`, `open` |
| `src/project/config.ts` | config pointer, data subdirs, project entries |
| `src/json.ts` | shared JSON helpers: `readJsonc`, atomic `writeJson`, create-only `createJson` |
| `src/project/identity.ts` | project ID rule and name resolution |
| `src/herdr/state.ts` | workspace mapping (`readWorkspaces`, `saveWorkspace`), per-entry files |
| `src/task/task.ts` | task state machine: `createTask`, `readTask`, `listTasks`, `transitionTask` |
| `src/task/verify.ts` | completion check (`verifyCompletion`: marker + artefacts) and `outcomeForWorkerSignal()` of a worker signal |
| `src/inbox/inbox.ts` | durable, idempotent inbox: `appendEventOnce`, `listPending`, `markHandled` |
| `src/inbox/route.ts` | pure routing of a Herdr status event to ignore/record (`routeEvent`) |
| `src/herdr/open.ts` | Herdr helpers (`herdr()`, `herdrSocket()`) and `openLead()` |
| `src/run.ts` | `Runner`: every git/herdr/opencode call goes through it; tests pass a fake |

## Event pipeline (core only)

The task, inbox and routing modules make no Herdr/OpenCode calls. Intended flow: Herdr status event → `routeEvent()` → `outcomeForWorkerSignal()` (marker check) → `appendEventOnce()` with the task's current `seq` → consumer calls `transitionTask()` with that `seq` and `markHandled()`. The Herdr plugin, hook entry point and Lead wake are not built yet.

Invariants:
- Herdr status events carry no task id, so `routeEvent()` assigns an event to the newest open task on that socket + pane. Invariant: a worker pane has at most one open (non-`done`) task; otherwise a delayed event can be misattributed.
- `review → done` is the Lead's decision (step 5) and deliberately not gated by the completion marker; the marker only gates the worker's `coding → checks` completion.

## Deno tooling

- `deno <cmd> --help` is authoritative; check it before guessing a flag. Add dependencies with `deno add jsr:@std/<pkg>` (std only, no npm); read an API with `deno doc jsr:@std/<pkg>`.
- Grant scoped `--allow-*` permissions, never `-A`. More: [Deno for agents](https://deno.com/agents.md), [Deno skill](https://raw.githubusercontent.com/denoland/skills/main/skills/deno/SKILL.md) (ignore its npm/`package.json` advice).

## Herdr and OpenCode gotchas

- Herdr CLI prints results as JSON on stdout and errors as JSON on **stderr**. `herdr()` returns `null` for `*_not_found` and throws on any other error.
- Herdr agent names: lowercase letter first, `[a-z0-9_-]`, max 32 chars. The Lead is named `lead-<workspace_id>`. `herdr agent get <pane_id>` works too, which is what `open` uses.
- Herdr workspace ids increase within a server's lifetime (a closed `w1` is not reused). [Unverified] whether ids stay unique across a server restart.
- OpenCode 2 TUI has no `--model` flag. The Lead's model is set by creating the session first (`opencode api post /api/session` with `model: {providerID, id}` and `location.directory`), then `herdr agent start <name> --kind opencode --pane <p> -- --session <sid> <dir>`.
- `opencode api` handles service discovery and auth; raw HTTP to the service is 401.

## `open` reuse logic

Mapping for (current socket, project) → reuse if `workspace get` succeeds and its `label` still equals the project ID (workspace ids may be recycled; a hand-renamed workspace is therefore treated as gone); reuse the Lead pane if it still exists in that workspace, else add a `Lead` tab. No mapping or workspace gone → new workspace (label = project ID, first tab renamed `Lead`). Lead counts as running when `agent get <pane>` reports `opencode`. Otherwise the mapping's `lead_session_id` is resumed (`opencode --session <sid>`) if `opencode api get /api/session/<sid>` still finds it; only then is a new session created (`createLeadSession()`). The session follows the project, so it survives a closed workspace.

Name resolution for `open` lives in `pickProject()` (`src/cli.ts`, prompts and `project add` injected; tested in `src/cli_test.ts`).
