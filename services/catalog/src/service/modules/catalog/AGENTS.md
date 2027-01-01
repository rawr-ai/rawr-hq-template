# Habitat Catalog Module Router

## Purpose

- Admit local Habitat authority, resolve applications, and check their rules.

## Scope

- Applies to the catalog module's contract, model, middleware, and operation handlers.

## Boundaries

- Module middleware owns shared current-catalog filesystem observation. Router
  handlers own operation-specific I/O and sequencing. Module policy owns
  deterministic classification, schema admission, path semantics, duplicate
  refusal, application resolution, selection, and result meaning.
- The module consumes ready evaluator and source-inventory resources but does
  not select or construct providers or persist a catalog. The admitted version
  2 subset resolves into the same provider-neutral runner model as version 3.

## Behavior

- `resolve` returns a closed resolved/rejected result and never hides expected
  repository, parse, schema, or semantic failures as defects.
- Middleware discovers manifests at canonical directories and supplies a
  lazy source observation. Policy compares the selected pack's locations
  with live Git-visible paths. Both `resolve` with placement requested and
  an unfiltered `check` use the same decision. Preserve focused evaluation
  for repairs and keep the filesystem observation out of the public result.
- `check` intersects selectors over version 3 applications and distinct
  version 2 compatibility rules, then evaluates both through the same Grit and
  native Habitat structure paths. Compatibility Grit acquisition is narrowed
  to live regular files matching its exact-path coverage. Pass each selected
  subject's absolute path and kind directly to the evaluator. Batch only when
  the ordered paths, kinds and workspace scope match.
  For a root-pattern union, inspect direct subjects before pricing.
  If any is a directory, price and send the whole union as absolute paths.
  Otherwise pass the workspace root and use the evaluation resource's
  `scopedSubjectPath` for both check and observation. Provider results must match
  the requested cardinality, identity and order.
- `observe` reuses the texts admitted for each application's declarations,
  baseline and structure. Include the selected Grit pattern even when no
  files match. For installed rules, bind the admitted blueprint and runner
  text to the package name, version and package-relative paths. Keep these
  identities distinct from local paths. Share reads and failures across
  selectors within one request. Include current direct files even for
  packaged rules. Only inventory-dependent applications share
  the lazy Git read and its failure. Keep source text and absolute paths out
  of the observation result.

## Concepts

- Authority paths, resolved applications, and mechanical findings are observed
  facts interpreted by pure catalog policy.

## Flow

- The module middleware derives one request-local current-catalog capability
  from the service base. Terminal curation projects that capability plus the
  evaluator, inventory, filesystem, path, and workspace-root values needed by
  the resolve and check operations. The check and observe operations share
  one router leaf to keep subject preparation private.

## Interfaces

- The module exposes only its contract and composed router to the service root.

## Routing

- [[../../../../AGENTS|Habitat service router]]

## Validation

- Run the Habitat service typecheck, behavior tests, and build.
