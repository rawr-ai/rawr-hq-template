## ADDED Requirements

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
