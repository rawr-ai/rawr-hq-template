## MODIFIED Requirements

### Requirement: Production references need a production destination

Full placement SHALL apply the package source ownership decision to relative module destinations observed by the shipped TypeScript compiler under Habitat's bundler settings. It SHALL also check any distinct exact workspace source explicitly addressed by that reference and relative compiler path references. The observation SHALL use the existing live inventory and read only canonical, Git-visible production sources as compiler inputs. A failure to read an origin MUST be actionable. A reference finding SHALL identify the origin, reference, destination and repair.

#### Scenario: A nested helper loads a project fixture

- **WHEN** a production file imports a helper and that helper imports a file from its project's test directory
- **THEN** placement reports the helper and the fixture
- **AND** the reverse import from a test into production remains possible

#### Scenario: The compiler selects a declaration outside all production projects

- **WHEN** a type reference in a production file names a relative JavaScript address and TypeScript selects an unowned declaration file
- **THEN** placement reports the written path and actual declaration
- **AND** moving the declaration into an appropriate selected owner and updating the reference removes the finding

#### Scenario: A relative import selects a directory

- **WHEN** an observed relative import selects a directory whose package metadata supplies a declaration
- **THEN** placement checks that declaration independently and, for a runtime reference, also checks the local source selected by Bun even when the directory has no index
- **AND** an explicitly type-only reference needs no runtime lookup
- **AND** an unselected index or entry alone creates no finding for that reference

#### Scenario: A compiler directive includes a declaration

- **WHEN** a relative triple-slash path or type directive selects a support declaration, including by an extensionless path
- **THEN** placement identifies the source file and that declaration
- **AND** a path directive alone does not imply a directory index

#### Scenario: A selected provider needs its resource contract

- **WHEN** a selected provider imports its separately admitted resource's production contract
- **THEN** placement finds both owners and leaves project direction to the existing dependency checks
- **AND** a local tool or proof file cannot borrow the surrounding owner's production role

#### Scenario: The compiler needs only positive workspace evidence

- **WHEN** a workspace includes tests, unreferenced repository tools, dependency installations and built outputs
- **THEN** the compiler observation does not read their contents to classify a production import
- **AND** the absence of a compiled output alone creates no placement finding
