## Why

The installed checker can report success after a provider loses its manifest. A valid rule for checking prose can replace the provider at the same path. The public SDK and the private schema adapter also pass their local layout checks if an author moves the whole project under tooling. Authors need to see where to put a project and which declaration to restore, even if the error removed the last matching rule.

## What Changes

- Place each shared kind's location and exact versions together in the selected SDK's closed pack. Keep the existing blueprint assets and their independent version selection.
- Check that a project in a production location selects the packaged kind for that location. Check the reverse for a selected shared production kind. Require an occupied provider directory and its enclosing resource to have their own selections.
- Apply the same catalog decision in an unfiltered standalone check and the existing uncached workspace verifier. Keep discovery and focused checks usable for repair.
- Preserve the empty bootstrap, the independent check approvals, private provider-family helpers, service namespaces and selected repository tools. Keep later source classification, executable references and producer adoption separate.
- **BREAKING** Replace the SDK policy pack’s flat version-one list with protocol 2. The CLI admits only a matching pack. Existing selected blueprint files keep their exact bytes and locations.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `habitat-shared-blueprint-resolution` adds production placement to the selected policy pack and the full catalog check.
- `habitat-repository-preset` verifies that placement once alongside existing workspace approvals.

## Impact

The fixed CLI and SDK pair change the policy pack format together. Consumers retain their existing manifests. Authors who selected a production kind outside its supported location will receive a diagnostic. The active workspace continues to use the last released pair until the combined capability is qualified. No product-specific path list, nested scheduler or new owner declaration is required.
