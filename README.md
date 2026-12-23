# Sheepdog

Orchestration for AI coding agents on [Herdr](https://github.com/herdrdev/herdr): one **Lead** per project delegates to a **Coder**, a fresh **Reviewer** checks every diff, and the Lead reports back; key decisions stay yours.

## Requirements

- [Deno](https://deno.com) 2
- [Herdr](https://herdr.dev) 0.9.5 or newer, with the OpenCode integration installed (`herdr integration status` shows `opencode: current`)
- [OpenCode](https://opencode.ai) 2

Recommended: these rules in the global OpenCode config (`~/.config/opencode/opencode.json`, V2 format), which apply to every agent. Without them, no popup appears before an agent discards work, and nothing blocks a push.

```jsonc
"policies": [
  { "action": "tool.use", "resource": "shell:git push *", "effect": "deny" },
  { "action": "tool.use", "resource": "shell:git reset --hard *", "effect": "deny" },
  { "action": "tool.use", "resource": "shell:git clean *", "effect": "deny" },
  { "action": "tool.use", "resource": "shell:sudo *", "effect": "deny" }
],
"permissions": [
  { "action": "shell", "resource": "git checkout -- *", "effect": "ask" },
  { "action": "shell", "resource": "git restore *", "effect": "ask" },
  { "action": "shell", "resource": "git stash drop *", "effect": "ask" },
  { "action": "shell", "resource": "git stash clear *", "effect": "ask" },
  { "action": "shell", "resource": "git branch -D *", "effect": "ask" }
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
| `sheepdog setup` | Configure Sheepdog and link its plugin and agents. |
| `sheepdog project add <path>` | Register a directory and choose checks/models. |
| `sheepdog open <project>` | Open the workspace, start/resume the Lead, and re-post pending wakes. |

Run `sheepdog open` inside Herdr (or with `HERDR_SESSION` set) so it targets the right Herdr server.

### Used by the Lead and Herdr

The Lead starts Coders and Herdr fires the hook; you rarely run these by hand.

| Command | What it does |
|---|---|
| `sheepdog task start <project> <brief-file>` | Move the brief into a new task and start a Coder. |
| `sheepdog checks <task-id>` | Run the project's checks. |
| `sheepdog review <task-id>` | Start a fresh Reviewer on the diff. |
| `sheepdog task fix <task-id> <fix-brief>` | Send the Coder a fix brief. |
| `sheepdog task done <task-id> [--no-review]` | Close an approved task and its worker tabs; `--no-review` closes one with green checks. |
| `sheepdog task clean <task-id> [--closed]` | Delete a done task's working files and, permanently, its workers' OpenCode sessions; `--closed` deletes the whole task. |
| `sheepdog hook` | Herdr entry point; wakes the Lead, never changes task state. |

## Where things live

- Config: `${XDG_CONFIG_HOME:-~/.config}/sheepdog/config.jsonc` (`project_roots`). `SHEEPDOG_CONFIG` overrides the path.
- Project entries: `projects/` next to the config file (`<config dir>/projects/`, one `.jsonc` per project).
- Machine state: `~/.local/state/sheepdog/` (`tasks/` for task status and artefacts, `hook.log` for hook history).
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
