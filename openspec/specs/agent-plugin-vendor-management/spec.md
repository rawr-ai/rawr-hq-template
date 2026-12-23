# agent-plugin-vendor-management Specification

## Purpose
Define reviewable Git-backed status and update operations for explicitly
declared vendor content without release, channel, or provider mutation.
## Requirements
### Requirement: Vendor state is explicit repository data
Vendor management MUST derive its selected sources from versioned per-plugin declarations, provenance records, locks, and the canonical release input in an explicit content workspace. It MUST NOT scan arbitrary registries or infer sources from installed providers, toolkit packs, app composition, path names, or prior operation history.

#### Scenario: Undeclared vendor source rejects
- **WHEN** status or update is asked to operate on a source, destination, plugin, or upstream ref absent from canonical declarations
- **THEN** it rejects before network, temporary materialization, or repository mutation

### Requirement: An explicit file declaration binds one regular Git blob

When present, `file` MUST contain exactly `commit` and `blob`.
Each value is a full Git object ID. A `rawr-vendor-source@v1` declaration
MAY omit `file`. With this field, `sourcePath`
selects one regular Git file and `destinationPath` selects one regular
workspace file. Existing declarations without `file` select a skill tree.
The CLI that evaluates a file declaration MUST support the file form. Earlier
versions with closed tree-only schemas reject file declarations.

The selected commit MUST be reachable from the declared qualified branch.
The source path MUST resolve to the exact declared blob in mode `100644` or
`100755`. File identities in lock and provenance records include
`sourceBlob` and use the root tree of the corresponding commit as
`sourceTree`. The file payload digest is the SHA-256 content digest of the
canonical JSON line `[{"blob":"<blob>","mode":"<mode>","path":"<sourcePath>"}]`.
The path in this digest is always the upstream path, even when the destination
has a different name. The existing release input MUST bind the exact canonical
declaration, provenance, and lock bytes.

File status MUST report the exact reviewed pin as `target` and the actual
qualified branch tip as `observed`. A successful authoring transaction MUST
record that observed tip as provenance `observedLatest`. Only an exact
reviewed pin can select materialized bytes. Branch movement alone does not
change the admitted payload. If the destination is current and the branch tip
has different file bytes or mode, status MUST report that difference while
keeping the `Current` classification. To refresh an admitted file, a reviewer
updates the pin and its declaration binding while preserving the admitted state. The
operation MUST verify that the new target is a fast-forward of the admitted
commit and that the destination still matches the admitted bytes and mode.

#### Scenario: First import creates one governed file

- **WHEN** a tracked file declaration and its bound lock and provenance agree
  on the exact first pin, the provenance disposition is `pending-import`,
  and the selected destination is absent
- **THEN** status reports `UpdateAvailable` with a first-import diagnostic
- **AND** update verifies and authors the file through the ordinary transaction
  and records provenance disposition `review-required`

#### Scenario: An occupied or removed destination blocks authoring

- **WHEN** a pending import selects an occupied path, or a previously admitted
  file is absent, modified, or no longer regular
- **THEN** update rejects before authoring any workspace change

### Requirement: Vendor status is read-only and truthful
Status MUST compare admitted provenance/lock/destination state with the exact declared upstream observation and return one closed classification per source: `Current`, `UpdateAvailable`, `Held`, `Diverged`, `Invalid`, or `Unavailable`. Status MUST NOT author content, provenance, locks, release input, artifacts, acceptance, channels, providers, exports, Oclif state, or temporary persistent state.

#### Scenario: Available update performs zero writes
- **WHEN** the declared upstream has a newer admissible commit
- **THEN** status reports admitted and observed identities plus the update classification
- **AND** every repository and lifecycle mutation port records zero calls

### Requirement: Vendor update authors reviewable repository changes only
Update MUST operate only on explicitly selected `tracked` sources, verify repository identity, qualified ref, source path, fast-forward ancestry, supported layout, payload digest, and absence of local destination drift, then author only the selected payload, provenance, lock, and canonical release-input changes. It MUST NOT build, package, export, test, accept, promote, select a channel, or deploy the changed content. An exact repeat MUST preserve bytes and mtimes.

#### Scenario: Successful update stops at authored content
- **WHEN** one declared tracked source has a verified admissible upstream update
- **THEN** update returns `AuthoredReviewableChanges` with only its exact repository paths changed
- **AND** all artifact, acceptance, channel, provider, export, Oclif, and controller-selection state remains unchanged

#### Scenario: Current source stutters
- **WHEN** admitted commit, provenance, lock, destination payload, and upstream observation already agree
- **THEN** update returns `ReadOnlyConverged` without rewriting repository bytes or metadata

### Requirement: Held and failed vendor operations cannot materialize output
A `held` source MUST reject before fetch or byte materialization. Update failure before authoring MUST leave repository bytes unchanged. Failure during a bounded multi-file commit MUST restore the exact captured preimage or report `FailedRestored` without claiming convergence. Operation-owned temporary Git materialization MAY be recursively removed only after exact parent, private-prefix, canonical containment, captured identity, and directory-type revalidation; otherwise cleanup blocks and preserves the candidate.

#### Scenario: Held source traps every output port
- **WHEN** update selects a held source
- **THEN** no fetch, checkout, temporary directory, repository write, artifact, package, export, sync, release, or distribution call occurs

#### Scenario: Substituted temporary root is preserved
- **WHEN** an operation-owned temporary directory is replaced, aliased, moved outside its parent, given the wrong prefix, or changed to a symlink/non-directory before cleanup
- **THEN** recursive cleanup rejects before removal and reports the cleanup failure separately
