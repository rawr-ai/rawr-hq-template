## ADDED Requirements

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
