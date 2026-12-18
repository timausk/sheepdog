---
type: decision
title: Project ID and name resolution
description: How a project ID is derived and how open resolves a short name.
---

# Project ID and name resolution

## ID rule (`locate()` + `assignId()` in `src/project/identity.ts`)

1. Directory is resolved with `realpath`.
2. Git repo with a remote (`origin`, else the first remote): remote path without host and `.git`, plus the repo-relative subdirectory (`git rev-parse --show-prefix`).
   `git@gitlab.com:acme/shop.git` + `api/` → `acme/shop/api`. `ssh://`, `https://`, scp-like and user/port forms all normalise the same (`parseRemote()`).
3. Not git, no remote, or an unparsable remote (local path, `file://`): the absolute real path. Moving it creates a new project.
4. Collision (same ID already registered for another path): if the other checkout's host differs → `<host>/<id>` for the new entry only. Same host, or the other path is gone → refused; remove the stale entry by hand. The existing entry is never renamed.
5. Git calls are read-only (`rev-parse`, `remote`, `remote get-url`); nothing is written into a registered repo.

## Name resolution for `open` (`resolveProject()`)

Order: full ID → unique last segment → unique alias → otherwise ask among the last-segment (or alias) candidates. If nothing matches and the argument is a directory: open the project registered at that path, or offer `project add`.
