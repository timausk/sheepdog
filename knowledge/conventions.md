---
type: conventions
title: Conventions
description: Code style: the Deno style guide plus our own choices.
---

# Conventions

Follow the TypeScript part of the [Deno style guide](https://docs.deno.com/runtime/contributing/style_guide/) and the `deno fmt` / `deno lint` defaults. `deno task check` enforces formatting and lint; everything else is checked in review.

## Adopted from the Deno guide

- Filenames in `snake_case`. No `index.ts`; a folder that needs an entry point uses `mod.ts`.
- Tests: `foo_test.ts` next to `foo.ts`. Test names read as a sentence: `"pickProject() asks when the short name is ambiguous"`.
- Top-level functions use `function`; arrow functions only for closures.
- Exported functions take at most 2 required arguments; optional ones go into an options object.
- JSDoc on exported symbols and types: one or two lines that add what the name and signature cannot: why, a gotcha, or the contract (what it returns when absent, what it throws, side effects). Never restate the name. No section-marker comments (`// setup`, `// open`).
- Naming: `camelCase` functions and variables, `PascalCase` types, `UPPER_SNAKE_CASE` static top-level constants; acronyms as words (`HttpClient`, not `HTTPClient`).
- Error messages: sentence case, no trailing period, active voice, details after a colon: `Cannot read config "x": file not found`.
- `// deno-lint-ignore <rule>` only sparingly. `TODO(<name>)` or `TODO(#<issue>)`.

## Not adopted

Copyright headers and the `std`-only rules (browser compatibility, no external dependencies).

## Our choices

- Code is grouped by feature in `src/<feature>/` (e.g. `src/project/`, `src/herdr/`); only the entry point `src/cli.ts` and helpers shared by several features sit directly in `src/`. Tests stay next to their module.
- Every source file starts with a short comment saying what it is for; tests are excepted.
- Types and constants live in the module that owns them; no `types.ts`/`constants.ts` collections.
- Business logic reads as a list of named steps: the top-level function (e.g. a command) calls one well-named helper per step, so the flow is clear without reading the details. Helpers do one thing each; they need not be tiny, but no long tangled branches. Exported functions come first, private ones below.
- Use the standard library before writing a helper, but only where it behaves exactly the same (e.g. `exists()` from `@std/fs` returns `true` on a permission error, so it does not replace an "is a directory" check).
- A helper used in one file stays private, below the exported functions. A helper used in more than one file moves to a shared util file in `src/`, named by topic (`src/json.ts`, `src/fs.ts`), not one `utils.ts` grab-bag.
- Only `src/cli.ts` prints: results to stdout (`console.log`), problems to stderr (`console.error`). All other modules return values or throw.
- Formatting follows `deno fmt` with the overrides in `deno.json`.
- Types are imported in their own statement, never inline: `import type { Config } from "./config.ts";` next to `import { loadConfig } from "./config.ts";`, not `import { type Config, loadConfig }`. The `verbatim-module-syntax` lint rule enforces `import type` for type-only imports; the no-inline rule is checked in review.

## Knowledge files

`knowledge/` is an [OKF](https://github.com/open-knowledge-format/open-knowledge-format/blob/main/SPEC.md) v0.3 bundle. Each file has frontmatter with `type`, `title` and a one-line `description`, and is listed in `index.md`. No trust or provenance fields (`generated`, `verified`, `sources`). Record durable, non-obvious facts only; no task diaries.
