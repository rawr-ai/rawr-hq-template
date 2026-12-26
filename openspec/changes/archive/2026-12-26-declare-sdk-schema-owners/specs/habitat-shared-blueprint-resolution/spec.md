## ADDED Requirements

### Requirement: Both SDK producer projects select complete structure rules

The Habitat repository SHALL select `runtime-schema@1` for the private
runtime schema adapter and `terminal-sdk@1` for the public SDK. Each SHALL
have one project anchor, one enforced structure rule and one owner in the
existing Nx schedule. The SDK SHALL carry both definitions and their runner
assets through the ordinary policy pack while preserving existing member
bytes and paths. Installation alone SHALL NOT select either instance.

#### Scenario: The producer checks both projects

- **WHEN** Habitat resolves its own project and policy graphs
- **THEN** `runtime-schema` at `packages/core/runtime/schema` remains a package-less project with no private project dependencies
- **AND** `@habitat-ai/sdk` at `packages/core/sdk` retains its existing public faces and private assembly edges
- **AND** each project check reaches its own selected structure rule

#### Scenario: The installed rules distinguish support files

- **WHEN** a repository selects both definitions from the installed SDK
- **THEN** the private adapter admits TypeScript helpers and tests and rejects a package manifest
- **AND** the SDK admits typed modules and the existing web and restricted-build assets in their own fixture locations
- **AND** a mixed asset in a similarly named or nested ordinary fixture fails with its path and the selected rule
- **AND** removing the misplaced files restores a passing check
