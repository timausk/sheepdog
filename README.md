# Sheepdog

Orchestration for AI coding agents on [Herdr](https://github.com/herdrdev/herdr): one **Lead** per project delegates to a **Coder**, a fresh **Reviewer** checks every diff, and the Lead reports only what needs your attention.

## Requirements

- [Deno](https://deno.com) 2
- [Herdr](https://herdr.dev) 0.9.5 or newer, with the OpenCode integration installed (`herdr integration status` shows `opencode: current`)
- [OpenCode](https://opencode.ai) 2

## Install

Put `bin/sheepdog` on your `PATH`, e.g.:

```sh
ln -s "$PWD/bin/sheepdog" ~/.local/bin/sheepdog
```

## Commands

| Command | What it does |
|---|---|
| `sheepdog setup` | Once per machine, safe to re-run. Asks for your project root and the private data directory, creates the data directory as a local git repo, and checks Herdr and its OpenCode integration (reports problems, never installs or updates anything). |
| `sheepdog project add <path>` | Registers an existing directory as a project: asks for its checks command and a model per role (`lead`, `coder`, `reviewer`). Never writes into the project. |
| `sheepdog open <project>` | Opens or reuses the project's Herdr workspace. If no Lead is running there, it resumes the project's previous Lead OpenCode session, or starts a new one if that session no longer exists. `<project>` is the full project ID, its last segment, an alias, or a directory (unregistered ones offer `project add`). |

Run `sheepdog open` inside Herdr (or with `HERDR_SESSION` set) so it targets the right Herdr server.

## Where things live

- Config: `${XDG_CONFIG_HOME:-~/.config}/sheepdog/config.jsonc` (`data_dir`, `project_roots`). `SHEEPDOG_CONFIG` overrides the path.
- Private data (its own private git repo; default `<project root>/sheepdog-data`, chosen in `setup`): `knowledge/`, `projects/` (one `.jsonc` per project), `tasks/`, `state/`. Personal and project-specific data lives only there, never in the public Sheepdog repo.
- Secrets never go into Sheepdog config; they stay in OpenCode auth, environment variables or the keychain.

## Development

```sh
deno task check   # format check, lint, type check, tests
```

Enable the pre-commit hook once after cloning; it runs `deno task check` before every commit:

```sh
git config core.hooksPath .githooks
```

## Licence

[MIT](LICENSE)
