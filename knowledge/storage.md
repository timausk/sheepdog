---
type: reference
title: Storage
description: Config pointer, private data layout, file schemas and the workspace mapping.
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
| `tasks/` | task artefacts (not used yet) | JSON/Markdown |
| `state/workspaces.json` | Herdr workspace mapping | JSON |

Files are written atomically (temp file + rename, `writeJson()` in `src/json.ts`); comments in hand-edited JSONC are lost on rewrite.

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

`state/workspaces.json`: a list, one entry per (Herdr server, project). Written by `sheepdog open`.

```json
[{ "socket_path": "/…/herdr.sock", "workspace_id": "w3", "lead_pane_id": "w3:p1", "project_id": "acme/shop/api", "lead_session_id": "ses_…" }]
```

- `lead_session_id`: the Lead's OpenCode session (`null` until first start). Refreshed from `herdr agent get <pane>` when the Lead is running.

- Reader: `readWorkspaces(dataDir)` in `src/herdr/state.ts` (missing file → `[]`). Upsert: `saveWorkspace()`.
- Route Herdr events by `socket_path` + `workspace_id`/pane id. Herdr plugins are global and pane ids repeat across Herdr sessions, so pane id alone is ambiguous.
- `socket_path` comes from `herdr status server` (honours `HERDR_SESSION` and `HERDR_SOCKET_PATH`); inside a hook it equals `$HERDR_SOCKET_PATH`.
