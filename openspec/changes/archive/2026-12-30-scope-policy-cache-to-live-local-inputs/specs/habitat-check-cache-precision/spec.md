## ADDED Requirements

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
