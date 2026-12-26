## ADDED Requirements

### Requirement: The policy pack describes project locations once per kind

The selected SDK SHALL supply a closed protocol-2 pack. Each group declares a unique id, an ordered nonempty set of exact positive versions and a placement. A production placement SHALL declare an ordered nonempty set of bounded path templates. A template can name a repository location or a location relative to a separately selected, top-level parent kind. A star SHALL occupy exactly one whole project-name segment. A tooling placement SHALL grant no production location.

The catalog SHALL derive the canonical file for each version, validate its declared identity and assets under the selected package root, and preserve the group's placement and exact versions in the resolved pack. It MUST reject ambiguous templates, unknown or nested parent references, malformed paths, unsorted or repeated identities, extra fields, and other protocol versions. A template MUST NOT activate any blueprint.

#### Scenario: One location has independent versions

- **WHEN** two projects select different shipped versions of a kind at distinct permitted roots
- **THEN** each selection resolves only its own declared rules, runner assets and owner
- **AND** one placement declaration governs both locations

#### Scenario: The pack cannot assign a unique role

- **WHEN** templates from different groups match the same root, including after expanding a parent
- **THEN** the catalog rejects the pack before emitting applications

### Requirement: A full check compares occupied projects with packaged selections

An unfiltered check SHALL validate production placement against the selected pack. It SHALL reject a displaced production kind, a project at a reserved location that selects the wrong kind or a local substitute, a nested project missing its declared parent and an occupied independent child directory missing its selection. A parent's selection SHALL NOT authorize a child. An occupied child directory has visible project contents beneath the mount. A file directly beside the directories does not establish a child project.

Use the same source inventory as other check applications. Missing required observations MUST fail the full decision. Findings SHALL identify the location, expected selection and remedy. Ordinary discovery and explicitly filtered checks SHALL remain available for diagnosis. A full check SHALL retain application outcomes alongside placement findings.

#### Scenario: Surviving files lose their selection

- **WHEN** a resource remains selected and a provider directory still has source after the provider's manifest and project file disappear
- **THEN** the full check fails at the provider path and names the required packaged kind
- **AND** restoring the selection and project repairs the check without reselecting the parent

#### Scenario: A local rule passes in a provider directory

- **WHEN** a local blueprint checks a file successfully in the place reserved for a provider
- **THEN** the unfiltered result reports that rule's success and the provider's placement failure
- **AND** a scoped check of that rule still reports its own outcome

#### Scenario: A project moves intact

- **WHEN** the public SDK project moves to an unrelated tools directory with an updated project root and a valid file layout
- **THEN** the full check identifies the actual root and its expected package location

#### Scenario: Legitimate independent roots

- **WHEN** a repository contains a service namespace with a leaf service, a resource with independently selected providers, direct family helpers and a locally governed tool outside production locations
- **THEN** placement accepts those arrangements without producing new applications or inferring any child from its path

#### Scenario: A selection loses its parent

- **WHEN** a provider still selects a packaged definition but its enclosing resource manifest is missing
- **THEN** the full check identifies the missing resource and the dependent provider

#### Scenario: The repository has no production projects

- **WHEN** the inventory contains no occupied production projects and no production selections
- **THEN** the complete placement check succeeds with no synthetic owners
- **AND** an inventory failure still fails the full check even if there are no rule applications
