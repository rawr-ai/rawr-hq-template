# repository-ratchet-runtime Specification

## Purpose
Define precise foundational lint ownership, bounded native Nx cache acceptance,
and singular vendor responsibilities for the repository ratchet.
## Requirements
### Requirement: Foundational lint owns admitted filename classes
The repository's foundational lint target SHALL hash the positive filename
classes its pinned lint engine can admit plus active formatter configuration.
It SHALL NOT claim unsupported filename classes merely because they exist in
the workspace, and SHALL NOT duplicate the lint engine's path-exclusion
semantics as Nx input negations.

#### Scenario: Unsupported documentation stays outside lint
- **WHEN** a Markdown-only repository record changes
- **THEN** Nx does not select the foundational lint owner because of that file

#### Scenario: Supported source selects lint
- **WHEN** a supported source file or active lint configuration changes
- **THEN** Nx selects the foundational lint owner
- **AND** the changed file participates in the lint task's cache identity

#### Scenario: Path exclusion remains lint-engine authority
- **WHEN** a supported filename lives beneath a path excluded by the lint-engine
  configuration
- **THEN** the positive Nx filename-class input may conservatively select the
  foundational lint owner
- **AND** Nx does not reproduce the lint engine's exclusion grammar

### Requirement: Native cache acceptance is behavior-bounded
The repository SHALL verify Habitat cache selection and invalidation through
native Nx behavior using one representative transition per distinct behavior
class. The acceptance SHALL NOT repeat equivalent host-process transitions
when exhaustive projection tests already prove the individual input members.

#### Scenario: An unchanged cacheable owner reuses a verified result
- **GIVEN** Nx has a successful result for a cacheable owner
- **WHEN** the check repeats with complete, unchanged inputs
- **THEN** Nx replays the result without running the owner's evaluator
- **AND** Catalog may still observe selected sources while Nx hashes inputs

#### Scenario: Every behavior class remains covered
- **WHEN** an unrelated file, covered file, rule authority input, installed tool
  identity, or declared runtime environment changes
- **THEN** native acceptance observes the corresponding preserved or invalidated
  cache behavior
- **AND** covered file addition, modification, and deletion remain represented

### Requirement: Vendor responsibilities remain singular

Nx SHALL remain the task graph, affected-selection, hashing, and cache owner;
Biome SHALL remain the ordinary source lint/format owner; Grit SHALL remain the
Habitat source-law engine; and Effect SHALL remain the production Habitat
evaluator's process and resource lifecycle owner. Subprocess proof SHALL live in
owner-local CLI or semantic fixtures belonging to the behavior being proved.
`@rawr/test-utils` SHALL NOT remain the acceptance subprocess owner or a generic
test-support package. The repository SHALL NOT add a second runner or custom
native engine without a measured vendor capability gap.

#### Scenario: Cold native law remains expensive

- **WHEN** a true-cold Grit law exceeds the desired duration while unchanged Nx
  replay remains fast
- **THEN** investigation profiles the native law and corpus before changing the
  task graph or process substrate
- **AND** no custom engine is admitted from duration alone

#### Scenario: Compatibility law uses one repository source inventory

- **WHEN** one owner check selects one or more version-2 compatibility Grit applications
- **THEN** the catalog observes the Git-visible source inventory exactly once for the request and derives every application's exact subject set from that inventory
- **AND** ignored paths, tracked non-files, symbolic links, non-files, and paths outside the admitted acquisition roots never enter evaluation
- **AND** compatibility acquisition performs no recursive filesystem glob and does not inherit the narrower version-3 root-pattern subject or command-line bounds

#### Scenario: Subprocess proof follows its semantic owner

- **WHEN** a child-process fixture proves Habitat CLI, Rawr CLI, or another
  qualified owner's behavior
- **THEN** the fixture and its readers live with that CLI or semantic owner
- **AND** no reader imports `@rawr/test-utils` as a shared subprocess authority

### Requirement: A discarded Effect fails the platform check

The platform SHALL use one pinned Effect language service for editor diagnostics
and required semantic checks. Each public project check SHALL reach one shared
Nx task that runs the native compiler with access to the workspace's declarations.
Project typechecks SHALL continue to run the existing compiler and enforce
their own package constraints.

#### Scenario: An author forgets to run an Effect

- **WHEN** an author calls a selected SDK operation inside a function and discards
  its Effect without otherwise introducing a TypeScript error
- **THEN** the configured language server reports the discarded Effect on that line
- **AND** the full and affected repository checks fail through the shared task
- **AND** returning the Effect or yielding it in a generator clears that finding

#### Scenario: An incomplete scan cannot stand in for a successful check

- **WHEN** the project omits eligible TypeScript source, fixtures or tests,
  or the compiler no longer diagnoses a discarded SDK Effect
- **THEN** the activation check fails
- **AND** a required declaration missing from a clean checkout must be built
  or restored before the task can pass

#### Scenario: A result is reused only for the same inputs

- **WHEN** an eligible source, test, compiler setting, dependency identity or
  required declaration changes
- **THEN** the shared task considers that change in its Nx cache identity
- **AND** an unchanged repeat can reuse the verified result
