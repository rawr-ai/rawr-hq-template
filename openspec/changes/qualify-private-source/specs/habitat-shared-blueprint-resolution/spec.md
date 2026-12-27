## ADDED Requirements

### Requirement: Private source belongs to one declared native application

Full placement SHALL grant private production membership only through an enforced qualified local overlay with an adjacent version-three structure document and explicit `sourceRole = "private"`. The scope MUST be a closed literal `<project>/src` directory with a nonempty set of distinct required direct source files and no other selectors. The exact parent MUST have canonical Git-visible `project.json` and `package.json` declaring a named application and a named private package. The role MUST NOT create a packaged kind, public face, command, task or host selection.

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

- **WHEN** a member is missing, linked, ignored or added without review, a selector becomes open or patterned, or either manifest disappears or loses eligibility
- **THEN** both full placement surfaces fail with the offending path and repair using the shared inventory
- **AND** restoring the evidence repairs placement without requiring a build

### Requirement: Private source keeps its boundary across observed addresses

Full placement SHALL check private members as production callers. It MUST authorize each observed private destination only for production members of the same scope. It SHALL reject production references to repository support and keep private files ineligible as targets of checked package entries. The check SHALL retain existing resolution of literal, substituted, type and runtime addresses.

#### Scenario: A private module is also a compiler input

- **WHEN** a sibling and a foreign production caller reach the same private helper
- **THEN** the sibling succeeds and the foreign caller fails even if the helper is already a compiler input
- **AND** relative paths, query variants, local package imports and TypeScript paths resolving to that destination give the same result
- **AND** a bare name alone cannot establish a crossing when the destination lies outside the observation

#### Scenario: A runtime module uses test support

- **WHEN** a private module imports a tool or test through a local alias
- **THEN** placement identifies the caller, reference, resolved target and repair
- **AND** production observation does not need to read test or tool callers

#### Scenario: A compatibility root skips ordinary module checks

- **WHEN** the private parent adds exports, main, module, browser, types, typings, bin, directories.bin or an implicit root index module
- **THEN** both placement surfaces reject the face even outside reserved roots, with or without a compatibility owner and even for absent build outputs
- **AND** an observed module entry or command from the workspace root or a selected or reserved production package targeting private source also fails

### Requirement: The full workspace verifier confirms private project identity

Successful explicit placement resolution SHALL expose the derived private project names, roots and exact sorted workspace-relative members when present. Ordinary discovery MUST omit this observation. The existing full workspace verifier MUST compare names and roots with the current Nx project graph independently of task selection before issuing its receipt. It MUST NOT launch a second scheduler or require activation.

#### Scenario: A declared owner is missing from the graph

- **WHEN** static placement succeeds but the application node is missing, ambiguous, renamed, retyped or rooted elsewhere
- **THEN** the full verifier refuses the receipt with the expected identity and location
- **AND** standalone checks make no live graph claim and ordinary discovery and focused checks remain usable

#### Scenario: The host excludes the command

- **WHEN** the project matches but a host-only task selection omits its build and tests
- **THEN** private placement and graph identity can pass without adding any project task
- **AND** neither result certifies that a host used the files
