## Context

The SDK now packages 43 versioned definitions in 19 directories. Each instance selects one definition from its own project. Structure verifies the chosen interior. The repository also needs to know which projects can occupy each production location.

Removing a provider's manifest eliminated its rule applications. A local check for a missing file detected deletion but accepted a valid copy-editing blueprint in its place. Withdrawing the enclosing resource also left the providers passing. These are independent projects with their own checks. A parent must never implicitly apply a child's rules.

## Goals / Non-Goals

Give authors one diagnostic for a wrong or missing production selection, including an occupied provider location with no selected resource. Keep the normal project manifest, location-independent focused checks, topology inside the project and the approval of required checks. No package name, machine path, app name or owner list in the evaluator.

This check decides where independently declared projects belong. Detecting every unowned source file, distinguishing repository support, and following a public export or import to its source need additional evidence. No role assignment here licenses a production import. No deployment behavior changes.

## Decisions

### One location declaration per kind in the SDK pack

Protocol 2 groups the current ordered members by id. Each group specifies ascending exact versions and a placement. Expand the canonical member paths once on admission. The first version lives at the root and each successor has its own version directory. Group the versions at the pack boundary because every supported version of a kind has the same placement. Validate all definitions and assets exactly as before. Reject invalid or ambiguous placement, input paths and unknown versions. Install the CLI and SDK together.

A placement has a sorted list of paths. A literal matches exactly and a whole-segment star consumes one project name. A parent makes a path relative to an independent primary kind, as for providers beneath a resource. A tooling definition such as the Nx projection makes no application claim. The pack supplies the permission and the repository supplies the selection. The path can trigger a demand for evidence but never selects a kind. The public CLI and the SDK derive no runtime privileges from occupying a location.

The grouping reproduces every current identity and path while avoiding 43 separate copies of location rules. It leaves historical blueprint files unchanged. A separate per-repository project inventory would let policy disappear with the missing manifest. An overlay can narrow a family inventory but cannot authorize an unrelated selection.

### Check the selection and the occupied location independently

Compare a selected kind to its permitted locations and the declared location to the exact packaged kind and version. Check for an independently selected parent and require a child selection where the source inventory establishes an occupied project below a mount. A direct file beside provider directories may be shared implementation or proof owned by the family. A service family has no service identity of its own. Retain the valid single service or family member arrangements.

Use the existing repository observation. Limit the return size, present stable paths and name the expected owner and repair. Keep the complete application reports so a placement error cannot obscure the results of existing laws. Preserve ordinary discovery and selector-based checks for repair. Missing inventory fails the full check.

### One ordinary Nx verifier

Enable the same decision in the existing uncached workspace verification. Resolve once for the graph and its verification. A file created after a successful run must still be observed even if every owner's check is cached. Do not nest schedulers or start one extra repository check per owner. The source producer runs the version it has installed. Verify the candidate independently and only change the producer's pinned executor when the new matching pair is released.

## Risks / Trade-offs

- A historical law test can deliberately combine several instances of one platform singleton. Retain its positive application assertions and identify every intended placement conflict. Exercise clean unfiltered success on canonical examples as well.
- A directory enumeration alone can mistake service-family tools for application source. Confine the first occupancy test to independently governed children. A broader file inventory needs separate positive support evidence.
- A stale project graph can disagree with the current tree. Use the live Git observation in the uncached verifier. Keep missing selections and disconnected checks independently detectable.
- An old CLI rejects an unfamiliar pack. Both products already move as a fixed pair. Check their installed identities, and roll them back together.

## Migration Plan

Qualify the installed pair against the producer and an independently generated workspace. Keep the CLI dependency fixed to the same SDK version. Compare the source and installed assets with an independent inventory. Review proposed moves with the owners of existing workspaces before publishing the combined capability. Keep the existing producer pin until an ordinary registry install of the new pair succeeds. Restore the previous CLI, SDK and lockfile together if adoption fails.

## Open Questions

What independent evidence qualifies a repository tool, a private family file or a test as support? How do we follow conditional public exports, generated artifacts and platform-specific entrypoints to the same owned source? These require separate coverage beyond project locations.
