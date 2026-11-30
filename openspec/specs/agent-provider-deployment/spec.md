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
identity, enablement/configuration, provider-visible selected files, and relevant
marketplace/source identity. Where a provider consumes a deterministic
provider-native bundle projection of the curated release payload rather than
multi-provider `.claude-plugin/` and `.codex-plugin/` directories directly, both
staging and selected-file verification MUST derive from the same pure projection
function over the selected Git objects, including deterministic translation of
Claude subagent `tools` grants (expanding omitted `tools` into the explicit
native tool allowlist without subagent-spawning escalation, plus `subagent: true`
and `mainAgent: false`) and headless-safe remote HTTPS `http`-transport MCP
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
and live native inventory/provenance. It MUST perform no mutation and MUST NOT
read or write receipts, sidecars, evidence, export, undo, hosted-governance,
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

Canonical replacement MUST retire a stale same-ID Habitat-managed member
through the provider's native command, verify it absent, install and enable the
selected member through native commands, and verify its declared
provider-visible files before retiring omitted managed members. Fresh catalog
or list metadata MUST NOT substitute for the native refresh transition.
Canonical apply MUST publish no lifecycle receipt, evidence, export record, or
undo state on any provider, and MUST NEVER write any receipt, sidecar, or
provenance file inside installed plugin directories. For providers with native
per-plugin marketplace provenance (`claude`, `codex`), the provider adapter
writes no state outside native CLI commands; for Antigravity, the sole permitted
provider-owned paths under `<geminiRoot>/config/` (never inside
`<geminiRoot>/config/plugins/`) are `<geminiRoot>/config/.habitat-plugin-ledger.json`
and `<geminiRoot>/config/marketplaces/<identity>/` (`marketplace.json` and
projected bundle trees at `<geminiRoot>/config/marketplaces/<identity>/plugins/<name>/`),
with transient staging directories (`<geminiRoot>/config/marketplaces/.staging-*`)
and atomic ledger write temp files (`<geminiRoot>/config/.habitat-plugin-ledger.json.tmp-*`)
permitted only as crash-recoverable intermediates that are ignored by read-only
inventory and swept on the next serialized provider mutation, as bounded under
"Verified native provenance bounds all retirement".

#### Scenario: Successful same-ID replacement orders mutations

- **WHEN** canonical convergence replaces a stale managed member
- **THEN** native retirement precedes reinstall and selected visibility
  precedes omitted-member cleanup

#### Scenario: Visibility fails after native install

- **WHEN** native install returns success but selected provider-visible state is
  not verified
- **THEN** cleanup does not run, the result is non-success with the exact
  applied prefix, and retry starts from a fresh native inspection

### Requirement: Verified native provenance bounds all retirement

Canonical retirement MUST affect only live native selectors that the provider
associates with the exact managed marketplace and source in the same explicit
home. Where the provider CLI natively tracks per-plugin marketplace provenance
(`claude`, `codex`), that native marketplace association is the sole positive
installed-ownership fact; no receipt, sidecar, or self-embedded lifecycle
attestation may replace it. Where the provider CLI exposes only a flat
local-install namespace with no native per-plugin marketplace provenance
(`antigravity`), the provider establishes same-home marketplace and source
association through its bounded provider-owned state under `<geminiRoot>/config/`
outside `<geminiRoot>/config/plugins/`—`<geminiRoot>/config/.habitat-plugin-ledger.json`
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
`<geminiRoot>/config/.habitat-plugin-ledger.json` and
`<geminiRoot>/config/marketplaces/<identity>/` (`marketplace.json` and projected
bundle trees at `<geminiRoot>/config/marketplaces/<identity>/plugins/<name>/`),
with transient staging directories (`<geminiRoot>/config/marketplaces/.staging-*`)
and atomic ledger write temp files (`<geminiRoot>/config/.habitat-plugin-ledger.json.tmp-*`)
acting only as crash-recoverable intermediates that read-only inventory ignores
and the next serialized provider mutation sweeps. The provider MUST write the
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
