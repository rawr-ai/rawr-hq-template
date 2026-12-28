## Why

A change to one selected Claude plugin currently triggers uninstall and install. Removing its last registration can erase user choices and persistent data. A successful native update can also leave stale files when a version identifies different content.

## What Changes

- Separate refresh of a retained Claude registration from deliberate retirement of an omitted member.
- Use the same preflight for preview and apply. Block the group when the native update cannot be shown safe and explain how to repair the selected release.
- Require positive evidence from the selected files and native registration before cleanup. Keep other providers' replacement behavior.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `agent-provider-deployment` preserves retained Claude registration and guards omitted-member cleanup.

## Impact

HAB-249 affects the existing native provider, lifecycle sync and disposable tests, grouped preview and operator guidance. Marketplace owns version allocation. Habitat consumes the existing Git selection. No new release record, home metadata or operator switch is needed.
