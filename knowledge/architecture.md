---
type: architecture
title: Architecture
description: Modules, the injectable runner, routing, Deno tooling and Herdr/OpenCode gotchas.
---

# Architecture

Deno + TypeScript, std library only. Entry `bin/sheepdog` (sh, resolves symlinks) → `src/cli.ts`. `deno task check` = fmt check + lint + type check + tests.

| Module | Role |
|---|---|
| `src/cli.ts` | argument dispatch, prompts (`ask()` reads stdin lines, so answers can be piped), `setup`, `project add`, `open` |
| `src/project/config.ts` | config pointer, projects directory, state directory, project entries |
| `src/json.ts` | shared JSON helpers: `readJsonc`, atomic `writeJson` |
| `src/project/identity.ts` | project name rule and name resolution |
| `src/task/task.ts` | task state machine: `createTask`, `readTask`, `listTasks`, `transitionTask` |
| `src/task/verify.ts` | verdict-line check (`parseVerdict`, `verifyCompletion`) and `outcomeForWorkerSignal()` |
| `src/inbox/route.ts` | pure routing of a Herdr status event to ignore/record (`routeEvent`) |
| `src/herdr/open.ts` | Herdr helpers (`herdr()`) and `openLead()` |
| `src/run.ts` | `Runner`: every Herdr/OpenCode/git call goes through it; tests pass a fake |

## Routing (core only)

The task, verify and routing modules make no Herdr/OpenCode calls. `routeEvent()` ignores any status but `idle`/`done`/`blocked` and panes of no open task; otherwise it maps the event to the most recently updated non-`done` task whose `worker` matches socket + pane. The Herdr plugin, hook and Lead wake are not built yet.

Invariants:
- Herdr status events carry no task id, so routing assigns an event to the newest open task on that socket + pane. A worker pane has at most one open (non-`done`) task; `transitionTask()` enforces this when a `worker` is assigned.
- `review → done` is the Lead's decision and deliberately not gated by the verdict line; the verdict line only gates the worker's settled completion.

## Deno tooling

- `deno <cmd> --help` is authoritative; check it before guessing a flag. Add dependencies with `deno add jsr:@std/<pkg>` (std only, no npm); read an API with `deno doc jsr:@std/<pkg>`.
- Grant scoped `--allow-*` permissions, never `-A`. More: [Deno for agents](https://deno.com/agents.md), [Deno skill](https://raw.githubusercontent.com/denoland/skills/main/skills/deno/SKILL.md) (ignore its npm/`package.json` advice).

## Herdr and OpenCode gotchas

- Herdr CLI prints results as JSON on stdout and errors as JSON on **stderr**. `herdr()` returns `null` for `*_not_found` and throws on any other error.
- Herdr 0.9.5 JSON lives under `.result`: `workspace list` → `workspaces[].{workspace_id,label}`, `tab list` → `tabs[].{tab_id,label}`, `pane list` → `panes[].{pane_id,tab_id}`, `agent get` → `agent.{agent,pane_id,agent_session.value}`. Tab and pane ids carry the workspace prefix (`wC:t1`, `wC:p1`).
- Herdr agent names: lowercase letter first, `[a-z0-9_-]`, max 32 chars. The Lead is named `lead-<workspace_id>`.
- Herdr workspace ids increase within a server's lifetime (a closed `w1` is not reused). [Unverified] whether ids stay unique across a server restart.
- OpenCode 2 TUI has no `--model` flag. The Lead's model is set by creating the session first (`opencode api post /api/session` with `agent: "lead"`, `model: {providerID, id}` and `location.directory`), then `herdr agent start <name> --kind opencode --pane <p> -- --session <sid> <dir>`.
- `opencode api` handles service discovery and auth; raw HTTP to the service is 401.
- `opencode api get "/api/session?directory=<path>"` returns `{data: […]}` newest first; the Lead session is the newest one with `agent: "lead"` and no `parentID`.

## `open` reuse logic

`openLead()` derives everything from Herdr and OpenCode; there is no workspace mapping file:
- Workspace = `herdr workspace list` entry whose `label` equals the project name; if none, create one with that label and rename its first tab `Lead`.
- Running Lead = `herdr agent get lead-<workspace_id>` reporting an `opencode` agent; reuse it and its pane.
- Otherwise the Lead pane is the first pane of the workspace's `Lead` tab (create that tab if missing). Resume the newest Lead session found for the project path via the OpenCode session list; only if none exists create a new session, then start `lead-<workspace_id>` on the Lead pane. The session follows the project, so it survives a closed workspace.

Known risk: renaming a project workspace label by hand makes `open` create a new workspace.

Name resolution for `open` lives in `pickProject()` (`src/cli.ts`, prompts and `project add` injected; tested in `src/cli_test.ts`) and `resolveProject()` (`src/project/identity.ts`).
