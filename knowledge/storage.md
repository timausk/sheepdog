---
type: reference
title: Storage
description: Config pointer, private data layout, file schemas, workspace mapping, task status and inbox.
---

# Storage

Public repo = code and defaults only. Everything machine- or user-specific lives in the private data directory.

## Config pointer

`${XDG_CONFIG_HOME:-~/.config}/sheepdog/config.jsonc`, overridable with `SHEEPDOG_CONFIG` (tests always use it). Written by `sheepdog setup`; read with `loadConfig()` in `src/project/config.ts`.

```jsonc
{
  "data_dir": "/abs/path/to/data",  // default <first project root>/sheepdog-data
  "project_roots": ["/abs/root"]    // setup sets the first entry; further roots are kept, not yet used
}
```

## Private data directory

A local git repo (`setup` runs `git init`, no remote). Default `<project root>/sheepdog-data` (`defaultDataDir(root)`), suggested by `setup` from the root just entered; deliberately visible because it is its own private repo. Any path can be chosen. Contents:

| Path | Content | Format |
|---|---|---|
| `knowledge/` | private cross-project knowledge | Markdown |
| `projects/<file>.jsonc` | one entry per project | JSONC |
| `tasks/<task-id>/` | task snapshots (`transitions/`), status copy (`status.json`) and artefacts (`impl.md`, …) | JSON/Markdown |
| `state/workspaces/<hash>.json` | Herdr workspace mapping, one file per (socket, project) | JSON |
| `state/workspaces.json` | step-2 mapping file; read, migrated on the next save | JSON |
| `state/inbox/<event-id>.json` | durable inbox of verified worker events | JSON |

Files are written atomically via a unique temp file + rename (`writeJson()` in `src/json.ts`), so concurrent writers of one file never share a temp file and the last rename wins; comments in hand-edited JSONC are lost on rewrite. `createJson()` writes only if the file is absent (hard link of a finished temp file): the idempotent primitive for the inbox, task transitions and the mapping migration.

## Project entry

`projects/<file>.jsonc`, file name = ID without leading `/`, every char outside `[A-Za-z0-9._-]` → `_` (`projectFile()`). Lookups always go by the `id` field, never the file name; a file-name clash with a different ID is refused.

```jsonc
{
  "id": "acme/shop/api",
  "path": "/abs/real/path",              // realpath of the registered directory
  "aliases": [],                         // edit by hand; used by `open`
  "checks": "just check",                // one command, the project owns the details
  "models": { "lead": "provider/model", "coder": "provider/model", "reviewer": "provider/model" },
  "tracker": null                        // not used yet
}
```

Read/write: `readProjects(dataDir)`, `saveProject(dataDir, project)`. Re-running `project add` on a registered path keeps the ID and aliases and offers the old values as defaults.

## Workspace mapping

`state/workspaces/<hash>.json`: one file per (Herdr server, project); `<hash>` = first 16 hex chars of SHA-256 of `"<socket_path>\n<project_id>"`. Per-entry files mean two writers (two `open` runs, later the hook) never drop each other's entry. Written by `sheepdog open`.

```json
{ "socket_path": "/…/herdr.sock", "workspace_id": "w3", "lead_pane_id": "w3:p1", "project_id": "acme/shop/api", "lead_session_id": "ses_…", "saved_at": "2026-12-19T14:00:00.000Z" }
```

- `lead_session_id`: the Lead's OpenCode session (`null` until first start). Refreshed from `herdr agent get <pane>` when the Lead is running.
- `saved_at`: set by every save, stripped on read (step-2 entries lack it and count as oldest).
- Reader: `readWorkspaces(dataDir)` in `src/herdr/state.ts`: per-entry files plus any entries of the step-2 list file `state/workspaces.json` not shadowed by a per-entry file. If several projects claim the same workspace on one socket, only the newest claim is returned (`saved_at`, tie → higher project ID); the others are hidden, not deleted. Sorted by socket, then project; nothing recorded → `[]`.
- Upsert: `saveWorkspace()` first migrates the step-2 file (each entry via `createJson()`, never over a newer file, then deletes the list file), then writes only its own entry. It never deletes other entries, so concurrent savers cannot remove each other; a hidden entry is overwritten when its project next saves.
- Route Herdr events by `socket_path` + pane id. Herdr plugins are global and pane ids repeat across Herdr sessions, so pane id alone is ambiguous.
- `socket_path` comes from `herdr status server` (honours `HERDR_SESSION` and `HERDR_SOCKET_PATH`); inside a hook it equals `$HERDR_SOCKET_PATH`.

## Task status

`tasks/<task-id>/transitions/<seq>.json` (6-digit zero-padded seq, one immutable full snapshot per transition) is the source of truth; the highest seq is the current state (`readTask()`). `tasks/<task-id>/status.json` is a copy of the latest snapshot for humans and tools; it lags only if a process dies between creating a snapshot and copying it, and catches up at the next transition. Task id `T-YYYYMMDD-HHMM-<name>` (local time, name `[a-z0-9-]`, `taskId()`). The task dir also holds the artefacts; `createTask()` claims the id by creating the dir (fails if it exists). Module `src/task/task.ts`.

```json
{
  "id": "T-20261219-1455-coder",
  "project_id": "acme/shop/api",
  "state": "coding",
  "marker": "DONE T-20261219-1455-coder 1a2b3c4d",
  "created_at": "2026-12-19T13:55:00.000Z",
  "updated_at": "2026-12-19T14:10:00.000Z",
  "last_transition": { "seq": 1, "from": "queued", "to": "coding", "at": "2026-12-19T14:10:00.000Z" },
  "worker": { "socket_path": "/…/herdr.sock", "pane_id": "w3:p2" }
}
```

- States and legal moves (`TRANSITIONS`): `queued → coding → checks → review → done`; `checks → coding` and `review → coding` for fix loops; any state but `done` → `blocked`; `blocked` → `queued`/`coding`/`checks`/`review`. `done` is terminal.
- `transitionTask()` rejects illegal moves with `{ ok: false, reason }` and writes nothing. It claims the next seq by creating its snapshot with `createJson()`; of concurrent calls from the same seq exactly one wins, the others get `ok: false`. No lock, so a crash leaves nothing to clean up. `seq` counts transitions; passing the `seq` an event was seen at makes stale or out-of-order events fail instead of moving the task. Transitions are script-owned, never inferred from agent status alone.
- `worker` is `null` until a transition sets it; it is the pane whose events the router attributes to the task.
- `marker`: random per task. Completion (`verifyCompletion()`, `src/task/verify.ts`) needs every `EXPECTED_ARTEFACTS` file (`impl.md`) and the marker in `impl.md`. `outcomeForWorkerSignal()`: settled (`idle`/`done`) without that → nothing; `blocked` or a dead worker → `blocked`, never complete.

## Inbox

`state/inbox/<event-id>.json`, one file per event, module `src/inbox/inbox.ts`. Only verified outcomes go in (`complete` or `blocked`), never raw Herdr statuses.

```json
{ "id": "msg_T_20261219_1455_coder_1_complete", "task_id": "T-20261219-1455-coder", "seq": 1, "kind": "complete",
  "socket_path": "/…/herdr.sock", "pane_id": "w3:p2", "agent_status": "done", "received_at": "…", "handled_at": null }
```

- `id` = `msg_` + task id + `seq` + kind, non-`[A-Za-z0-9_]` → `_` (`eventId()`); doubles as the idempotent OpenCode wake id. A new task phase (`seq`) gives a new id, so a second fix round is not swallowed.
- `appendEventOnce()` uses `createJson()`: a repeat of the same id is a no-op returning the stored event. `markHandled()` rewrites `handled_at` in place; the file stays, so a late duplicate still finds it. `listPending()` = `handled_at: null`, oldest first.
- Routing (`routeEvent()`, `src/inbox/route.ts`, pure): ignore any status but `idle`/`done`/`blocked`, every Lead pane (`lead_pane_id` of any mapping, same socket) and panes of no open task; otherwise record against the most recently updated non-`done` task whose `worker` matches socket + pane.
