## Context

The SDK exports a native Inngest harness. Its optional peer is exact so the client and the app share the runtime qualified by the harness. The existing local acceptance uses a native Dev Server, installed from the root dependency. An installation with scripts disabled can leave a launcher in that location. A manifest alone cannot prove that the native engine ran.

## Goals / Non-Goals

- Prove that the local proof ran with the same versions named in the release.
- Preserve retry, replay, cancellation, telemetry and shutdown across Serve and Connect.
- Leave hosted delivery and production lifecycle qualification outside this change.

## Decisions

Read the root pins at fixture startup. Compare Bun's runtime version and the SDK resolved from the fixture with those pins. Check the installed engine path before executing its version command. Accept the numeric release with an optional native build hash. Reuse the same executable for startup and carry those observed versions into the receipt. A hardcoded version or the version of the installer package could describe a different executable.

Keep the exact optional SDK peer and the consumer's peer identity check. An expanded range would admit versions outside this proof. The two native transports continue to use different local app IDs.

## Risks / Trade-offs

- An upstream change to version output will fail the fixture. Inspect the reported version before changing its parser.
- An app using the exact prior SDK must upgrade its Inngest dependency alongside Habitat. Leave existing projects on their working pair until the owner migrates them.
- Local replay and telemetry verify the exercised paths. They provide no claim about Cloud or production.

## Migration Plan

Qualify the prior combination, change Bun and the server separately, then qualify the new SDK with the selected pair. Run the strict packed consumer and the repository gates. Release the changed optional peer on the next minor SDK and CLI line. To roll back, select the previous released pair with its prior Inngest version.
