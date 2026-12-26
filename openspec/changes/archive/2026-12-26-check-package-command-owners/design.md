## Context

Habitat's app package installs a JavaScript launcher under `bin/`. Agent Bus registers an app's TypeScript launcher under `src/` from its private workspace root. The generated greeting host starts from `src/index.ts` and consumes a separate cold role declaration. These are different native layouts under one ownership rule.

## Goals / Non-Goals

Check the first file a first-party package offers as an installed command. Keep app versions independently selectable and allow package scripts, Nx targets and nested command metadata to keep their ordinary meanings.

This check does not certify what the launcher executes, infer production use from a script, parse build graphs or require an app to ship a command. The wider inventory must cover unclaimed packages outside the known project slots and follow imports across boundaries.

## Decisions

1. Use the repository package and packages at selected or reserved project roots. Include private packages. A fixture package elsewhere has no registration authority merely because it is named `package.json`. An app in a packaged slot still has to answer for its commands if its selection disappears.
2. Follow Bun's installation order. An explicit nonempty string or map (even an empty map) wins. For the directory fallback, inspect immediate files including extensionless ones. A directory registration can install several commands.
3. Use the nearest project boundary. An admitted SDK app at its permitted location owns its launcher or host source under `bin/` or `src/`. The shell already separates cold declarations, profiles, tests and generators. A local check, a path alone or an enclosing project above a nested owner cannot confer the app role. Registration chooses the exact file. This is a necessary ownership check, not positive proof of every interior file's purpose.
4. Reuse the full check's inventory and existing live directory observation. Check the canonical paths of the registering file and the command before relying on either. Never execute a command during admission. Keep the classifier pure and repository I/O in middleware.
5. Use the existing completed result and placement channel in both callers. Preserve individual rule outcomes, discovery and focused checks.

## Risks / Trade-offs

- A direct reference to generated output lacks source ownership on a clean checkout. Report that gap and offer an authored app launcher. A warm build alone cannot confer ownership.
- Native package managers can differ on mixed declarations. Recommend one form to authors. Use Bun's observed selection if both fields are present.
- An authored launcher could still import unowned code. Reachability and the wider support classification remain separate acceptance cases for HAB-190.
