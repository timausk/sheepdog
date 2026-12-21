# Sheepdog

Orchestration for AI coding agents on [Herdr](https://github.com/herdrdev/herdr): one **Lead** per project delegates to a **Coder**, a fresh **Reviewer** checks every diff, and the Lead reports only what needs your attention.

## Requirements

- [Deno](https://deno.com) 2
- [Herdr](https://herdr.dev) 0.9.5 or newer, with the OpenCode integration installed (`herdr integration status` shows `opencode: current`)
- [OpenCode](https://opencode.ai) 2
- These hard-deny policies in the global OpenCode config (`~/.config/opencode/opencode.json`); the agent files rely on them:

```jsonc
"policies": [
  { "action": "tool.use", "resource": "shell:git push *", "effect": "deny" },
  { "action": "tool.use", "resource": "shell:git reset --hard *", "effect": "deny" },
  { "action": "tool.use", "resource": "shell:git clean *", "effect": "deny" },
  { "action": "tool.use", "resource": "shell:sudo *", "effect": "deny" }
]
```

## Install

Put `bin/sheepdog` on your `PATH`, e.g.:

```sh
ln -s "$PWD/bin/sheepdog" ~/.local/bin/sheepdog
```

Then run `sheepdog setup` once.

## Commands

| Command | What it does |
|---|---|
| `sheepdog setup` | Configure once; checks integrations, links the plugin and the agents (this checkout's `agents/` into OpenCode's agents folder, `~/.config/opencode/agents/sheepdog`, or under `$XDG_CONFIG_HOME` if set). |
| `sheepdog project add <path>` | Register a directory and choose checks/models. |
| `sheepdog open <project>` | Open the workspace, start/resume the Lead, and re-post pending wakes. |

Run `sheepdog open` inside Herdr (or with `HERDR_SESSION` set) so it targets the right Herdr server.

### Used by the Lead and Herdr

The Lead starts Coders and Herdr fires the hook; you rarely run these by hand.

| Command | What it does |
|---|---|
| `sheepdog task start <project> <brief-file>` | Create a task and start a Coder on the brief in the project workspace. |
| `sheepdog checks <task-id>` | Run the project's checks for a `coding` task, log to `<task dir>/checks.log`, then `coding` → `checks`. |
| `sheepdog review <task-id>` | Start a fresh Reviewer tab on the task's diff (`<task dir>/diff.patch`), then `checks` → `review`. |
| `sheepdog task fix <task-id> <fix-brief>` | Re-engage the task's own Coder on a fix round (`<task dir>/fix-<round>.md`), then back to `coding` with the next round. |
| `sheepdog task done <task-id>` | Close a reviewed task after an `approve`, `review` → `done`. |
| `sheepdog task clean <task-id> [--closed]` | Remove a `done` task's working files (needs `summary.md`), keeping `status.json`, `brief.md`, `summary.md` and the reviews; `--closed` removes the whole task directory. |
| `sheepdog hook` | Herdr entry point; wakes the Lead, never changes task state. |

## Where things live

- Config: `${XDG_CONFIG_HOME:-~/.config}/sheepdog/config.jsonc` (`project_roots`). `SHEEPDOG_CONFIG` overrides the path.
- Project entries: `projects/` next to the config file (`<config dir>/projects/`, one `.jsonc` per project).
- Machine state: `~/.local/state/sheepdog/` (`tasks/` for task status and artefacts, `state/` for hook runtime files).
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
