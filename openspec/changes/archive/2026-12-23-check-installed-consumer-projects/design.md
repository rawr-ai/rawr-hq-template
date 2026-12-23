## Context

The platform can check a single TypeScript program. Downstream workspaces
can have several programs with different JSX, ambient types and references.
Forcing them into one program both missed tests and rejected valid browser
code during qualification.

## Goals / Non-Goals

An author can install a plugin, import it in an app and catch a dropped SDK
Effect before committing. Existing projects retain their tool choices. This
change leaves deployment selection, editor preferences, hook activation and
published runtime dependencies with their current owners.

## Decisions

1. Use explicit Bun workspace patterns for each implemented package root.
   Preserve custom patterns and exclusions. Evaluate Bun workspace patterns
   against both disk and the staged Nx Tree before writing the manifest.
   Bun can install ignored packages that Nx omits from its project graph.
   Membership alone grants no blueprint selection or runtime authority.
2. Put the Effect command and cache inputs in Nx target defaults. Keep the
   check dependency local so unrelated inferred scripts stay unscheduled.
   Declare both on each generated package, including the resource whose provider
   has a nested Nx project. TypeScript still builds from its original inputs.
   The Effect compiler checks the editor project after upstream declarations
   exist. Test edits and provider edits must invalidate that check.
3. Recognize the existing preset and extend only its owned settings. A custom
   check, a consumer-managed compiler or an edited project can opt out of
   diagnostics without freezing an otherwise recognized predecessor SDK pin.
   Preserve user-selected dependency ranges. Existing projects can opt in
   using the documented target after reviewing their TypeScript inputs.
4. Use the native Nx migration result for next steps. Nx compares root
   dependencies when deciding to install. Membership and child-only edits
   therefore need an explicit Bun install. An ordinary migration with a new
   compiler dependency still uses the default Nx install.

## Risks / Trade-offs

Project checks add cold work. Nx caches successful checks within the project
boundary. A warm-cache negative control must still report the discarded
call. Unrecognized compiler configurations stay with the consumer. The
guide shows how to verify editor selection and adopt a project manually.
Restore the previous manifests, lock and project configs together to undo
an upgrade.
