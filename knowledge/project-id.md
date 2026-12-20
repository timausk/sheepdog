---
type: decision
title: Project ID and name resolution
description: How a project ID and name are derived and how open resolves a short name.
---

# Project ID and name resolution

## ID and name (`src/project/identity.ts`)

1. Project ID = the real path of the registered directory (`Deno.realPath`). Git remotes are not parsed; moving a folder creates a new project.
2. Name = the path relative to the first entry of config `project_roots` (e.g. `acme/shop`); outside that root, the absolute path. Further roots are kept in the config but do not affect names. The name is the workspace label and derives the project file name (`projectFile(name)`).

## Name resolution for `open` (`resolveProject()` + `pickProject()`)

Order: exact name or path → unique last segment of the name → otherwise ask among the candidates. If nothing matches and the argument is a directory: open the project registered at its real path, or offer `project add`. There are no aliases.
