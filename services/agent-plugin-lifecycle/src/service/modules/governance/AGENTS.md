# Agent Plugin Governance Module Router

## Purpose

- Expose current-main record, selection, and transition operations without relocating the
  authorities or shared model that those operations use.

## Scope

- Applies to the governance capability in this module directory.

## Boundaries

- Marketplace's reviewed record owns desired plugin membership; exact Git objects
  own the selected bytes. Governance does not become either authority.
- The service model owns shared selection representation and policy. This
  module owns its operation DTOs, handlers, results, issues, and operation
  policy.
- Exact-content mechanics enter through the module-curated content-workspace
  resource. The selection handler sequences that resource directly rather than
  receiving a reader or repository facade.

## Behavior

- The module encodes or validates versioned record input and uses the shared
  selection model to resolve an explicit content locator against exact Git
  content, returning the operation result or issues.

## Concepts

- A **current-main record** is Marketplace's versioned declaration of desired
  membership. A **content locator** identifies the reviewed record to resolve;
  a **selection** binds that declaration to exact Git content for lifecycle
  policy.

## Flow

- A caller submits record bytes, a record body, a locator, or a locator with
  trusted CI event evidence. The handler applies policy to typed
  content-workspace observations and returns the result through its contract.

## Interfaces

- The operation boundaries are `currentMainRecord`, `currentMainSelection`,
  and `currentMainTransition`. `module.ts` curates the ready content-workspace
  resource for its routes. Each handler owns its observation order and policy
  application.

## Routing

- [Agent Plugin Lifecycle service router](../../../../AGENTS.md)
- [Provider convergence module](../providers/AGENTS.md)

## Validation

- Run `bunx nx run @habitat-ai/agent-plugin-lifecycle-service:typecheck`.
- Run `bunx nx run @habitat-ai/agent-plugin-lifecycle-service:test` for current-main record,
  selection, schema-boundary, and context-boundary behavior.
