## ADDED Requirements

### Requirement: Addressed local vendor modules need production ownership

Full placement SHALL check a local JavaScript or TypeScript destination under
a `vendor` directory when a checked package entry or production module
reference addresses it. An enclosing project MUST NOT confer production
membership on that file. The check SHALL preserve the existing explicit
compiler output projection, use the shared source inventory, and leave discovery,
compiler inputs and rule subject selection unchanged.

#### Scenario: A package exports a file without a caller

- **WHEN** a checked package names a live local vendor module directly, through a conditional alternative or through an export pattern matching a Git-visible file
- **THEN** explicit placement and the unfiltered check report the manifest, declaration, destination and repair for an unowned source
- **AND** removing the export restores the prior result with the unused file still present

#### Scenario: A value reference has an adjacent declaration

- **WHEN** a production import or re-export resolves to a local vendor implementation beside a type declaration
- **THEN** full placement reports the caller, reference, implementation and remedy
- **AND** placing the vendor directory under an admitted project's source directory cannot grant it a production role

#### Scenario: A local value import omits the extension

- **WHEN** a relative value import loads a vendor module by an extensionless name or directory index
- **THEN** placement checks the runtime file even if the compiler selects a declaration or finds no module
- **AND** a type-only import of the declaration does not select a sibling implementation

#### Scenario: Live and missing addresses differ

- **WHEN** a concrete package entry or production reference reaches an ignored file or a file through a link under `vendor`
- **THEN** the missing Git entry or noncanonical spelling cannot hide that destination
- **AND** a separately discovered, owned directory named `Vendor` retains its existing role
- **AND** a genuinely absent file alone has no source owner to evaluate, even while its path remains in Git

#### Scenario: A build or installation supplies the implementation

- **WHEN** an explicit supported compiler projection maps the package entry to an admitted production source
- **THEN** the presence of that output in a warm checkout does not introduce a new direct source finding
- **AND** a bare import of an installed package continues to use normal dependency resolution
