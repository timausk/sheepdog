---
type: reference
title: Storage
description: Config pointer, XDG layout, project entries, task status and verdict line.
---

# Storage

Public repo = code and defaults only. Config and project entries live in the XDG config directory; machine state lives in the XDG state directory. Secrets never go into Sheepdog config.

## Config pointer

`${XDG_CONFIG_HOME:-~/.config}/sheepdog/config.jsonc`, overridable with `SHEEPDOG_CONFIG` (tests always use it). Written by `sheepdog setup`; read with `loadConfig()` in `src/project/config.ts`.

```jsonc
{
  "project_roots": ["/abs/root"] // setup sets the first entry; further roots are kept
}
```

## Layout

| Path | Content | Format |
|---|---|---|
| `<config dir>/projects/<file>.jsonc` | one entry per project, next to the config file | JSONC |
| `${XDG_STATE_HOME:-~/.local/state}/sheepdog/tasks/<task-id>/` | task status (`status.json`) and artefacts (`impl.md`, …) | JSON/Markdown |
| `${XDG_STATE_HOME:-~/.local/state}/sheepdog/state/` | runtime files for the Herdr hook (none yet) | — |

The state directory is overridable with `SHEEPDOG_STATE` (tests always use it), analogous to `SHEEPDOG_CONFIG`. `setup` creates the projects directory and the state subdirectories but no git repo.

Files are written atomically via a unique temp file + rename (`writeJson()` in `src/json.ts`), so concurrent writers of one file never share a temp file and the last rename wins; comments in hand-edited JSONC are lost on rewrite.

## Project entry

`projects/<file>.jsonc`, file name derived from the project name: leading `/` stripped, every char outside `[A-Za-z0-9._-]` → `_` (`projectFile(name)`). Lookups always go by the `id` field, never the file name; a file-name clash with a different ID is refused.

```jsonc
{
  "id": "/abs/real/path",                // realpath of the registered directory, the project ID
  "name": "acme/shop",                   // relative to the first matching project root, else the absolute path
  "checks": "just check",                // one command, the project owns the details
  "models": { "lead": "provider/model", "coder": "provider/model", "reviewer": "provider/model" },
  "tracker": null                        // not used yet
}
```

Read/write: `readProjects()`, `saveProject(project)`. Re-running `project add` on a registered path keeps the ID and name and offers the old values as defaults.

## Task status

`tasks/<task-id>/status.json` is the single task state file, written atomically with `writeJson()` only by the Lead (single writer). Task id `T-YYYYMMDD-HHMM-<name>` (local time, name `[a-z0-9-]`, `taskId()`). The task dir also holds the artefacts; `createTask()` claims the id by creating the dir (fails if it exists). Module `src/task/task.ts`.

```json
{
  "id": "T-20261219-1455-coder",
  "project_id": "/abs/real/path",
  "state": "coding",
  "round": 1,
  "worker": { "socket_path": "/…/herdr.sock", "pane_id": "w3:p2" },
  "created_at": "2026-12-19T13:55:00.000Z",
  "updated_at": "2026-12-19T14:10:00.000Z"
}
```

- States and legal moves (`TRANSITIONS`): `queued → coding → checks → review → done`; `checks → coding` and `review → coding` for fix loops; any state but `done` → `blocked`; `blocked` → `queued`/`coding`/`checks`/`review`. `done` is terminal.
- `transitionTask()` rejects illegal moves with `{ ok: false, reason }` and writes nothing. There is no lock, CAS or snapshot history; the Lead is the single writer. Assigning a `worker` already used by another non-`done` task on the same socket + pane is refused (one open task per worker pane).
- `worker` is `null` until a transition sets it; it is the pane whose events the router attributes to the task. `round` starts at 1; the Lead bumps it for each fix round and renames the old `impl.md` to `impl-<n>.md`.
- Completion (`verifyCompletion()`, `src/task/verify.ts`) reads `impl.md`: its last non-empty line must be `verdict: done` or `verdict: blocked <reason>` (`parseVerdict()`). `outcomeForWorkerSignal()`: settled (`idle`/`done`) → `complete` on `verdict: done`, `blocked` on `verdict: blocked`, nothing otherwise; a Herdr `blocked` or dead worker → `blocked`, never complete.
