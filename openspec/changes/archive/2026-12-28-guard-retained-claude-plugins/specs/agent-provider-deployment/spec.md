## MODIFIED Requirements

### Requirement: Native replacement precedes omitted-member cleanup

Codex and Antigravity MUST retire a stale managed member through the native
command, verify absence and install the selected member under each provider's
enablement rules. Claude MUST install only an absent selected member. An
exact member needs no content action, including on a ref-only change.
Enablement remains a separate decision.

A retained Claude member MUST keep its qualified user registration throughout
refresh. A change to selected files MUST NOT authorize uninstall, marketplace
removal or reconstruction of saved state. Only a qualified native update at
that scope may refresh the member. Preview and apply MUST block the group
before writes if scope, source, native support, distinct effective versions
or a safe destination cannot be established. Explain the reason and repair.
Identify the selector for a member-specific failure. Report a shared
inspection failure against the target. Preserve the prior-ref and exact
pin checks. Only an independently authorized omission permits retirement.
Every Claude retirement step MUST
disclose the risk of losing saved options, secrets and data on the last
uninstall, even when the preview observes no omitted selectors.

Before omitted-member cleanup, sync MUST verify selected registration and
complete file names, modes and bytes, including absence of deleted entries.
A Claude refresh MUST also verify the selected version. Fresh catalog or
list metadata alone MUST NOT substitute for the native refresh transition.
Canonical apply MUST publish no lifecycle receipt, evidence, export record, or
undo state on any provider, and MUST NEVER write any receipt, sidecar, or
provenance file inside installed plugin directories. For providers with native per-plugin marketplace provenance (`claude`, `codex`),
the provider adapter writes no persistent state outside native CLI commands
other than the provider-owned host-MCP ownership ledger
(`<home>/.habitat-host-mcp-ledger.json` outside installed plugin directories)
recording Habitat-managed user-scope HTTP MCP entries via exclusive sibling
`.habitat-host-mcp-ledger.json.tmp-<pid>-<time>-<uuid>` writes, with serialized
MCP mutations running a non-blocking housekeeping sweep in `<home>` that removes
dead-PID (or stale non-PID) `.habitat-host-mcp-ledger.json.tmp-*` files and
empty `.habitat-host-mcp-ledger.json.tmp-*` or legacy
`.habitat-host-mcp-ledger-<6chars>` directories while preserving live-PID temp
files and non-empty directories and skipping symlinks without following or
deleting them; for Antigravity, the sole permitted provider-owned paths under
`<geminiRoot>/config/` (never inside `<geminiRoot>/config/plugins/`) are
`<geminiRoot>/config/.habitat-plugin-ledger.json`,
`<geminiRoot>/config/.habitat-host-mcp-ledger.json`, and
`<geminiRoot>/config/marketplaces/<identity>/` (`marketplace.json` and
projected bundle trees at
`<geminiRoot>/config/marketplaces/<identity>/plugins/<name>/`), with transient
staging directories (`<geminiRoot>/config/marketplaces/.staging-*`) and atomic
ledger write temp files
(`<geminiRoot>/config/.habitat-plugin-ledger.json.tmp-*` and
`<geminiRoot>/config/.habitat-host-mcp-ledger.json.tmp-*`) permitted only as
crash-recoverable intermediates that are ignored by read-only inventory and
swept non-blockingly at serialized mutation start (preserving live-PID in-flight
entries and non-empty `.tmp-*` directories and skipping symlinks without
following or deleting them, while canonical `.habitat-host-mcp-ledger.json`
reads and writes fail closed as `Aliased` on any symlink and canonical
`.habitat-plugin-ledger.json` fails closed as `Aliased` on a live symlink while
treating a dangling symlink as absent and replacing the link entry with a
regular file via atomic rename without following it), as bounded under
"Verified native provenance bounds all retirement".

#### Scenario: An omission first appears after the marketplace changes
- **WHEN** a Claude plan permits retirement and preview observes no omissions
- **THEN** preview lists no observed selectors and warns about the last uninstall
- **AND** apply rechecks ownership and verifies the selected members before removing a newly observed omission

#### Scenario: Retained Claude registration survives refresh

- **WHEN** a selected installed Claude plugin changes and the update is qualified
- **THEN** the user registration survives the scoped update and verification precedes omitted-member cleanup

#### Scenario: Claude stages files during marketplace refresh

- **WHEN** the destination was absent immediately before this confirmed marketplace refresh and Claude stages it while retaining the old user registration
- **THEN** sync requires the same registration, selector and pinned source and checks the complete selected tree before issuing the scoped update
- **AND** a new attempt refuses an existing destination even when its bytes match

#### Scenario: Unsafe Claude refresh blocks the group

- **WHEN** a changed Claude member reuses its version or its update destination conflicts or cannot be verified
- **THEN** preview and apply refuse before any group write and identify the selector and a fresh-version or inspection repair

#### Scenario: Shared inspection fails before any member is checked

- **WHEN** the Claude update capability probe fails for a target with multiple changed plugins
- **THEN** preview and apply refuse the group before any write and explain how to restore update support
- **AND** neither response attributes the failure to an arbitrary member

#### Scenario: Other providers replace before cleanup

- **WHEN** Codex or Antigravity replaces a stale managed member
- **THEN** native retirement and verified absence precede reinstall and selected visibility precedes cleanup

#### Scenario: Visibility fails after a native command

- **WHEN** an install or update returns success but selected provider-visible state is stale or uncertain
- **THEN** cleanup stops, the result reports the exact confirmed prefix and any uncertain attempt, and retry starts from fresh inspection
