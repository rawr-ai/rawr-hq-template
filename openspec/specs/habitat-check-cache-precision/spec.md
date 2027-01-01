# habitat-check-cache-precision Specification

## Purpose
Define how Habitat policy targets fingerprint exact rule authority and inspected
corpora while preserving one owner-selected execution.
## Requirements
### Requirement: Workspace-root acquisition does not widen coverage
Each compatibility-policy target that acquires the Nx workspace root SHALL hash
its catalog and rule authority, local runner assets, declared coverage, and
runtime inputs. The workspace-root acquisition SHALL NOT add unrelated
workspace descendants that cannot be selected by the rule's coverage.

#### Scenario: Unrelated source preserves cache identity
- **WHEN** a tracked file changes below an acquisition root but outside every
  declared coverage pattern for the rule
- **THEN** the focused rule target retains its Nx cache identity
- **AND** the owner target retains its cache identity only when no sibling
  policy input covers that file

#### Scenario: Covered source invalidates the check
- **WHEN** a tracked file matching the rule's declared coverage is added,
  changed, or removed
- **THEN** the focused rule target and its owner target receive a different Nx
  cache identity

#### Scenario: Rule authority invalidates the check
- **WHEN** the rule manifest, baseline, local runner asset, catalog authority,
  or declared runtime input changes
- **THEN** the focused rule target and its owner target receive a different Nx
  cache identity

#### Scenario: Non-workspace root remains conservative
- **WHEN** a compatibility rule acquires a directory below the workspace root
- **THEN** its current recursive acquisition input remains in force until a
  native Nx representation can preserve root admission without another cache
  model

### Requirement: Owner checks preserve one selected execution
Each owner SHALL expose one `check:policy` target with the ordered union of
its focused filesets and shared runtime inputs. A cacheable owner SHALL
observe its Git-selected Grit subjects and structure plans together. Its cache identity SHALL also
include its evaluation mode and any reviewed no-match exceptions for that
owner. Execution SHALL perform one owner-selected Habitat check without
scheduling the focused targets.

#### Scenario: Unchanged owner check is inert
- **WHEN** a cacheable owner check repeats with identical rule authority, inspected
  corpus, acquisition roots, runtime inputs, mode and exceptions
- **THEN** Nx replays the cached owner result without running the evaluator again

#### Scenario: One focused input invalidates its owner
- **WHEN** any focused policy input for an owner changes
- **THEN** the owner target receives a different Nx cache identity and executes
  one owner-selected Habitat check

#### Scenario: Sibling coverage preserves focused isolation
- **WHEN** one file is outside focused rule A's coverage but inside sibling rule
  B's coverage for the same owner
- **THEN** focused rule A retains its cache identity
- **AND** focused rule B and the owner target receive different cache identities

#### Scenario: A reviewed exception is removed
- **WHEN** an owner has a cached pass for a permitted no-match and only
  that exception is removed
- **THEN** the next check rejects the no-match
- **AND** the change to that permission alone leaves unrelated owners
  eligible for reuse

### Requirement: Policy observations are shared within one Nx invocation

For policy cache decisions, the Habitat Nx plugin SHALL observe the installed
Grit executable at most once and use at most one Catalog observation request
per invocation. Each owner and focused selection SHALL retain its own result.
An unavailable observation MUST prevent reuse for the affected checks.

#### Scenario: Projecting a task graph runs no policy observation
- **WHEN** an author previews an Nx task graph without running it
- **THEN** no policy subject or executable observation runs for hashing

#### Scenario: Several tasks share a source
- **WHEN** Nx schedules two rules and their owner in the same invocation
- **THEN** their observations share one Git inventory and one read per selected file
- **AND** a failed read invalidates only the selections that depend on it
- **AND** later invocations obtain fresh observations, including with a warm daemon

#### Scenario: Observation and execution can see different inputs
- **WHEN** the client selects a different Git index than an existing Nx worker
- **OR** Nx can apply task sync generator edits after observing policy inputs
- **THEN** policy checks MUST NOT reuse a success from the earlier observation
- **AND** other tasks keep their own cache eligibility

### Requirement: Git-selected Grit subjects participate in cache identity
Each scheduled cacheable Grit check and its owner SHALL include the selected
paths and contents for v2 rules and v3 rules with root patterns. An
incomplete observation SHALL force a fresh evaluation.

#### Scenario: Nx cannot see a selected source
- **WHEN** a source hidden by `.nxignore` enters or leaves Git selection, or
  its selected contents change
- **THEN** the affected rule and owner cannot reuse the previous success
- **AND** a sibling whose inputs are unchanged remains eligible for reuse

#### Scenario: A direct file is hidden from Nx
- **WHEN** a scheduled v3 Grit check selects an exact file hidden by an ignore rule
- **THEN** the file participates in the focused and owner cache keys

#### Scenario: Native Grit scans a directory
- **WHEN** a v3 Grit rule acquires a direct directory with or without root patterns
- **THEN** that rule and its owner SHALL run uncached
- **AND** a focused sibling without a direct directory remains eligible for reuse

### Requirement: Scheduled structure checks observe the admitted topology
A cacheable structure rule and its owner SHALL include the Git-selected roots,
direct children and effective path kinds inspected by Habitat. Incomplete
observation SHALL force a fresh evaluation.

#### Scenario: Git admits a forbidden child hidden from Nx
- **WHEN** a closed scope gains a Git-visible child excluded by `.nxignore`
- **THEN** the scheduled rule and owner SHALL report the forbidden child
- **AND** removing the child restores eligibility for the original cached result

### Requirement: Grit results follow the installed executable
A cacheable rule that uses Grit and its owner check SHALL include the current
host platform, architecture and verified executable identity in their cache
inputs. If that identity cannot be established, the check SHALL execute afresh
and retain its normal provider diagnostics. Structure-only targets SHALL
remain independent of Grit.

#### Scenario: Installed executable becomes unusable
- **GIVEN** cached successes for an owner and its focused Grit rule
- **WHEN** the executable disappears, loses execute permission or is replaced
  with different bytes at the same path
- **THEN** neither target reuses its previous success
- **AND** an attempted evaluation reports the installation failure

#### Scenario: A failed observation cannot become a reusable success
- **GIVEN** an observation failed while the underlying evaluation succeeded
- **WHEN** a later observation fails again
- **THEN** Nx executes the selected check again even if the command output
  of the failed observation was identical

#### Scenario: An equivalent installation is restored
- **WHEN** the same verified executable is restored on the same platform and
  architecture and all other inputs are unchanged
- **THEN** the healthy cache identity is the same as before the loss

#### Scenario: Only the structure target is selected
- **WHEN** an owner or focused check has no Grit rules
- **THEN** it has no Grit observation input

### Requirement: Full checks reuse only eligible successes

In an adopted workspace the full check SHALL accept a cached owner result
only under the effective required check and its declared inputs. A missing
or skipped required evaluation MUST fail the check that would cache it.
The verifier MUST use effective task and evaluation semantics without
parsing terminal output. A native cache hit with unchanged valid inputs
MUST remain usable without rerunning that owner's evaluator.

#### Scenario: Required evaluations have distinct dispositions

- **WHEN** the owner check succeeds under full verification
- **THEN** every expected application has a successful evaluation under
  its declared lane, including a permitted advisory finding
- **AND** only an explicitly reviewed compatibility Grit rule can succeed
  without a match, solely for `no-matched-acquisition-roots`

#### Scenario: The boundary evaluator cannot load its graph

- **WHEN** the boundary task has no usable Nx project graph or graph
  caching is explicitly disabled for its execution
- **THEN** the task fails before Nx can store a passing skipped check
- **AND** restoring normal settings cannot replay a false success for a
  forbidden import
- **AND** an unchanged healthy project can still reuse a verified result

### Requirement: Each Grit program accounts for every explicit file

Habitat SHALL require every native Grit program to report every distinct
explicit file argument in its own loaded paths before accepting its result.
Habitat SHALL preserve the selected order, argument spelling, duplicates,
and the distinction between files and directory walks. A missing file SHALL
produce an `InvalidOutput` evaluation failure identifying that file. The
failure SHALL prevent a passing result for the affected check and its owner.

#### Scenario: A skipped file accompanies a readable file
- **WHEN** a rule selects two files and Grit reports only the readable one
- **THEN** the check identifies the missing file even if Grit exits successfully
- **AND** the focused and owner checks both fail on repeated Nx runs

#### Scenario: A directory contributes other paths
- **WHEN** a batch selects a directory and an explicit file
- **THEN** a walked file with the same basename cannot satisfy the explicit argument
- **AND** Grit may report walked children without listing the directory itself

#### Scenario: A second program skips a file
- **WHEN** one program loads the entire selection and a subsequent program omits a file
- **THEN** the first program's evidence cannot satisfy the second program

#### Scenario: An explicit file appears twice
- **WHEN** the same file argument occurs twice and Grit reports its spelling once
- **THEN** Habitat accepts that coverage if all other required files are present
- **AND** the original invocation retains both arguments

#### Scenario: A file-only batch reports an unrelated path
- **WHEN** a program reports a loaded path or finding outside the file-only selection
- **THEN** Habitat rejects the report

#### Scenario: The author repairs the input
- **WHEN** every selected file is readable and Grit reports the complete selection
- **THEN** Habitat reports ordinary rule violations as findings
- **AND** a clean result remains eligible for normal Nx reuse

### Requirement: Cacheable checks follow selected local policy content

A cacheable rule and its owner SHALL include the effective local declarations,
runner files and baselines used by the selection. Changes to unrelated files
under `.habitat` MUST NOT invalidate a result when catalog discovery, selection,
source inputs and runtime inputs are unchanged. Independent graph and policy
approval SHALL remain mandatory for the workspace check.

#### Scenario: A selected asset is reached through a link

- **WHEN** the content behind an admitted workspace link changes without
  changing its name
- **THEN** a rule and owner using that content cannot replay the previous pass
- **AND** a missing or unreadable dependency cannot preserve that pass

#### Scenario: A rule has no matching subjects

- **WHEN** a compatibility rule is allowed to match no subjects and its
  local runner file or diagnostic declaration changes
- **THEN** the rule and its owner cannot reuse the previous result

#### Scenario: Several rules share a local file

- **WHEN** a shared pattern or baseline changes
- **THEN** each consuming rule and owner receives a new identity
- **AND** each unchanged sibling remains eligible for reuse
- **AND** an owner consuming the file twice still runs one owner check

#### Scenario: A named input shadows a manifest path

- **WHEN** an Nx named input has the same spelling as a compatibility
  manifest input
- **THEN** the rule and its owner still depend on the actual manifest

### Requirement: Direct file checks observe their current selection

Habitat SHALL observe the current direct file selection for each cacheable
Grit rule. A batch containing only direct files SHALL require no Git source
inventory. An unavailable inventory MUST prevent reuse for the selections
that need it without disabling independent direct file observations.

#### Scenario: An instance changes the direct file it selects

- **WHEN** a local instance changes its direct binding from file A to file B
  and the new selection passes
- **THEN** a subsequent change to B alone invalidates that pass, including
  when the runner comes from the SDK

#### Scenario: Only one rule needs Git

- **WHEN** a direct file rule and an inventory-dependent rule share a batch
  and the inventory fails
- **THEN** only the independent direct rule may retain a reusable result
- **AND** an owner containing both rules cannot reuse its earlier result

### Requirement: Habitat policy paths survive named input resolution

A path supplied by Habitat for a policy SHALL remain a path in the focused
task and in the owner's `check:policy` task, even if an Nx named input has
the same spelling. Projection SHALL preserve literal paths, selector
patterns, recursive acquisition and ignored-file behavior.

#### Scenario: A sibling no longer masks the collision

- **GIVEN** project A checks sources in B and another rule acquires only B's tests
- **AND** a named input redirects the source selector string to another directory
- **WHEN** a visible edit in B violates the source policy
- **THEN** an affected request for the rule SHALL select A's focused task
- **AND** the preset's affected command SHALL run A's policy and report the violation

#### Scenario: The named input still belongs to the author

- **WHEN** another target uses the same name to select its own inputs
- **THEN** Habitat SHALL leave the author's definition and use of the name unchanged
- **AND** the policy SHALL NOT gain a dependency on the name's replacement paths

#### Scenario: A shared catalog change reaches both rules

- **GIVEN** two rules discover manifests through the same catalog glob
- **AND** a named input with that spelling selects an unrelated directory
- **WHEN** either manifest changes
- **THEN** both rules and the owner SHALL receive new cache identities
- **AND** a source edit outside a sibling's acquisition and other declared inputs SHALL preserve that sibling's cache identity

#### Scenario: A literal directory has a lookalike

- **GIVEN** a rule acquires a literal directory named `(finish)`
- **WHEN** Nx selects that rule's inputs
- **THEN** the acquisition SHALL include children of `(finish)`
- **AND** the acquisition alone SHALL NOT include children of its sibling `finish`

### Requirement: A closed local directory participates in affected selection

Habitat SHALL include each literal closed directory admitted by a local
structure rule in the Nx inputs for that rule and its owner's `check:policy`.
The input SHALL cover the path itself and Nx-visible descendants, even
when the directory is absent or a selector excludes the changed path.
Authored coverage SHALL remain independently effective.

#### Scenario: A new file creates an unapproved direct child

- **GIVEN** A closes B's test directory and selects only TypeScript files
- **WHEN** the only change adds `test/new/note.md` in B
- **THEN** an affected request for the rule and policy selects both tasks in A
- **AND** the reported unexpected child is `test/new`, as in a forced check

#### Scenario: An optional root changes kind

- **GIVEN** an absent literal closed directory is allowed to match nothing
- **WHEN** an Nx-visible file appears at that exact path
- **THEN** the rule and owner are selected and report the wrong root kind
- **AND** removing the file restores the valid state

#### Scenario: A rule moves to another directory

- **WHEN** an author changes the admitted literal closed directory
- **THEN** the next affected selection follows the new root
- **AND** the former root alone no longer selects this rule unless another
  input covers it

#### Scenario: An independent selector reaches outside the directory

- **GIVEN** a selector covers TypeScript files outside the closed directory
- **WHEN** a matching file changes and a named input shares the selector's spelling
- **THEN** the rule and its owner remain selected
- **AND** an unrelated edit outside both inputs does not select the rule
  through either input

### Requirement: An open local directory tracks the names it constrains

For an admitted local open directory with a literal root, Habitat SHALL
include each representable literal required or forbidden child in the
inputs of its focused rule and its owner's `check:policy`. A single
directory input SHALL cover those children instead when the root may be
absent or no required literal child can witness its presence. This
substitution SHALL apply only if there is at least one such child and
the root is not the workspace itself.

A representable name is an unambiguous literal in the structure pattern
syntax whose joined path is a safe repository-relative path within the
resolve schema's length limit. An unrepresentable name SHALL NOT prevent
an independent literal input from being derived.

Habitat SHALL preserve authored selectors, existing closed directory
inputs and reviewed policy identity. It SHALL NOT infer new inputs from
private membership, open allow lists, pattern expansion or current
filesystem matches. These guarantees concern changes visible to Nx.

#### Scenario: The first file under a forbidden child appears

- **GIVEN** A requires a test file in B's open test directory and forbids
  `undesired` there
- **WHEN** the only change adds `undesired/note.md` outside the authored
  selector
- **THEN** affected selection includes A's focused rule and policy owner
- **AND** the rule reports the forbidden child as in a forced check
- **AND** a permitted sibling outside all other inputs does not select
  the rule

#### Scenario: A required child disappears but its parent survives

- **WHEN** the last visible file under a required literal child is removed
- **THEN** the focused task and its owner are selected even if the
  parent directory remains present and a sibling rule also selects the owner

#### Scenario: A different child determines root presence

- **GIVEN** an optional directory requires `fixtures` when present
- **WHEN** the first visible file is `new/note.md` or a file appears in
  place of the directory
- **THEN** both tasks are selected and report the same failure as a
  forced check

#### Scenario: A mandatory root has only a literal prohibition

- **WHEN** removing its last permitted file removes the directory
- **THEN** the rule and owner are selected and report the missing root

#### Scenario: An open workspace has a required file

- **GIVEN** an open workspace root requires `AGENTS.md`
- **WHEN** an unrelated file changes outside all declared inputs
- **THEN** the workspace requirement alone does not select the rule

### Requirement: Policy reuse follows the installed evaluator

Focused rules and owner checks SHALL include the workspace Bun configuration,
root dependencies, installed registry resolutions and declared patch contents
in their cache identity. When Habitat cannot establish a stable evaluator,
it SHALL disable reuse for the affected checks. A narrower runtime input
SHALL preserve both native affected selection and any direct file input.

#### Scenario: A declared patch changes in place

- **GIVEN** a passing policy result and a declared patch to its SDK
- **WHEN** the patch changes a rule at the same path and the author installs it
- **THEN** ordinary execution reports the new violation as fresh execution does
- **AND** the old passing result cannot satisfy a repeat of the changed check
- **AND** the result is correct even if the daemon has yet to observe the edit

#### Scenario: A check intervenes before installation

- **GIVEN** a declared patch has changed but the old SDK rule is still installed
- **AND** a check passes with that old rule
- **WHEN** the author installs the changed SDK rule and repeats the check
- **THEN** the result agrees with fresh execution of the installed rule
- **AND** the intermediate pass cannot mask a new violation

#### Scenario: Only an unrelated workspace dependency changes

- **GIVEN** a frozen, isolated registry install with no workspace path into
  the evaluator and default dependency selection
- **WHEN** a non-root workspace adds or removes an edge to an existing workspace
  without changing any shared resolution or the root importer
- **THEN** the native affected graph still selects the policy checks
- **AND** a check whose other inputs are unchanged can reuse its result
- **AND** a check that reads the edited manifest or whole lockfile runs again

#### Scenario: Resolution or selection needs a wider input

- **WHEN** a changed root importer, package resolution or declared patch can
  alter execution, or a custom affected mode requires a whole-file input
- **THEN** the relevant change remains visible to the policy check
- **AND** a local evaluator dependency whose code can change independently of
  its locked locator prevents reuse
