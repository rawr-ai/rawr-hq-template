## Context

Claude caches Git plugins by version. Changing the ref alone may leave an exact plugin intact. Changing files at the same version can leave stale bytes. Rolling back to an earlier version can reuse a different cached tree even when the update command succeeds.

## Goals / Non-Goals

Keep user registrations across changes and make failures actionable before a grouped operation writes. Leave version allocation, distribution and intentional retirement authority with their existing owners. No settings migration, secret inspection or release history database.

## Decisions

1. Compare the selected manifest with native registration and the existing complete tree proof. Only missing members need an install. Keep explicit enablement independent.
2. Admit only a qualified user update from the same pinned Git source into a verifiably fresh destination. Refuse ambiguous inventory. Refuse a preexisting destination, including on retry. A confirmed marketplace refresh may stage the selected directory without activating the plugin. In that session alone, consume this observation once, rechecking the retained registration, pin and complete selected tree before native update. Leave obsolete native cache entries untouched. The provider owns filesystem observations and command arguments.
3. Use the same plan in preview and apply. Verify the updated registration and actual tree before continuing. An unobservable command remains uncertain. Reinspect after interruption.
4. Warn on every planned Claude retirement step. Sync checks omissions again after the marketplace changes, so an empty preview list cannot rule out removal. Keep other providers' rules.

## Risks / Trade-offs

Conservative admission can require a fresh release even if an old cached tree would have matched. A third party can still change native state during a command. Stop on observed drift. Synthetic fixtures can test a non-sensitive option and data marker but cannot establish preservation of every secret or undo an external edit.

## Migration Plan

No change is needed for an exact installation. For stale content, publish the intended files under a fresh paired plugin version, select the new immutable release and preview again. Reissue historical bytes under a fresh patch when rolling back. Keep existing tags intact.
