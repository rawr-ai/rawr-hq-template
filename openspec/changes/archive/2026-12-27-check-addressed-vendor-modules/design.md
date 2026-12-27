## Context

A package export can run a file with no application caller. Even an uncached
check of the generated greeting app accepts a root export to a vendor file.
A relative import from another project can fail an Nx boundary check, but an
export from `src` to its own `vendor` subtree passes that check too.

## Goals / Non-Goals

Check local module destinations using the catalog's existing ownership rules.
Keep discovery, project boundaries, Grit subjects and the set of application
sources unchanged. Script interpretation, public subpath visibility, custom
loaders and arbitrary build provenance remain separate questions.

## Decisions

Keep two roles distinct. A discovered file can supply a manifest or compiler
input. A destination can require a decision even when discovery skipped its
directory. An enclosing project cannot lend its role to excluded code.

Use the existing package fields and [export patterns](https://nodejs.org/api/packages.html#subpath-patterns).
Match patterns against names in the request's Git inventory and verify live
candidates. For a concrete reference, check the address even if Git has no
entry. Keep filesystem observations in catalog middleware and resolution on
the closed policy host. Never load a vendor file to decide who owns it.

Retain both the literal runtime destination and the compiler result.
[TypeScript can select a declaration](https://www.typescriptlang.org/docs/handbook/modules/reference.html#file-extension-substitution)
while [Bun loads a different file](https://bun.com/docs/runtime/module-resolution).
Share the existing production owner decision and explicit TypeScript output
projection. A filename, broad build glob or successful prior build supplies
no source identity on its own.

Check the relative value import `./vendor/marker` against Bun's file and
index order. A type-only reference needs only its declaration. Bun 1.5
rejected the same extensionless targets in explicit package maps. Keep
the two lookup rules separate. A case-insensitive filesystem can also
resolve `Vendor` to `vendor`. Probe missing spellings while preserving
discovered projects and their canonical names.

## Risks / Trade-offs

A second directory walk could pull unrelated dependencies into every check.
Limit filesystem work to addressed candidates. A missing tracked file can
remain in the inventory. Verify presence before reporting it. Keep ignored
and linked concrete targets accountable without reading through a link.

A native package may load installed dependencies or generated modules. Keep
those controls and the exact supported output mapping. Do not infer a new
builder or extend the rule to other excluded trees.

## Migration Plan

Move the source under its selected production owner or remove the reference.
Repeat the ordinary workspace check without clearing caches. A rollback
restores the previous CLI and SDK pair and frozen lock together.
