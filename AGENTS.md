# Sheepdog

Orchestration for AI coding agents on Herdr; see [README.md](README.md).

Run `deno task check` before calling work done.

After changing `agents/`, run "Reload configuration" in OpenCode: it does not notice changes behind a symlink.

## Knowledge

Read `knowledge/index.md` first; read `knowledge/conventions.md` before writing code.

When a change affects `knowledge/`, `README.md` or this file, update them in the same task; correct or delete before adding. Add to `knowledge/` only durable, non-obvious facts that the code or README does not already say (no task diaries); most tasks add none. Keep `index.md` in sync.

## Git

- Work on a feature branch off `trunk`; merge it by fast-forward.
- Conventional Commits with any standard type from `@commitlint/config-conventional`.
