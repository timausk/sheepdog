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
| `sheepdog setup` | Once per machine, safe to re-run. Asks for your project root, writes the config and creates the config/state directories, and checks Herdr and its OpenCode integration (reports problems, never installs or updates anything). |
| `sheepdog project add <path>` | Registers an existing directory as a project: asks for its checks command and a model per role (`lead`, `coder`, `reviewer`). Never writes into the project. |
| `sheepdog open <project>` | Opens or reuses the project's Herdr workspace (matched by the project name label). If no Lead is running there, it resumes the project's newest Lead OpenCode session, or starts a new one if none exists. `<project>` is the project name, its unique last segment, or a directory (unregistered ones offer `project add`). |

Run `sheepdog open` inside Herdr (or with `HERDR_SESSION` set) so it targets the right Herdr server.

## Where things live

- Config: `${XDG_CONFIG_HOME:-~/.config}/sheepdog/config.jsonc` (`project_roots`). `SHEEPDOG_CONFIG` overrides the path.
- Project entries: `projects/` next to the config file (`<config dir>/projects/`, one `.jsonc` per project).
- Machine state: `${XDG_STATE_HOME:-~/.local/state}/sheepdog/` (`tasks/` for task status and artefacts, `state/` for hook runtime files). `SHEEPDOG_STATE` overrides the path.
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
