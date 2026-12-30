# Habitat Catalog Service Router

## Purpose

- Resolve local Habitat authority and check admitted rule applications.

## Scope

- Applies to `services/catalog/**`.
- This service owns Habitat blueprint and instance admission semantics.

## Boundaries

- Consumers cross only through the public client. The service does not select
  providers, mount a runtime, or expose a composite CLI.
- The host supplies ready provider-neutral evaluation and source-inventory
  resources. The service owns application selection, rule meaning, and
  aggregate outcomes.
- The service enumerates exact authority paths from its bound workspace. Callers
  provide no repository visibility or authority classification input.
- A present version 2 registry contributes closed compatibility rules to the
  same check operation. Compatibility facts remain distinct from version 3
  instance applications and create no second runtime.

## Behavior

- The catalog module resolves closed version 3 local authority and reports all
  bounded admission failures as a rejected result.
- A full check and an explicit `catalog.resolve({ placement: true })`
  evaluate the pack's location constraints against selections and current
  source. Package entries, relative references, used private imports and
  local TypeScript mappings share the closest production owner decision.
  Read each caller's nearest configuration, direct TypeScript build
  configurations and their local relative bases once. Use explicit output
  layouts to identify source addresses behind package entries. Leave actual
  emission to the package build. Keep configuration file lists and plugins
  out of source discovery.
  Give the TypeScript compiler only live paths and canonical production
  text from this workspace. Keep the Git observation request-local.
  Share native structure admission between
  placement and evaluation. A qualified local structure can name exact
  repository tools and tests. Only the shipped pack grants production
  ownership. Report placement issues alongside application results.
  Discovery and focused checks remain available to diagnose a broken
  workspace.
- `catalog.check` executes selected Grit `check` and native Habitat structure
  applications from both admitted authority generations. One request-local
  Git-visible source inventory supplies version 2 exact-path coverage and
  version 3 definition-owned literal/star root patterns; both resolve only to
  canonical live regular files under their admitted roots. Unsupported modes
  refuse instead of skipping. A version 3 application fails setup when its
  bounded root-pattern union is empty. For those unions, check and observation
  count each distinct subject once and charge the argument the evaluator will
  use. A root-pattern union receives a workspace scope only if every subject
  is a file.
  A direct directory keeps the whole union on absolute paths so Grit applies
  the same ignore rules. Direct-only and compatibility calls also keep their
  absolute paths. Grit applications share a provider batch only when their
  ordered absolute paths, subject kinds and workspace scope match. Each
  application keeps its own report.

## Concepts

- A **blueprint** defines reusable rules and instance vocabulary. An
  **instance** binds that vocabulary to one repository owner. An
  **application** is one resolved instance/rule pair.

## Flow

- Ready filesystem, path, rule-evaluation, and source-inventory capabilities
  descend through service context. The catalog module curates them, grouped
  handlers sequence observation, and pure module policy owns admission,
  selection, and result decisions.

## Interfaces

- `src/client.ts` is the sole public caller face. The private catalog contract
  exposes `resolve`, `check` and `observe`. The last accepts an ordered list of
  owner or focused rule selectors. It reuses check preparation without running
  rules. Each digest covers the selected local authority, runner content and
  effective subjects or structure observations. Direct files need no Git
  inventory. Selections that need Git share one inventory. Return `null` for
  each selection that cannot be observed completely.
- The client exports an opaque `serviceRuntimeExport` for managed composition.
  Its ready projection supplies the filesystem and path capabilities alongside
  rule evaluation, source inventory, workspace scope and policy pack config.
  The SDK binds the completed router. Explicit `createClient`
  remains the native Promise caller face outside managed execution. The
  `parseResolveResult` and `parseCheckResult` decoders check unknown native
  command results with the original Catalog schemas.

## Routing

- [[../AGENTS|Service packages router]]
- [[src/service/modules/catalog/AGENTS|Catalog module router]]

## Validation

- Run `bunx nx run @habitat-ai/catalog-service:typecheck`, `:test`, and `:build`.
