## ADDED Requirements

### Requirement: Ordinary placement distinguishes check inputs from application sources

The generated workspace SHALL remain usable without a production project. The installed check caller and active workspace ESLint configuration SHALL retain their repository roles, including when a local wrapper calls the checker. These controls MUST NOT authorize neighboring files or production reuse. A cached policy selection MUST NOT conceal a new unowned source.

#### Scenario: An installed workspace changes without adding a project

- **WHEN** a workspace with a successful ordinary check gains an unowned worker in a new directory
- **THEN** the installed CLI and ordinary check identify the same source and remedy
- **AND** removing the worker restores success without resetting caches

#### Scenario: A repository role changes

- **WHEN** a repository owner expands a local role to include a new helper
- **THEN** the ordinary check requires review of the changed overlay
- **AND** reviewing the intended change grants no production rights and does not implicitly admit any sibling

#### Scenario: A required source disappears outside the cached rule's coverage

- **WHEN** a reviewed structure requires a repository file and the author deletes that file without changing a covered cache input
- **THEN** the full CLI and ordinary workspace checks identify the missing path even on a rule cache hit
- **AND** restoring the file restores the previous verdict without clearing the cache
