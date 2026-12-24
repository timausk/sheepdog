---
type: reference
title: Storage
description: Config pointer, XDG layout, project entry, worker folder and record.
---

# Storage

Public repo = code and defaults only. Config lives in the XDG config directory; machine state lives in the XDG state directory. Secrets never go into Sheepdog config.

## Layout

| Path | Content | Format |
|---|---|---|
| `${XDG_CONFIG_HOME:-~/.config}/sheepdog/config.jsonc` | `project_roots` (the first root names projects) | JSONC |
| `<config dir>/projects/<file>.jsonc` | one entry per project | JSONC |
| `<state dir>/tasks/<worker-id>/` | `worker.json`, `brief.md`, follow-ups `brief-<round>.md`, `report.md`, earlier reports `report-<round>.md`, a Reviewer's `diff.patch` | JSON/Markdown |
| `<state dir>/tasks/draft-<topic>.md` | the Lead's draft, until `start` or `send` moves it | Markdown |
| `<state dir>/hook.log` | wakes, failed wakes and errors, one JSON line each | JSONL |

The state dir is fixed at `~/.local/state/sheepdog/` (the agent permissions in `agents/` and `opencode.json` name this exact path); only the config file and the project entries next to it move with `SHEEPDOG_CONFIG`. Tests set it and `HOME` to temp dirs. `setup` creates the projects directory and the `tasks` directory, no git repo, and (when missing) the agents link (see `knowledge/architecture.md`). `writeJson()` replaces a file atomically (unique temp file + rename, last writer wins); `hook.log` is only appended to, so a failed wake stays on record.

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

Re-running `project add` on a registered path keeps the id and name and offers the old values as defaults. `config` rewrites the file with one setting changed; comments in it are lost.

## Worker

The id is `T-<YYYYMMDD-HHMMSS>-<role>`; the Reviewer's edit permission in `agents/reviewer.md` relies on the `-reviewer` ending. The type of `worker.json` is `Worker` in `src/worker/worker.ts`. Folders with a `status.json` instead are tasks of an older version: never read, changed or deleted.

- `round` goes up with every `send`, even a failed one, because it is part of the wake id.
- `fix_rounds` goes up only when `report.md` said finished (`verdict: done`, `approve` or `changes`) at the time of the `send`.
- `lead_session_id` comes from `OPENCODE_SESSION_ID` at `start`; a `send` from another chat replaces it, one from outside OpenCode keeps it. `open` replaces it with the current Lead chat.
- After a failed `send`, the new round stands with its `brief-<round>.md` and without a `report.md`, as the prompt may still arrive late. The draft stays for a retry.
- `close` finds the tab only from the Herdr session the worker runs in; from another one it warns that the tab may still be open. It deletes the worker's folder last, even after that warning; if it fails, the folder stays with its record open, so `close` can be repeated.
