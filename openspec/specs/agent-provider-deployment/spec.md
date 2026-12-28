# agent-provider-deployment Specification

## Purpose
Define live-native observation and target-scoped reconciliation for Codex,
Claude, and Antigravity homes, including deterministic bundle projection for
providers that require native single-manifest layout, collision safety, partial
outcomes, retry, and idempotence.
## Requirements
### Requirement: Live provider truth is read for every operation

Each selected provider home MUST be inventoried through its native adapter on
every status, test, and sync operation. Inventory MUST include native plugin
identity, enablement/configuration, provider-visible selected files, relevant
marketplace/source identity, and the provider home's host-MCP ownership ledger
(`<home>/.habitat-host-mcp-ledger.json` on `claude` and `codex`, or
`<geminiRoot>/config/.habitat-host-mcp-ledger.json` on `antigravity`, always
outside installed plugin directories) plus user-scope MCP server entries in the
explicit provider home (offline TOML inspection of `<CODEX_HOME>/config.toml`
`[mcp_servers]` in `CODEX_HOME`; offline JSON inspection of Claude's active
user-scope config — prioritizing a non-empty legacy `<home>/.config.json` before
`<HOME>/.claude.json` when `home` matches `realPath(<hostUserHome>/.claude)`
without `CLAUDE_CONFIG_DIR` explicitly resolving to `home`, or
`<CLAUDE_CONFIG_DIR>/.claude.json` otherwise; and offline JSON inspection of
Antigravity's `<geminiRoot>/config/mcp_config.json` `mcpServers` — whenever
desired host MCP servers or relevant ledger-recorded managed MCP servers apply).
Where a provider consumes a deterministic provider-native bundle projection of
the curated release payload rather than multi-provider `.claude-plugin/` and
`.codex-plugin/` directories directly, both staging and selected-file
verification MUST derive from the same pure projection function over the
selected Git objects, including deterministic translation of Claude subagent
`tools` grants (expanding omitted `tools` into the explicit native tool
allowlist without subagent-spawning escalation, plus `subagent: true` and
`mainAgent: false`) and headless-safe remote HTTPS `http`-transport MCP
configuration (requiring strict canonical `https://` URLs with no whitespace or
backslashes, expanding non-empty `${VAR:-default}` defaults while omitting
non-`http` transports, loopback or malformed/authority-empty endpoints, invalid
server or header entries, and servers with unresolved `${VAR}` placeholders that
would block headless enablement, and reporting each omitted MCP server with its
bounded name and reason as a non-blocking target fact). Any source subagent
`disallowedTools` or `disallowed-tools` entries (including scoped `Name(...)`
denials) MUST be mapped fail-closed to their native tool identifiers and
aliases—with `Read` subtracting both `read_file` and `view_file`—and subtracted
from the declared or default `tools` set without emitting `disallowedTools` or
`disallowed-tools` keys. Native observation MUST win over any prior evidence,
cache, or test record. Canonical status and sync MUST NOT read or write any
receipt, sidecar, or lifecycle-specific provenance file inside an installed
plugin directory.

#### Scenario: Recorded and live state disagree
- **WHEN** prior evidence or cache claims convergence but native state is missing,
  changed, disabled, or provenance-mismatched
- **THEN** the target is classified from live truth without unrelated repair

#### Scenario: Manually added native state is observed
- **WHEN** unmanaged native state appears after the last operation
- **THEN** inventory reports and preserves it unless it blocks an exact desired
  identity

#### Scenario: Git-source staging and verification derive from one projection
- **WHEN** a single-manifest provider stages a Git marketplace at a selected
  repository URL and installs a curated plugin
- **THEN** the staged bundle, installed files, and lifecycle verification
  manifest agree byte-for-byte on the projected `plugin.json` repository URL,
  translated subagent `tools`, and remote HTTPS MCP configuration

### Requirement: Planning is target-scoped and read-only

The `providers` module of the one agent-plugin lifecycle service MUST
canonicalize explicit provider homes and produce an independent deterministic
plan for each target. Canonical planning MUST use only the
governance-resolved selection, verified release model, observed capabilities,
and live native inventory/provenance (including managed user-scope MCP records
reported from `<home>/.habitat-host-mcp-ledger.json` on `claude` and `codex` or
`<geminiRoot>/config/.habitat-host-mcp-ledger.json` on `antigravity`, always
outside plugin directories). It MUST perform no mutation and MUST NOT read or write
plugin-embedded receipts, sidecars, evidence, export, undo, hosted-governance,
promotion, Oclif-extension, or app/runtime state.

#### Scenario: Same desired state yields independent plans

- **WHEN** home A is converged and home B lacks one selected plugin
- **THEN** A plans only verification and B plans only its target-local native
  changes

#### Scenario: Ambiguous native provenance blocks cleanup

- **WHEN** an occupied identity is not associated by the provider with the
  exact managed marketplace and source in the same explicit home
- **THEN** planning preserves it and blocks the conflicting target

### Requirement: Desired-state mode limits convergence authority

Canonical convergence MUST require exactly one valid reviewed current-main
selection and MUST be the only mode that retires omitted managed members.
Targeted and complete tests MUST use explicit disposable homes, MUST preserve
omitted members, and MUST NOT authorize channel selection or canonical
convergence.

#### Scenario: Noncanonical test omits an existing member
- **WHEN** a targeted or complete test excludes a member already in its explicit
  disposable home
- **THEN** the member remains unchanged and no channel claim is made

#### Scenario: Canonical selection is invalid
- **WHEN** canonical deployment lacks a valid selection, verified complete set,
  or declared provider-visible files
- **THEN** every target is `Blocked` with a selection issue before native mutation

### Requirement: Repeated convergence is read-only

A converged repeat MUST re-read its desired selection, selected native content,
capabilities, live native inventory, and provider-visible state. It MUST perform
zero lifecycle-owned writes and dispatch zero native mutating commands. It MUST
NOT publish or update a receipt, sidecar, evidence artifact, cache, export
record, undo state, or projection. Provider-native observation residue produced
by those reads remains outside lifecycle-owned state.

#### Scenario: Second canonical sync makes no changes
- **WHEN** canonical sync repeats with unchanged desired and live state
- **THEN** it returns `Converged` after positive reads with every lifecycle
  write and native mutating-command counter at zero

### Requirement: Multi-home results preserve partial truth and isolation

Multiple explicit targets MUST be processed in canonical order and reported
independently. Canonical status MUST return terminal classification and issues;
canonical sync MUST add only the exact confirmed native applied prefix,
uncertainty, and terminal verification. One target MUST NOT authorize or
falsify another, and partial success MUST remain non-success without claiming
rollback.

#### Scenario: Home A verifies and home B fails
- **WHEN** A completes and B fails capability, native mutation, visibility, or
  cleanup
- **THEN** A remains truthfully verified and B reports its exact applied prefix
  and uncertainty under a non-success operation result

### Requirement: Outcomes report every observable phase truthfully

Public deployment results MUST report terminal status, exact confirmed native
mutations, uncertainty, bounded issues, and inline verification facts. They
MUST NOT require or expose internal plan steps, action objects,
projection payloads, receipt transitions, or event histories. No operation may
claim rollback or success that live observation did not verify.

#### Scenario: Failure follows partial application
- **WHEN** a native command fails after one or more confirmed mutations
- **THEN** the result reports the exact confirmed prefix and uncertainty, and a
  retry begins by re-reading live state

### Requirement: Status is disjoint, target-scoped, and non-mutating

Canonical status MUST join the reviewed selection, derived release model,
capability compatibility, and live native inventory to return exactly one
primary classification per explicit target: `Converged`, `Drifted`, `Blocked`,
or `Failed`. Exact bounded issues MUST distinguish selection refusal, ownership
collision, incompatible capability, and observation failure. It MUST NOT repair
provider, Oclif, repository, export, app, evidence, cache, or other state.

#### Scenario: External Oclif state drifts

- **WHEN** canonical status runs while unrelated Oclif extension state differs
- **THEN** lifecycle classification remains unchanged and Oclif state is
  neither read nor repaired

#### Scenario: Newer unselected content exists

- **WHEN** Marketplace main contains content newer than the reviewed selection
- **THEN** status evaluates only the selected release set and infers no pending
  promotion

### Requirement: Native state does not depend on mutable checkout bytes

Provider-native input MUST derive from exact selected Git objects. Canonical
mutation MUST use a provider-native Git marketplace source at the selected
immutable Marketplace revision, and the provider MUST own its resulting
snapshot inside the explicit native home. A local content workspace remains
only a Git object locator and MUST NOT become package, provider, cache, or
next-invocation identity. Local marketplace paths are test-only and MUST share
the bounded lifetime of their caller-owned disposable root. Each live call MUST
have exclusive use of that root; sequential calls MAY reuse it after
settlement, but concurrent calls MUST use distinct roots. The service MAY
converge only its reserved direct child and MUST NOT infer deletion authority
over the caller-owned disposable parent or provider home. The content checkout,
reserved marketplace child, and every provider home MUST be pairwise disjoint;
equal, ancestor, and descendant relationships MUST be refused before source or
native work. The checkout remains a versioned-content and inspection input,
not controller/provider identity or a repository/symlink synchronization
channel.

#### Scenario: Mutable worktree differs from selected objects

- **WHEN** worktree bytes differ from the reviewed selected commit and tree
- **THEN** status or sync reads only the exact selected Git objects or returns
  `Blocked` with a selection issue
- **AND** it never substitutes mutable worktree bytes or a retained local copy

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

### Requirement: Verified native provenance bounds all retirement

Canonical retirement MUST affect only live native selectors that the provider
associates with the exact managed marketplace and source in the same explicit
home, and only user-scope HTTP MCP entries recorded in that home's host-MCP
ownership ledger (`<home>/.habitat-host-mcp-ledger.json` on `claude` and
`codex`, or `<geminiRoot>/config/.habitat-host-mcp-ledger.json` on
`antigravity`, always outside installed plugin directories) and matching the
live HTTP URL. Where the provider CLI natively tracks per-plugin
marketplace provenance (`claude`, `codex`), that native marketplace association
is the sole positive installed-ownership fact; no receipt, sidecar, or
self-embedded lifecycle attestation may replace it. Where the provider CLI
exposes only a flat local-install namespace with no native per-plugin
marketplace provenance (`antigravity`), the provider establishes same-home
marketplace and source association through its bounded provider-owned state
under `<geminiRoot>/config/` outside
`<geminiRoot>/config/plugins/`—`<geminiRoot>/config/.habitat-plugin-ledger.json`
(binding installed plugin names and accepted whole-tree SHA-256 digests to
marketplace identity) and `<geminiRoot>/config/marketplaces/<identity>/`
(`marketplace.json` recording that staged marketplace's repository URL,
revision, and projected plugin set, plus projected bundle trees at
`<geminiRoot>/config/marketplaces/<identity>/plugins/<name>/`)—paired with live
whole-tree SHA-256 verification, as specified below. Names, paths, byte
similarity, repository URLs inside manifests, another home's record, export
state, or the channel record alone MUST NOT prove installed ownership. Unmanaged
and ambiguous collisions MUST be preserved and block before mutation.

For a Git marketplace, the native association MUST include the exact marketplace
identity and canonical repository URL. A provider-reported revision MUST equal
the unqualified release tag projected from the verified current-main
`sourceRef`; the selected commit and tree remain the exact content authority.
Before approved-home settlement is authorized, the governed operational gate
MUST verify that the selected tag belongs to a published release and that the
repository owner enforces release immutability. This external precondition is
settlement evidence; the lifecycle operation MUST NOT infer, persist, or replay
it as another channel authority.
Immediately before a native mutation, the lifecycle operation MUST reobserve
that remote tag and refuse mutation unless it still resolves to the selected
commit and tree. The native provider MAY then use the tag as its cloneable selector and
MUST still verify selected member files from live installed state.
When the provider does not expose a revision, the same-home repository
association MAY establish marketplace ownership only while the selected members
are independently verified from their declared files before omitted-member
retirement. An absent revision never excuses a conflicting URL, ambiguous
marketplace observation, or selected-file mismatch.
When a provider's native plugin inventory records only a generic local-install
source (such as Antigravity's `source: "antigravity"`) without per-plugin
marketplace provenance, the provider MUST restrict its provider-owned persistent
state under `<geminiRoot>/config/` (outside `<geminiRoot>/config/plugins/`) to
`<geminiRoot>/config/.habitat-plugin-ledger.json`,
`<geminiRoot>/config/.habitat-host-mcp-ledger.json`, and
`<geminiRoot>/config/marketplaces/<identity>/` (`marketplace.json` and projected
bundle trees at `<geminiRoot>/config/marketplaces/<identity>/plugins/<name>/`),
with transient staging directories (`<geminiRoot>/config/marketplaces/.staging-*`)
and atomic ledger write temp files
(`<geminiRoot>/config/.habitat-plugin-ledger.json.tmp-*` and
`<geminiRoot>/config/.habitat-host-mcp-ledger.json.tmp-*`) acting only as
crash-recoverable intermediates that read-only inventory ignores and serialized
provider mutations sweep non-blockingly at start (preserving live-PID in-flight
entries and non-empty `.tmp-*` directories and skipping symlinks without
following or deleting them, while canonical `.habitat-host-mcp-ledger.json`
reads and writes fail closed as `Aliased` on any symlink and canonical
`.habitat-plugin-ledger.json` fails closed as `Aliased` on a live symlink while
treating a dangling symlink as absent and replacing the link entry with a
regular file via atomic rename without following it). The provider MUST write the
pending ledger entry before native plugin installation so interrupted installs
cannot strand ownership, and MUST attribute marketplace ownership only while the
canonical SHA-256 digest of all regular files in the live installed plugin
directory (ignoring top-level `.in_use` runtime markers) matches an accepted
whole-tree digest recorded in that provider-owned ledger. A same-name foreign or
locally modified install whose live whole-tree digest is unrecorded or
mismatched MUST be classified as foreign (`PluginCollision`) when desired and
preserved untouched when omitted, while recorded plugins MUST retain their
marketplace association across catalog re-staging that drops a member or across
a failed marketplace refresh following marketplace removal.

#### Scenario: Immutable-release admission remains external
- **WHEN** approved-home sync is authorized for a selected Git tag
- **THEN** operator evidence verifies the published immutable release before
  invocation
- **AND** the lifecycle operation reobserves the exact tag commit and tree
  without creating another release or channel record

#### Scenario: Proven omitted member retires
- **WHEN** the reviewed complete set omits a live selector associated with the
  exact same-home managed marketplace and source
- **THEN** only that member retires after the selected set is visible

#### Scenario: Provider-owned ledger and whole-tree digest preserve ownership across failed refresh and omitted retirement
- **WHEN** a flat-namespace provider removes its staged marketplace before a
  failed marketplace refresh or re-stages a newer catalog that omits a
  previously installed member
- **THEN** inventory attributes recorded plugins whose live whole-tree SHA-256
  still matches the provider-owned ledger to the managed marketplace so recovery
  avoids false collisions and canonical sync retires the dropped member cleanly

#### Scenario: Unrecorded or modified same-name flat-namespace install is treated as foreign
- **WHEN** a flat-namespace provider observes an unrecorded same-name install
  (even with a matching manifest repository URL) or an install whose inner skill
  or manifest files differ from the provider-owned ledger's whole-tree SHA-256
- **THEN** inventory classifies the plugin as foreign, blocking desired targets
  with `PluginCollision` and preserving omitted foreign plugins untouched

#### Scenario: Unmanaged collision is preserved
- **WHEN** a foreign marketplace, standalone skill, or native plugin occupies a
  planned identity
- **THEN** it remains unchanged and the target is `Blocked` with an exact
  marketplace or plugin collision issue

### Requirement: Canonical handlers consume one resolved selection

Canonical sync and status MUST consume one governance-resolved
`CanonicalChannelSelection`. Provider code MUST NOT parse raw current-main bytes
or own another channel DTO. Provider planning MUST derive and verify the complete
release set and declared provider-visible files from the selected Git objects before
native mutation.

#### Scenario: Selected content cannot be derived exactly
- **WHEN** a selected Git object is absent or tampered, or derived release state
  does not bind the selected repository, commit, tree, and release-input digest
- **THEN** the target is `Blocked` with a selection issue and zero native mutation

### Requirement: Persistent active visibility is an operational oracle

The Codex adapter MUST execute the provider-native refresh transition for a stale
same-ID release. Fresh native inventory MUST NOT be represented as evidence that
an already-running Desktop task reloaded its catalog. Approved-home settlement
MUST return that bounded observation for the operator or external settlement
record without writing lifecycle state or adding app/runtime composition.

#### Scenario: Fresh inspection passes but persistent task is stale
- **WHEN** fresh inventory sees selected cognition bytes but the bounded
  persistent Desktop task still exposes the old catalog
- **THEN** active-task settlement remains unproven and no fresh-process result is
  relabeled as that observation

### Requirement: Host-scoped HTTP MCP servers converge through native user-scope configuration

Curated plugin `package.json` (`rawr.pluginContent.hostMcpServers`) MUST be the
sole source for host-scoped loopback HTTP MCP server declarations so native
Claude and Codex plugin loaders never double-register `<pluginRoot>/.mcp.json`
as `plugin:<plugin>:<server>`. When `package.json` is absent or
`rawr.pluginContent.hostMcpServers` is omitted, provider selection derives zero
host MCP servers for that plugin. When `rawr.pluginContent.hostMcpServers` is
present, it MUST be a JSON object mapping canonical server names matching
`^[a-z0-9][a-z0-9_-]*$` (`1`–`128` lowercase ASCII letters, digits, hyphens,
and underscores; dots are forbidden because native Claude rejects dotted MCP
names) to `{ "type": "http", "url": "<canonical loopback HTTP URL>" }` where
`url` uses `http://127.0.0.1:<port>/...`, `http://localhost:<port>/...`, or
`http://[::1]:<port>/...` with an explicit non-default port (`1`–`65535`,
excluding default HTTP port `80`) and without credentials, query, or fragment.
Provider selection MUST derive a deterministic `hostMcpServers` set (`name`,
canonical loopback HTTP `url`, `ownerPluginId`). Any invalid
`rawr.pluginContent.hostMcpServers` shape, non-`"http"` type, non-canonical or
dotted server name, non-loopback or portless/port-80 URL, duplicate server name
across selected plugins, or colliding MCP server name also declared in the same
plugin's `.mcp.json`, `.claude-plugin/plugin.json` (`mcpServers`), or
`.codex-plugin/plugin.json` (`mcpServers`) MUST be rejected before native
mutation with `DesiredContentInvalid`.

Provider inventory across all three providers (`claude`, `codex`, `antigravity`)
MUST read the explicit provider home's host-MCP ownership ledger
(`<home>/.habitat-host-mcp-ledger.json` on `claude` and `codex`, or
`<geminiRoot>/config/.habitat-host-mcp-ledger.json` on `antigravity`, always
outside plugin directories) as `managedMcpServers` and observe live user-scope
MCP server entries offline (TOML inspection of `<CODEX_HOME>/config.toml`
`[mcp_servers]` without invoking `codex mcp list` network probes, re-reading
once after a brief delay if a present `config.toml` is transiently `0` bytes;
JSON inspection of Claude's active user-scope config — reading a non-empty
legacy `<home>/.config.json` first and falling back when absent or `0` bytes to
`<HOME>/.claude.json` with `HOME=<hostUserHome>` and `CLAUDE_CONFIG_DIR` unset
strictly when the canonical Claude target home equals
`realPath(<hostUserHome>/.claude)` and `CLAUDE_CONFIG_DIR` does not explicitly
resolve to that home, or `<CLAUDE_CONFIG_DIR>/.claude.json` with
`CLAUDE_CONFIG_DIR=<home>` and inherited `HOME` otherwise — without invoking
`claude mcp list` live network health probes; in this split mode with a
symlinked `<hostUserHome>/.claude -> home`, plugin-file reads MUST rewrite only
the leading `<hostUserHome>/.claude` prefix of `installPath` to canonical
`home`, and only while `<hostUserHome>/.claude` still resolves via `realPath` to
`home` at read time, failing closed as `Aliased` on any other symlinked root or
interior symlink; and JSON inspection of Antigravity's
`<geminiRoot>/config/mcp_config.json` `mcpServers` without invoking
`agy mcp list` probes, re-reading once after a brief delay if a present
`mcp_config.json` is transiently `0` bytes or whitespace-only and treating a
persistently `0`-byte or whitespace-only `mcp_config.json` as absent). When Claude
MCP config observation or mutation runs while `CLAUDE_CODE_CUSTOM_OAUTH_URL` is
non-empty (untrimmed) in the environment, the provider MUST fail closed
(`InvalidInput`) rather than reading or writing an unsuffixed `.claude.json`
path; plugin-only operations that skip MCP observation continue unaffected.
Symlinked `.config.json`, `.claude.json`, `config.toml`, `mcp_config.json`, or
`.habitat-host-mcp-ledger.json` files MUST fail closed as `Aliased` when read.
When an operation neither selects `hostMcpServers` nor observes relevant
`managedMcpServers` in the host-MCP ownership ledger (any ledger entry under
`retireOmitted`, or a ledger entry owned by a selected member otherwise),
inventory MUST skip reading `.config.json`, `.claude.json`, `config.toml`, and
`mcp_config.json`; when read, malformed or oversized foreign MCP entries MUST
normalize permissively without failing unrelated inventory, and Antigravity
entries MUST derive enablement strictly from `disabled` (never `enabled`) and
normalize any entry containing a key outside `{"serverUrl", "url", "disabled",
"type"}` (including `oauth`, `authProviderType`, `disabledTools`,
`timeoutSeconds`, `headers`, `env`, `command`, `args`, or `enabled`),
non-`"http"` `type`, non-boolean `disabled`, or disagreeing `serverUrl` versus
`url` as non-`"http"` (`transport: "other"`) so user-customized or stdio entries
are never mistaken for bare Habitat HTTP entries. In disposable tests
(`disposableRoot`), a Claude target home whose resolved user-config path is not
contained within an isolated child directory under `disposableRoot` MUST be
refused before reading or mutating.

Managed versus foreign MCP ownership MUST derive strictly from the home's
host-MCP ownership ledger (`managedMcpServers`) matched against both `name` and
exact `url`: a live entry is Habitat-managed if and only if the ledger contains
`name` AND the live entry has `transport === "http"` and
`live.url === ledgerEntry.url` (never from `name` alone or whether
`ownerPluginId` happens to be installed). Unmanaged foreign MCP entries MUST be
preserved untouched: a pre-existing foreign HTTP entry matching the exact
desired loopback URL and not disabled MUST satisfy `mcp-configured` with zero
mutations and without ledger adoption so later plugin omission never deletes
it, while any foreign or user-repointed entry with a desired or stale-managed
`name` using a non-HTTP transport, a non-loopback URL, a URL differing from the
ledger record, or unmanaged disabled state MUST report `McpServerCollision` and
classify the target `Blocked` without mutating or removing user configuration.

Admitted host MCP mutations MUST execute through native provider commands
(`codex mcp add <name> --url <url>` and `codex mcp remove <name>` in
`CODEX_HOME`; `claude mcp add --scope user --transport http <name> <url>` and
`claude mcp remove --scope user <name>` with the target's resolved `HOME` /
`CLAUDE_CONFIG_DIR` environment; `agy mcp add --type http <name> <url>` and
`agy mcp remove <name>` in the isolated Antigravity environment). Adding a
server MUST refuse to overwrite an unmanaged live entry under the session lock
before writing the ledger or spawning native `mcp add` (essential on Antigravity
where native `agy mcp add` is an upsert), atomically upsert
`{ name, url, ownerPluginId }` into the home's host-MCP ownership ledger before
running native `mcp add`, and roll back that ledger change if native `mcp add`
fails and live observation confirms the server was not added (surfacing any
rollback write error in the returned failure detail); removing a server MUST
verify under the session lock that any present live entry still matches
`{ transport: "http", url: ledgerEntry.url }`, run native `mcp remove` first (or
skip straight to ledger pruning when the live entry is already absent), and
delete `name` from the host-MCP ownership ledger only after native absence is
confirmed. Owned URL drift, disabled state, or cross-plugin ownership transfer
MUST remove and re-add the entry, re-observing live inventory immediately after
each mutation and performing zero mutations on repeat convergence. Stale ledger
entries dropped or renamed by a selected plugin MUST retire on convergence, and
canonical `sync` MUST additionally retire any ledger entry whose `name` is
absent from the complete selected `hostMcpServers` set (provided any present
live entry still matches `ledgerEntry.url`), whereas noncanonical `test` MUST
preserve omitted plugins and their MCP entries.

#### Scenario: Selected plugin declares a loopback HTTP MCP server
- **WHEN** a selected plugin payload declares a valid loopback HTTP server in
  `package.json` `rawr.pluginContent.hostMcpServers` without a colliding plugin
  MCP manifest entry
- **THEN** selection derives the canonical `hostMcpServers` entry, `claude`,
  `codex`, and `antigravity` targets record ownership in their provider home's
  host-MCP ownership ledger (`<home>/.habitat-host-mcp-ledger.json` on `claude`
  and `codex`, `<geminiRoot>/config/.habitat-host-mcp-ledger.json` on
  `antigravity`), configure it in each explicit target home (including
  `<HOME>/.claude.json` when the Claude target is `<HOME>/.claude` and
  `<geminiRoot>/config/mcp_config.json` on Antigravity) via native MCP commands,
  and confirm `mcp-configured`, and a repeat operation returns `Converged` with
  zero mutations

#### Scenario: Invalid or duplicate host MCP declarations are rejected
- **WHEN** a selected plugin declares a malformed, non-`"http"`, portless/port-80,
  non-loopback, or manifest-colliding `rawr.pluginContent.hostMcpServers`
  entry, or two selected plugins declare the same host MCP server `name`
- **THEN** selection fails with `DesiredContentInvalid` and every target is
  `Blocked` before native mutation

#### Scenario: Foreign or non-HTTP MCP collision blocks without clobbering
- **WHEN** a provider home already contains an unmanaged MCP entry (absent from
  the home's host-MCP ownership ledger) with the same `name` using a non-HTTP
  transport, a non-loopback URL, a different URL, or disabled state — even if
  `ownerPluginId` is already installed — alongside unrelated foreign MCP
  entries
- **THEN** assessment reports `McpServerCollision` (`Blocked`), preserves all
  existing MCP entries untouched, and performs zero native mutations; whereas a
  pre-existing exact-URL foreign entry converges with zero mutations without
  ledger adoption and is preserved if the plugin is later omitted

#### Scenario: Ledger-owned drift, server rename, and omitted plugin retirement converge cleanly
- **WHEN** a ledger-owned host MCP entry changes URL, transfers to another
  selected plugin, is dropped or renamed by a still-selected plugin, or belongs
  to a plugin omitted from canonical `sync` (even after an interrupted plugin
  reinstall or cascading marketplace refresh)
- **THEN** owned drift removes and re-adds the updated loopback HTTP entry,
  dropped or omitted ledger-owned MCP entries are retired cleanly with
  `mcp-absent`, and unrelated foreign MCP entries remain preserved untouched

### Requirement: Sync can preview the admitted native plan

The governed current-main sync command MUST accept a dry-run option. Preview
MUST use the same governed selection, target admission policy, and ordered
planner as apply. Preview MUST observe each target once and revalidate the
selection and exact release tag before returning proposed changes. Apply MUST
repeat all-target preflight before issuing any convergence mutation. Preview
MUST issue no convergence commands and MUST separate proposed steps from
confirmed operations. Conditional commands, execution-time verification, and
retirement decided from post-refresh inventory MUST be represented as such.

Public preview MUST require the macOS write guard for Codex inventory and report
the target unavailable when the guard or guarded inventory cannot be obtained.
Preview MUST report Codex skill discovery separately from the managed plan.
Only fresh native evidence for the exact local home can establish a complete
discovery result. Missing or incomplete discovery can coexist with a managed
plan and confers no retirement authority.

#### Scenario: Governed source and targets admit work

- **WHEN** a dry run admits proposed changes and revalidates the selection
  and release tag
- **THEN** it returns the ordered plan with empty confirmed operations and
  issues no convergence commands

#### Scenario: Exact ownership or source preflight blocks

- **WHEN** a dry run detects a collision, stale source, or unavailable target
- **THEN** it returns the preflight outcome for every target and no planned
  commands

### Requirement: Native registration identity scopes collision assessment

Sync MUST preserve independent marketplace-qualified registrations in Codex
and Claude. Antigravity install admission MUST use the flat case-folded slot.
Replacement and retirement MUST retain exact marketplace source and
ownership checks.

Sync MUST block every target in an invocation when enabled registrations would
lose an unqualified skill or callable command lookup in the observed scope.
Status and disposable testing MUST share this admission assessment.
Diagnostics MUST name the runtime surface, lookup and competing selectors.
MCP precedence and other runtime shadows are observations. Required host
MCP, native install slot and source-ownership checks retain their existing
admission rules. Preview MUST identify incomplete runtime evidence and the
observed scope, including unresolved Codex skill overrides and provider-home
Claude enablement. Sync MUST preserve selected disabled Codex registrations
across refresh when the selected files and installed version establish that
preservation is possible. When that evidence is insufficient, sync MUST reject
the affected plan. Preview MUST report bounded Claude registration facts by
qualified selector, including observed scope, installation, enablement,
version and marketplace source, separately from runtime evidence and selected
source confirmation. A bounded structured fact MUST preserve the observed
unread selectors and the number of additional unread selectors independently
of the issue cap. When issues are capped, decisive failures and
blockers MUST take precedence and the response MUST report the omitted count.

#### Scenario: Codex independently registers two qualified plugins

- **WHEN** a Codex plugin from another marketplace shares a display name with
  the selected plugin and the observed runtime capabilities can coexist
- **THEN** the independent registration remains untouched and the shared
  display name alone does not block the selected registration

#### Scenario: A bare runtime name has two enabled owners

- **WHEN** two enabled Codex plugins would expose one bare skill name and
  no unresolved override affects the lookup, or two enabled Claude plugins
  would expose the same skill or callable slash name in the observed
  provider-home view
- **THEN** preflight identifies the lookup and both owners and proposes no
  executable steps for any target

#### Scenario: Enabled plugins declare one effective hook action

- **WHEN** two projected enabled owners declare the same event and the same
  supported matcher spelling, and bounded observation establishes the same
  context-independent invocation with a literal absolute executable path
  and literal arguments
- **THEN** preflight blocks every target and reports the duplicate enabled
  hook declaration and both selectors
- **AND** when trust and execution are unavailable, the evidence labels them
  unobserved

#### Scenario: A shared hook event has unresolved action identity

- **WHEN** the declarations differ by a wrapper, refer to package-local
  targets, use a shell command-string option or environment launcher, include
  a substitution-shaped argument, or have unreadable action evidence
- **THEN** preview reports the exact event, both selectors and the visibility
  gap

#### Scenario: A shared hook event has unresolved matcher equivalence

- **WHEN** two declarations for the same event have different matcher spellings,
  including an omitted matcher, `*`, or an empty string
- **THEN** preview reports unobserved matcher equivalence for both selectors
  and preserves each observed matcher spelling

#### Scenario: The Antigravity home lacks its required Gemini root

- **WHEN** a named target home lacks its Gemini root
- **THEN** preview describes the first admitted mutation's initialization
  and leaves the target home untouched
- **AND** applying the admitted plan initializes that root inside the first
  native mutation

#### Scenario: Antigravity's install identity is occupied

- **WHEN** an unmanaged Antigravity plugin occupies the selected flat
  case-folded install identity
- **THEN** preflight blocks and preserves the existing installation

### Requirement: Preview reports a local source at risk from uninstall

Preview MUST report the affected selector, source path, cache path, and observed
registration state when the native adapter verifies that a local Codex
marketplace references a source inside the installed plugin's qualified
uninstall cache. Sync MUST derive retirement authority from exact marketplace
ownership.

#### Scenario: A disabled import remains in a local catalog

- **WHEN** a foreign plugin is installed but disabled and its catalog source
  is beneath the cache Codex would remove
- **THEN** preview reports its installed-disabled state and the source at
  risk without proposing any mutation of that registration

#### Scenario: A local source remains without an installed inventory row

- **WHEN** the catalog still points within a plugin cache and native installed
  inventory does not report that qualified selector
- **THEN** preview reports the retained source and limits of registration
  evidence without claiming completed retirement

### Requirement: Preview names missing Codex catalog sources

Sync preview MUST report a `codex-local-catalog-sources-missing` verification
fact when a readable local Codex catalog still declares a cache-backed source
directory that the adapter observes missing. The fact MUST list up to 512
distinct, sorted `name@marketplace` selectors with their exact spelling.
`additionalCount` MUST count the observed missing sources omitted after the
list reaches 512. The fact MUST remain available independently of the issue
cap.

Catalog observation gaps cover whole catalogs that are missing, unreadable,
or malformed, and reads that hit catalog or source inspection limits. The
named fact and its count include only individually observed missing source
directories. The named fact belongs to sync dry-run output.

#### Scenario: A readable catalog declares both a missing and a readable source

- **WHEN** one cache-backed source directory is missing and another remains
  readable
- **THEN** preview names the missing source by its qualified selector and
  retains the readable sibling's evidence
- **AND** a later preview drops the selector when the catalog no longer
  declares that row or the source directory resolves

### Requirement: Status and sync converge explicit SSH locations under one selection

Status and sync MUST support explicit SSH target locations. Each location names
a destination, an optional port, the remote content workspace, and an optional
bounded ordered list of canonical absolute executable search-path directories
prepended to the remote command's `PATH`. Omitting the list preserves the
inherited remote `PATH`. The same lifecycle operation on that host MUST serve
each SSH location through one non-interactive SSH command per dispatched phase,
constrained by the invocation's selection pin. The service MUST accept a remote
result only when it reports the requested targets, consistent classifications,
and the pinned selection. Disposable test targets MUST remain local.

The selection pin MUST bind the release-set digest, marketplace identity,
repository URL, tag revision, and sparse paths. When a caller supplies a pin
that differs from the reviewed selection, every target MUST be `Blocked` before
native work.

When sync needs to apply changes, it MUST complete both preflight rounds for
every local and SSH target before issuing any convergence mutation. Remote Codex
apply preparation MUST use a separate, pinned request that cannot apply the
plan. Native startup during preparation can write to the target home. Sync MUST
require the peer to confirm that preparation mode and supply disabled-member
preservation evidence bound to the target and selection. Apply MUST recheck
that evidence before mutation. The run MUST stop before applying changes if
preflight rejects the mode or evidence.

Sync MUST apply changes to local homes first and then SSH locations in canonical
order. The first location with a `Failed`, `Blocked`, `Uncertain`, or
`NotAttempted` apply result MUST stop the run, and every later target MUST report
`NotAttempted`.

When an SSH apply started but its exit was not observed, every target applied
at that location MUST be `Uncertain`, and the issue MUST state that the remote
sync may still be running. SSH MUST bound connection setup, use server
liveness probes, and bound captured output. SSH MUST honor the destination's
configured OpenSSH host-key policy. The controller MUST keep the SSH input
stream open for remote sync, and the remote lifecycle MUST cancel when it
detects input loss. A transport failure can delay detection, and cancellation
does not undo completed writes. The remote lifecycle MUST own operation limits
for each batch.

A client without the child-process resource MUST serve local targets and MUST
report SSH targets unavailable without native mutation.

#### Scenario: Mixed locations converge under one pin

- **WHEN** a dry run over local and SSH targets reports a selection pin and the
  apply reuses that pin
- **THEN** the dry run issues no convergence commands, the apply converges
  every location from the same selection, and a repeat sync issues no
  convergence commands

#### Scenario: A remote blocker prevents convergence mutations

- **WHEN** any SSH location blocks or cannot be inspected during preflight
- **THEN** no local or remote convergence command is issued

#### Scenario: The SSH session is lost during apply

- **WHEN** a remote apply starts and its exit is not observed
- **THEN** that location's applied targets are `Uncertain` with a
  still-running notice, and later locations report `NotAttempted`
