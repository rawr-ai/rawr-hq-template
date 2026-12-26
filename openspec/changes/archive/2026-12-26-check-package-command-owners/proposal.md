## Why

A reviewed documentation tool can become an installed command with a single change to the root package manifest. All selected tools and apps still pass. A user installing that command now runs code outside any application.

## What Changes

- Check the first file selected by a package command against the resolved application that owns it. Honor a registration at the repository root and a registration inside an app.
- Reject absent, displaced, aliased and non-application targets in the ordinary checks. Identify the registration, target and repair.
- Leave the native registration as the single declaration of the command. Keep targeted checks and discovery available for repair.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `habitat-shared-blueprint-resolution` checks direct command ownership during full placement.
- `habitat-repository-preset` uses the same decision on an ordinary run, including after a cache hit.

## Impact

The catalog service and its callers gain a placement diagnostic. No additional build, SDK pack format, rule runner or user configuration is required. The rest of HAB-190 covers arbitrary source, script and import reach, including the source behind a generated target.
