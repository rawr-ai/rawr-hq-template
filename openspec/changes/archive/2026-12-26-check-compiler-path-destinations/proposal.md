## Why

A production file in the installed greeting workspace re-exported a type from a package name. The inherited TypeScript configuration redirected that name into the resource's test directory. TypeScript found the declaration, yet the unfiltered CLI and uncached workspace check both passed. The source file itself never changed.

## What Changes

- Ask TypeScript for the local destinations of production references under the caller's nearest workspace configuration, including relative inheritance and `baseUrl`.
- Diagnose a resolved support file at the production caller. Keep type-only imports independent from executable fallbacks.
- Share canonical configuration inputs within each full placement check. Leave discovery, focused repair and the existing project graph intact.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `habitat-shared-blueprint-resolution` extends production source ownership to local compiler path destinations.

## Impact

The catalog uses the TypeScript dependency already installed. Consumers can fix the mapping or move the implementation to a selected production project. There is no additional author declaration, scheduler or external configuration loader. Tracking remains with HAB-190.
