## Context

Nx looks up strings in the project's named inputs before treating them as
paths. A name can therefore redirect a glob. A second rule with a broad
acquisition root may still cause the owner to run, hiding the problem.
Once Nx omits the task, its subject observation cannot recover the edit.

## Goals / Non-Goals

Keep a path authoritative through projection, selection and verification.
Preserve native named inputs for authors. Keep the preset command,
acquisition boundaries, Catalog and the evaluator unchanged.

## Decisions

1. Project policy paths with Nx's explicit `fileset` form. Escape literal
   filesystem paths once. Keep authored selectors as patterns. Avoid a
   separate scan for conflicting names. That scan would have to reproduce
   resolution of both workspace and project configuration.
2. Retain ordinary and ignored-inclusive filesets as distinct inputs.
   Combine the focused inputs for each owner in deterministic order. Pass
   shared runtime observations through once. Use the same projection in
   the independent verifier.
3. Preserve recursive acquisition. A closed directory can reject an added
   Markdown file even when a sibling selector mentions only TypeScript.
   A new file can also make a dangling subject link resolvable. A direct
   manifest says nothing about those children.
4. Retain the shared catalog inputs on each rule. A change to either
   manifest can change discovery for both rules. A source edit outside
   a sibling's acquisition and other inputs leaves that sibling reusable.

## Risks / Trade-offs

The serialized graph changes and may have a cold first run. Test a repeat
and a repaired input against the installed pair. Run the real affected
command for a cross-project edit. A passing full check alone cannot prove
that the affected command selected the right project.

## Migration Plan

Upgrade the CLI and SDK together. No changes to named inputs or approved
policy are required. A consumer with a manual target override can use the
ordinary full check to identify drift and restore the inferred target.
