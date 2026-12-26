## Why

A workspace could install the current Habitat verifier alongside an older
Nx task graph. The verifier then reported a missing dependency even when
Nx scheduled it. All maintained consumers can move together before 1.0.

## What Changes

- **BREAKING** Require one Bun version and one matching Nx package group
  across creation, initialization, check adoption and migration.
- Let Nx upgrade its own plugins first. Ship one Habitat migration from
  the preceding release for the generated package pins Nx leaves alone.
- Check exactly the ESLint configuration input inferred by the current
  Nx plugin, including its cache behavior.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `habitat-repository-preset` selects and verifies one toolchain.
- `external-cli-extension-boundary` follows the preset's Bun engine floor.
  Extension installation still uses the running Bun executable.

## Impact

Consumers upgrade Bun and Nx before applying Habitat's plan. The CLI and
SDK ship together. Existing product code, author-owned checks and permission
to run dependency install scripts remain with each consumer.
