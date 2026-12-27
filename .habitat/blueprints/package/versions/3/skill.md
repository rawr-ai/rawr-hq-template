---
name: habitat-package-frame
description: Publish reusable helpers and product calculations that callers evaluate with supplied inputs.
---

# Packages

Use a package for shared mechanics or a calculation that callers can use
independently. A calculation can own its product rules and defaults. Given
the same inputs and rule revision, it should produce the same result.

For example, a map package can export a terrain recipe that fixes stage
order and applies a rainfall threshold. A preview and an offline game can
each supply a seed and settings, evaluate the recipe and apply the result
through their own engine adapters.

Keep a calculation private to its service when it only implements that
service's operation. A preview computed from yesterday's permissions cannot
authorize a write today. The service checks the current caller and grants
before accepting the request and committing the change.

## Select the package

For both helpers and calculations under `packages/*`, set
`blueprint = "package"` and `blueprintVersion = 3` in `habitat.toml`.
To upgrade a version 2 package, change only `blueprintVersion` to `3`.

Keep `habitat.toml`, `package.json`, `project.json`, `src/` and `tsconfig.json`
at the root. Optional entries are `AGENTS.md`, `README.md` and `test/`.
Use a regular file for `README.md`. Select contract and semantics proofs
in the existing `[selections]` table.

Declare public entry points in `package.json` under `exports`. Keep private
implementation in `src/`. Moving a private helper requires no new selection.
Habitat checks the project structure and static source ownership.

Build each host through the public entry it uses. Check which implementation
and dependencies that entry resolves. For a calculation, replay a known input
at a fixed rule revision, then change an input that should change the result.
For example, test rainfall on both sides of the recipe's threshold. A structural
pass alone cannot establish portability or deterministic behavior.
