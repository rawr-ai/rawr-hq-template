## Why

A resource can compile a private test and expose its JavaScript under a browser
condition. The direct source check sees an excluded output path. In a generated
workspace both ordinary checks passed and a browser import loaded the test.
Compiling a test is legitimate. Publishing it as production code changes the
ownership requirement.

## What Changes

- Check the source address behind a package entry when an explicit local
  TypeScript output layout identifies it. Keep the existing owner decision.
- Name the declaration, output path, input path and repair. Let an author fix
  just the export while keeping the test and its build.
- Keep installed builds responsible for demonstrating what actually ships.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `habitat-shared-blueprint-resolution` follows declared package entries back
  through explicit TypeScript output layouts.

## Impact

The catalog can use the compiler and source observation it already has.
Consumers keep their native manifests, compiler configuration and Nx checks.
HAB-190 owns the source decision. HAB-204 covers compiled release helpers.
