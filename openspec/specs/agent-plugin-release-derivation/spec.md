# agent-plugin-release-derivation Specification

## Purpose
Define how exact reviewed Marketplace Git content becomes a closed invocation-local
release model for validation, packaging, testing, and native convergence without
a persistent release store.
## Requirements
### Requirement: Reviewed Git selection is the immutable content input

Canonical lifecycle MUST accept one explicit Marketplace content locator and
one reviewed channel record. It MUST verify repository identity, selected
commit and tree, reachability, clean fixed-record bytes, and release-input
digest, then read payload only from exact immutable Git objects. It MUST NOT
import Marketplace code, read mutable worktree payload, infer a newer release
input, or publish a local release/set artifact.

#### Scenario: Mutable checkout differs from selected Git objects

- **WHEN** worktree files differ while the selected commit and tree remain
  available
- **THEN** derivation uses only the selected immutable Git objects or rejects
  dirty eligibility before provider access

#### Scenario: Source identity is wrong

- **WHEN** repository identity, reachability, commit, tree, or release-input
  digest differs from the reviewed record
- **THEN** derivation returns a selection rejection before provider preparation
  or native calls

### Requirement: Noncanonical operations use an exact explicit Git selection

Check, package, and test operations that do not use `current-main` MUST
require one explicit repository identity, absolute locator, commit, tree, and
release-input digest. Targeted operations MUST also name a nonempty closed member
selection. These operations MAY derive and inspect the named content but MUST NOT
select a channel or authorize retirement of omitted members. No operation may
read mutable payload bytes from the worktree.

#### Scenario: Explicit targeted selection is exact but non-authorizing
- **WHEN** a targeted test names a verified commit/tree/release input and member
  subset
- **THEN** only that subset is derived for the disposable test
- **AND** omitted members receive no cleanup or channel meaning

#### Scenario: Explicit selection disagrees with Git objects
- **WHEN** repository identity, commit, tree, release input, or selected member
  content differs
- **THEN** the operation rejects before package output, provider materialization,
  or native mutation

### Requirement: One ready capability derives closed release state in memory

The releases module MUST own and implement one ready service-level derivation
capability that derives a closed release model, complete membership, unique
skill/distribution ownership, canonical release-set identity, native marketplace
source, and declared provider-visible files in memory from selected Git objects. Packaging and providers
MUST consume that capability rather than import a releases handler or recreate
derivation. Digests MAY verify invocation-local deterministic values but MUST
NOT enter channel authority, address a local store, or become lookup handles.
Failed closure MUST leave no durable lifecycle output.

#### Scenario: Membership or ownership conflicts
- **WHEN** a selected member is missing/extra or a skill, alias, or provider
  identity has multiple owners
- **THEN** derivation returns one deterministic bounded conflict result and no
  provider package is materialized

#### Scenario: Equivalent selected Git content is derived again
- **WHEN** the same selected commit/tree/release input is evaluated by a later
  invocation
- **THEN** the same semantic release identity and declared native content are derived without
  reading or writing a local release store

### Requirement: Native marketplace sources preserve owner-correct lifetime

Status MUST compare in-memory derived identity with live native state without
materializing provider package bytes. Canonical sync MUST give the native
provider an immutable Git marketplace source at the selected Marketplace
revision; the provider owns any clone, staged projection, or cache below its
explicit home. A disposable test MAY expose the selected Git bytes through one
reserved marketplace child below its explicit disposable root. The caller MUST
give each live test call exclusive use of that root. Sequential calls MAY reuse
the root after the preceding call settles; concurrent calls MUST use distinct
roots. The reserved child MAY remain stable until the caller removes the
disposable root. It is derived test material, not Habitat channel, repository,
or provider authority. Lifecycle services MUST own no persistent projection root;
for Antigravity (`agy 1.5.20`, which lacks a native `marketplace add` CLI
command), the Antigravity provider adapter itself performs a transient shallow
(`--depth 1`) Git checkout into an OS temporary directory
(`habitat-antigravity-git-*`) outside the provider home—removed on release—and
persists under the explicit provider home only
`<geminiRoot>/config/marketplaces/<identity>/marketplace.json` and the projected
bundle trees at `<geminiRoot>/config/marketplaces/<identity>/plugins/<name>/`,
installing projected bundles via `agy plugin install`.

#### Scenario: Converged status and sync are read-only

- **WHEN** live provider state already matches the selected native content
- **THEN** status and sync dispatch zero lifecycle-owned filesystem writes and
  zero native mutating commands
- **AND** the managed semantic inventory is unchanged even if a provider-native
  read updates observation residue outside lifecycle-owned state

#### Scenario: Canonical mutation uses native Git distribution

- **WHEN** canonical sync must install or refresh a selected member
- **THEN** it supplies the selected Marketplace repository identity and immutable
  revision to the target provider (`claude` and `codex` via native marketplace
  CLI commands, or `antigravity` via a transient shallow Git checkout in an OS
  temp directory outside the home that stages `<geminiRoot>/config/marketplaces/<identity>/marketplace.json`
  and projected bundle trees at `<geminiRoot>/config/marketplaces/<identity>/plugins/<name>/`
  paired with `agy plugin install`), verifies the provider-owned snapshot and
  visible state, and creates no persistent lifecycle-owned marketplace tree
  outside the explicit provider home

#### Scenario: Disposable local source shares the caller-root lifetime

- **WHEN** a not-yet-published exact selection is tested through a local native
  marketplace
- **THEN** the source remains valid for the entire disposable-home test and
  both initial and final provider observation
- **AND** a later call can inspect or refresh the same path until the caller
  removes its disposable root

#### Scenario: Provider tests overlap

- **WHEN** two provider-test calls are live at the same time
- **THEN** their callers supply distinct disposable roots and reserved children
- **AND** reuse of one root begins only after its preceding call settles

#### Scenario: Disposable materialization candidate is unsafe

- **WHEN** the bounded disposable parent or reserved child fails canonical
  directory, direct-containment, non-alias, or provider-home-disjointness
  admission
- **THEN** materialization refuses without mutation of any provider,
  repository, caller-owned home, or unrelated path
