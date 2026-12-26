## Why

A production import can keep its spelling while a package redirects it into test code. Changing only two private mappings in a generated application changed both values under Bun. The packed CLI and the uncached workspace check still passed.

## What Changes

- Follow a production reference through the nearest package's private import map. Check the local sources selected by the name and the applicable type or runtime alternatives.
- Keep unused mappings, external packages and references made only from tests outside the production check.
- Report the production caller, written name, destination and repair. Use the same observation as direct imports.
- Exercise native resolution and both ordinary installed checks on a registration change, cache hit and repair.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `habitat-shared-blueprint-resolution` covers local source reached through a used private package import.

## Impact

The catalog already observes package metadata and production source. No new workspace declaration, dependency, process, or command is needed. TypeScript config mappings and generated provenance have distinct inputs and remain separate questions.
