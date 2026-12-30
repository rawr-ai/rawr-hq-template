## Context

A rule can use a local policy file through a symbolic link. In an installed
workspace, editing the link target left a warm rule and its owner green while
forced execution reported a violation. A blanket `.habitat/**` input sometimes
masked this problem and reran every compatibility owner for one pattern edit.

## Goals and non-goals

Make live local policy content part of the existing cache decision. Let
unaffected checks reuse verified work. Keep Nx responsible for scheduling
and caching, and keep Catalog responsible for selection. Changes to recursive
source acquisition, discovery policy and independent approval are out of scope.

## Decisions

1. **Observe what Catalog uses.** Include the selected local declarations,
   baseline and runner content in the same ordered observation as the effective
   subjects or structure plan. Reuse admitted text and memoize shared reads
   within the request. Keep absolute checkout paths and raw content out of
   the public result. A lexical fileset alone missed changes behind links.
   A second scan would duplicate selection and could disagree with execution.
2. **Include exact files without enumerating Git.** A local instance may
   select a different direct file after a manifest edit. Observe its current
   file selection and contents even with a packaged pattern. Ask for source
   inventory only where selection requires it. Leave direct directory walks
   uncached because the native runner selects their descendants.
3. **Keep native dependencies explicit.** Pin each compatibility manifest
   with an escaped fileset so an Nx named input cannot redirect it. Keep
   discovery, ignored-inclusive local inputs, package and runtime identity,
   owner options and source coverage. Drop the blanket input. Neither folder
   proximity nor a single presumed owner captures shared policy assets.
4. **Keep approval independent.** A focused run gives fast feedback on the
   current rule. The workspace check still compares that rule selection with
   reviewed policy and verifies the required graph. A hit cannot approve an
   edit or replace the full check.

## Risks and trade-offs

- Extra work on a hit → reuse each admitted input and the existing observation
  batch. Compare cold, warm and edited tasks against the published pair.
- Outdated graph inputs → test a retarget followed by a second content edit.
  An incomplete observation prevents reuse for the affected selection.
- False confidence from a green test → compare ordinary warm results with
  native violations and uncached execution. Keep named, unrelated and shared
  inputs in the comparison.

## Migration plan

Upgrade the CLI and SDK together. No changes to owner declarations or
approval files are required for this fix. If a cache discrepancy reappears,
rerun the affected checks without cache while correcting it. Restoring a
broad input alone cannot repair the linked-file case.
