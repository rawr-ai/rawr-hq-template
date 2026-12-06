## Why

Operators need the ordered sync plan before changing a managed home. Two
marketplaces can register plugins with the same display name. Their native
lookup names can still compete for the same skill or MCP server.

## What Changes

- Add `habitat agent plugins sync --dry-run` for the governed current-main
  selection. Show conditional actions, verification, and deferred retirement.
- Keep the entire invocation behind one preflight. Compare qualified
  registrations and the runtime names observed for the target home.
- Report when a local catalog still points into the cache that a Codex
  uninstall would delete. Retain the existing source ownership requirements
  for execution.

## Capabilities

- Modified `agent-provider-deployment`.

## Impact

The agent-plugins command and Providers service share a preview result. The
native resource adds bounded, opt-in package and catalog observations for
Codex and Claude. Existing managed retirement retains its exact source guard.
