## Why

Habitat qualifies the local Inngest harness against specific SDK, Bun and Dev Server versions. The repository now runs Bun 1.5.0, and the acceptance receipt still prints fixed SDK and server versions. A passing receipt must identify the tools that actually ran.

## What Changes

- Require Inngest 4.28.0 and Dev Server 1.57.0 for the local Bun 1.5.0 proof. Update the SDK's exact optional Inngest peer with the harness.
- Check the resolved SDK, Bun runtime and server executable before the native server starts. Report the observed versions.
- Keep native Serve and Connect behavior and their separate app identities. Preserve the existing server, consumer and workflow checks.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `app-runtime-realization` — identify the native versions used for local acceptance and reject a mismatched tool.
- `runtime-harness-boundary` — qualify the exact SDK peer with the new local Dev Server and Bun.

## Impact

The SDK's optional peer changes for consumers using Inngest. The root test tools, native fixture, public package tests and runtime reference change together. No CLI command, service contract, production deployment or Cloud claim changes.
