---
name: habitat-plugin-frame
description: Project existing service capability into one role and surface in a plugin package.
---

# Plugin projection packages

A plugin owns the caller-facing projection of existing service capability into
one role and surface. The service owns domain behavior. The app selects plugin
membership and runtime profiles, and the runtime acquires providers.

Select `plugin` version 2 in `habitat.toml`. At the project root, keep
`habitat.toml`, `package.json`, `project.json`, `src/`, and `tsconfig.json`.
`AGENTS.md` is the only optional root entry. Use the blueprint for the
specific role when the projection needs a role-specific source shape.
