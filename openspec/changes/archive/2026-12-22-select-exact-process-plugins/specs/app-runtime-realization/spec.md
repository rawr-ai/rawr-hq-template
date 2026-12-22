## ADDED Requirements

### Requirement: A process can select exact plugin occurrences within its roles

A process MUST support an optional `pluginIdentities` list. Each entry names
a plugin ID and an optional instance. The process catalogue MUST copy and
freeze the list and its records. Omission MUST preserve the union of plugins in the
declared roles. An explicit list MUST select only its exact app occurrences.
An omitted instance MUST match only an unnamed occurrence. An empty list MUST
contribute no plugin roots. Process-owned requirements and declared roles
remain in effect.

Each requested occurrence MUST resolve to exactly one definition across the
app and that definition MUST belong to a selected role. Unknown process fields,
malformed selectors, repeated identities, missing occurrences, ambiguous matches and out-of-role
choices MUST fail before acquisition. The tuple collision rule for plugin
identities applies to selection. Selection order MUST NOT affect the derived
topology, executable roots or command inventory.

Derivation MUST use that same selection for topology, executable references,
mounts and provider demand. References to app members outside the selected
process, including declared workflow targets, MUST retain app-wide membership
validation without starting those members.

#### Scenario: Two MCP catalogues share a plugin ID

- **GIVEN** one app has reader and writer instances and only the reader's dependencies are supplied
- **WHEN** a server process explicitly selects the reader
- **THEN** only the reader's services, providers and catalogue start
- **AND** a direct call to the writer's operation fails without invoking it
- **AND** selecting the writer under the same profile instead refuses its missing dependency

#### Scenario: An identity would widen execution

- **WHEN** an explicit selector is malformed, repeated, absent from the app, ambiguous across roles or outside the declared roles
- **THEN** selection fails before any provider starts
- **AND** it never falls back to the role union

#### Scenario: A misspelled selector would choose the entire role

- **WHEN** a process uses `pluginIdentites` instead of `pluginIdentities`
- **THEN** the catalogue and direct derivation reject the unknown process field
- **AND** no plugin starts

#### Scenario: No plugin roots were requested

- **WHEN** a process declares an empty list and a process resource
- **THEN** the topology has no plugin roots and retains the process resource
- **AND** selecting an MCP harness still requires exactly one MCP catalogue

#### Scenario: A selected server calls an unselected workflow

- **WHEN** a selected server declares a dispatcher to an exact async app member
- **THEN** derivation validates that target without selecting its execution closure
- **AND** replacing the target with a different definition for the same identity fails
