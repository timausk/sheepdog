---
type: reference
title: Storage
description: Config pointer, XDG layout, project entry, task status, task clean-up, verdict line and wake ids.
---

# Storage

Public repo = code and defaults only. Config lives in the XDG config directory; machine state lives in the XDG state directory. Secrets never go into Sheepdog config.

## Layout

| Path | Content | Format |
|---|---|---|
| `${XDG_CONFIG_HOME:-~/.config}/sheepdog/config.jsonc` | `project_roots` (the first root names projects) | JSONC |
| `<config dir>/projects/<file>.jsonc` | one entry per project | JSONC |
| `<state dir>/tasks/<task-id>/` | `status.json` and artefacts (`brief.md`, `summary.md`, `impl.md`, `impl-<n>.md`, `fix-<n>.md`, `checks.log`, `diff.patch`, `review-<round>.md`) | JSON/Markdown |
| `<state dir>/tasks/draft-<timestamp>.md` | the Lead's draft of a brief, outside the task dir | Markdown |
| `<state dir>/hook.log` | routed task outcomes, failed wakes and errors, one JSON line each | JSONL |

The state dir is fixed at `~/.local/state/sheepdog/` (the agent permissions in `agents/` and `opencode.json` name this exact path); only the config file and the project entries next to it move with `SHEEPDOG_CONFIG`. Tests set it and `HOME` to temp dirs. `setup` creates the projects directory and the task directory, no git repo, and (when missing) the agents link: this checkout's `agents/` into `~/.config/opencode/agents/sheepdog` (or under `$XDG_CONFIG_HOME` if set). `writeJson()` replaces a file atomically (unique temp file + rename, last writer wins); `hook.log` is only appended to, so a failed wake stays on record.

## Project entry

The file name derives from the name: leading `/` stripped, every char outside `[A-Za-z0-9._-]` → `_`. Lookups go by `id`, never the file name, and a file-name clash with a different `id` is refused.

```jsonc
{
  "id": "/abs/real/path",                // realpath of the registered directory
  "name": "acme/shop",                   // relative to the first project root, else the absolute path
  "checks": "just check",                // one command, the project owns the details
  "models": { "lead": "provider/model", "coder": "provider/model", "reviewer": "provider/model" },
  "tracker": null                        // not used yet
}
```

Re-running `project add` on a registered path keeps the id and name and offers the old values as defaults.

## Task status

`tasks/<task-id>/status.json`, written by the Lead and by `task start` (single writer, no lock or snapshot history). `createTask()` claims an id by creating its directory; `task start` then writes `brief.md` next to it and moves the task to `coding` with the Coder's worker.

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

- States (`TRANSITIONS`): `queued → coding → checks → review → done`, `checks`/`review → coding` for fix loops, any state but `done` → `blocked`, and `blocked` back to any working state.
- Fix round (`task fix`): the Coder's `impl.md` becomes `impl-<round>.md` and the Lead copies the fix brief to `fix-<round+1>.md`, so the Coder's new `impl.md` is the only verdict file the hook reads.
- Completion: a settled worker completes on the last non-empty line of `impl.md` (`verdict: done` or `verdict: blocked <reason>`); in `review` it is `review-<round>.md` instead (`verdict: approve` or `verdict: changes`, both complete because the Lead reads the file). A review may carry optional `Knowledge: <fact>` lines before its verdict, as proposals for the clean-up task.

## Task clean-up

`task clean <id>` (done tasks only, needs `summary.md`) deletes `impl*.md`, `fix-<n>.md`, `checks.log`, `diff.patch` and the matching `tasks/draft-*.md`; it keeps `status.json`, `brief.md`, `summary.md`, `review-<n>.md`. `--closed` deletes the draft and the task dir. Safe to repeat.

## Wake ids

Wake ids are `msg_<task id>_r<round>_<state>_<outcome>`, with anything outside `[A-Za-z0-9_]` replaced by `_`; the state keeps the Coder's and the Reviewer's wakes of one round apart. OpenCode keeps the first message for an id, so a repeated hook is harmless; a second `blocked` in the same round is therefore never delivered, so step 5 either bumps `round` when the Lead re-engages a blocked worker or watches the worker directly.
