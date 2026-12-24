# Sheepdog

Orchestration for AI coding agents on [Herdr](https://github.com/herdrdev/herdr): one **Lead** per project delegates to a **Coder**, a fresh **Reviewer** checks every diff, and the Lead reports back; key decisions stay yours.

## Requirements

- [Deno](https://deno.com) 2
- [Herdr](https://herdr.dev) 0.9.5 or newer, with the OpenCode integration installed (`herdr integration status` shows `opencode: current`)
- [OpenCode](https://opencode.ai) 2
- Optional: [fzf](https://github.com/junegunn/fzf) for a searchable model picker; without it you get a numbered list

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
| `sheepdog project add <path>` | Register a directory and choose checks/models. Checks are optional; rerun it to add them later. |
| `sheepdog open [project]` | Open the workspace, start/resume the Lead, and re-post pending wakes; defaults to the project of the current folder. |
| `sheepdog models [project]` | Change the model of the Lead, Coder or Reviewer; defaults to the project of the current folder. |

Run `sheepdog open` inside Herdr (or with `HERDR_SESSION` set) so it targets the right Herdr server.

### Used by the Lead and Herdr

The Lead runs these; you rarely need them by hand.

| Command | What it does |
|---|---|
| `sheepdog start <project> coder\|reviewer <brief-file>` | Start a worker on the brief in its own tab. |
| `sheepdog send <worker> <file> [--ok]` | Send a follow-up to the same session; `--ok` allows a third fix round. |
| `sheepdog close <worker>` | Close the tab and permanently delete the OpenCode session and the worker's folder, including its reports. |
| `sheepdog hook` | Herdr entry point; wakes the Lead when a worker needs attention. |

## Where things live

- Config: `${XDG_CONFIG_HOME:-~/.config}/sheepdog/config.jsonc` (`project_roots`). `SHEEPDOG_CONFIG` overrides the path.
- Project entries: `projects/` next to the config file, one `.jsonc` per project.
- Machine state: `~/.local/state/sheepdog/`, with one folder per worker in `tasks/` until it is closed.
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
