---
name: habitat-platform-authority
description: >-
  Route Habitat platform decisions such as “where does this change belong?”,
  “change what the generator creates”, “which authority wins?”, “how does the
  runtime realize an app?”, “can we lift this consumer pattern?” or “which
  steward or vendor skill applies?” For edits to one generated application,
  follow its installed guidance.
---

# Habitat Platform Authority Router

Use this skill to reach the owner and current authority before designing or
implementing Habitat platform work. It is a decision router, not a source of
architecture, runtime, vendor, package-version, or release truth.

## First Route

**For generated code, check what should change.** For example, should one
Greeting application get a new command, or should every new example get it?

- **Change this application.** Start in the generated project. Read the
  affected topic and service `AGENTS.md` and `habitat.toml` files. Match each
  selected blueprint version to the installed SDK rules and use the local
  CLI and SDK guides. If a matching skill is missing, use the selected rules
  and package READMEs. Recheck installed versions and blueprint selections
  after an upgrade.
  Continue in the application without following the platform route below.
- **Change what Habitat generates.** Follow the platform route below for
  `@habitat-ai/cli`. The [CLI router](../../../apps/habitat/AGENTS.md)
  identifies the example and service generators. Author Experience owns
  their templates and generated instructions.

### Find the platform authority

1. Resolve the repository boundary through [the repository router](../../../AGENTS.md)
   and [the Habitat/Rawr/Marketplace split](../../../AGENTS_SPLIT.md).
2. Use [the Nx agent workflow](../../../docs/process/NX_AGENT_WORKFLOW.md) and
   `bunx nx show project <project-name> --json` for workspace and project truth.
3. Read [the governing design philosophy](../../../docs/system/HABITAT_DESIGN_PHILOSOPHY.md),
   [the canonical architecture](../../../docs/system/HABITAT_ARCHITECTURE.md),
   [runtime realization](../../../docs/system/HABITAT_RUNTIME_REALIZATION.md),
   [Habitat authority](../../../.habitat/AUTHORITY.md), and
   [authority ontology](../../../.habitat/AUTHORITY-ONTOLOGY.md) for the affected
   boundary.
4. Read the accepted [runtime specification](../../../openspec/specs/app-runtime-realization/spec.md)
   and [harness boundary](../../../openspec/specs/runtime-harness-boundary/spec.md)
   for implemented runtime contracts. The live
   [deferred-capability handoff](../../../docs/projects/habitat-runtime-realignment/deferred-capabilities.md)
   owns parked work and its reactivation gates, not another runtime sequence.
5. For post-release SDK recovery, read the
   [assessment and evidence](../../../docs/projects/habitat-sdk-recovery/README.md).
   This is not an admitted repair plan; it records the historical-frame and
   skill-development prerequisites before implementation.

## Authority Order

On conflict, apply this order:

1. Current explicit owner intent for the task, within the repository boundary.
2. Repository-local canonical design philosophy, architecture, runtime
   realization, and Habitat authority/ontology, each within its named scope
   and read with explicit section-level amendments.
3. Accepted OpenSpec specifications and any active change for its explicitly
   named amendments and execution sequencing; never as a whole-file replacement.
4. Pinned installed vendor source for exact mechanics.
5. Current code and tests as implementation evidence.
6. Consumer repositories and dated external documents as directional evidence
   only.

Do not copy package versions, hashes, vendor algorithms, or specification text
into this skill. Follow its links so those facts keep one owner.

## Decision Keys

- **Owner split:** reusable platform machinery and law belong to Habitat;
  downstream domain behavior and app composition belong to Rawr; curated
  agent-plugin content and governance belong to Marketplace. Cross only through
  versioned data or ordinary released package interfaces.
- **Realization spine:** `definition -> selection -> derivation -> compilation
  -> provisioning -> mounting -> observation`.
- **Consumer proto-lift:** trace the exact behavior oracle, map it to a named
  Habitat owner and active task, freeze only generic assertions, re-author under
  Habitat law and pinned vendor idioms, prove and release the Habitat artifact,
  migrate the consumer, then remove only the superseded prototype. Never lift
  product wiring, product policy, helper topology, or an unimplemented adapter
  claim.

## Role And Skill Routing

- Use the [Habitat stewards runbook](../../../docs/process/runbooks/HABITAT_STEWARDS.md)
  to choose and commission a native role for the decision and its evidence.
  Bring missing, stale or overlapping skill routes to Platform Skills.
  If the wrong pointer comes from a guide or generator, Author Experience
  fixes it and Platform Skills checks discovery again.
- Route uncertain kinds, layers, relationships, rule scope, or destination
  shapes to `habitat-designer` before implementation.
- Route an accepted blueprint slice, root-topology migration, or known
  structural violation burn-down to `habitat-engineer`.
- Load vendor skills only for the concrete vendor boundary in the current
  task. They refine mechanics but cannot redefine Habitat owners, ontology, or
  lifecycle.
- Select lifecycle and workstream stewards only for the task-scoped process
  they own. Do not turn a vendor skill or steward into standing semantic
  authority.

If the owner or authority still conflicts after following the chain, stop at
the conflicting claims and ask for an owner decision rather than inventing a
hybrid.
