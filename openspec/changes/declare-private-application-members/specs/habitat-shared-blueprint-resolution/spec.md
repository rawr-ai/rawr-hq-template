## MODIFIED Requirements

### Requirement: Private source belongs to one declared native application

Full placement SHALL grant private production membership only through an enforced qualified local overlay with an adjacent version-three structure document and explicit `sourceRole = "private"`. The scope MUST identify a literal `<project>/src` directory. A closed scope MUST require a nonempty set of distinct direct source files. An open scope MUST list a nonempty set of distinct source files in `members` relative to the source root. Neither form admits other selectors or optional roots. Only an open private scope may declare `members`. The exact parent MUST have canonical Git-visible `project.json` and `package.json` declaring a named application and a named private package. The role MUST NOT create a packaged kind, public face, command, task or host selection.

#### Scenario: One application has a separate checker

- **WHEN** the existing local checker reviews an exact private set under a native project whose name differs from its package name
- **THEN** unfiltered check and explicit placement resolution recognize exactly those members under the native project
- **AND** the checker retains its existing policy ownership

#### Scenario: Removing a marker grants nothing

- **WHEN** either source role is removed, a rule is absent or advisory, or only an unmarked scope, coverage, private package or project remains
- **THEN** no private right arises and otherwise unowned files fail full placement
- **AND** existing repository scopes retain their prior behavior alongside private scopes and unknown roles remain invalid

#### Scenario: Stronger ownership wins

- **WHEN** a private scope claims workspace-root source, an excluded tree, a selected or reserved location, a mounted child, or files already claimed by another role or project
- **THEN** placement rejects the claim and preserves the required kind and any independent selection failure
- **AND** a missing parent declaration cannot borrow authority from an ancestor

#### Scenario: Live evidence changes after a cache hit

- **WHEN** a member is missing, linked, ignored or added without review, a direct-file declaration is opened without an exact list or a selector becomes patterned, or either manifest disappears or loses eligibility
- **THEN** both full placement surfaces fail with the offending path and repair using the shared inventory
- **AND** restoring the evidence repairs placement without requiring a build

#### Scenario: A native route imports a component in a sibling directory

- **WHEN** one open private scope lists a route, a nested component and a declaration file alongside unlisted stylesheets and guidance
- **THEN** full placement recognizes exactly the listed modules, including unimported modules, under the parent application
- **AND** ordinary structure scopes still enforce their own direct-child constraints and the closed private form still refuses extra files

#### Scenario: A module appears beside an asset

- **WHEN** an unlisted source module appears in an open application’s source tree, even inside a directory previously containing only assets
- **THEN** explicit placement and unfiltered check report the extra path and how to review or remove it
- **AND** neither a matching glob nor an asset can confer source membership

#### Scenario: A listed path crosses an ownership boundary

- **WHEN** a listed path crosses another project or package root, an excluded directory, a linked or tracked non-file ancestor, or relies on a noncanonical spelling
- **THEN** placement refuses the path and withholds the private member list
- **AND** a sibling fixture outside the member’s ancestry cannot take its ownership

#### Scenario: The name of a directory reaches a private file

- **WHEN** a relative value import selects a private file or a bare directory index, or a checked package's `main` or `module` selects that file
- **THEN** the import succeeds only from the same private application and the package entry fails
- **AND** a sibling directory's manifest cannot hide a file selected before directory lookup
- **AND** an erased import or exact package export alone does not request the runtime directory fallback

### Requirement: The full workspace verifier confirms private project identity

Successful explicit placement resolution SHALL expose the derived private project names, roots and exact sorted workspace-relative members when present. Ordinary discovery MUST omit this observation. The existing full workspace verifier MUST compare names, roots and the closest project for every member with the current Nx project graph independently of task selection before issuing its receipt. It MUST NOT launch a second scheduler or require activation.

#### Scenario: A declared owner is missing from the graph

- **WHEN** static placement succeeds but the application node is missing, ambiguous, renamed, retyped or rooted elsewhere
- **THEN** the full verifier refuses the receipt with the expected identity and location
- **AND** standalone checks make no live graph claim and ordinary discovery and focused checks remain usable

#### Scenario: The host excludes the command

- **WHEN** the project matches but a host-only task selection omits its build and tests
- **THEN** private placement and graph identity can pass without adding any project task
- **AND** neither result certifies that a host used the files

#### Scenario: An inferred project takes part of the source tree

- **WHEN** Nx assigns a listed module to a project rooted between that module and the declared application
- **THEN** the full verifier names the conflicting path and refuses its receipt even when the task selection omits the nested project
- **AND** a project in a sibling directory does not change the module’s owner
