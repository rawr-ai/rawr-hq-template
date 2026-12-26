## Context

A prior workspace exposed task dependencies as strings. The installed
Nx release exposes objects. The current ESLint plugin also marks its
configuration files as always included in the cache key. A check can
require the right path and still lose this guarantee if it accepts a
different input shape.

## Goals / Non-Goals

An author should get the same verified workspace by creating it or
upgrading it. Habitat does not manage independent Nx Cloud versions,
choose an author's deployment policy or generate an upgrade for every
historical release.

## Decisions

Use Bun 1.5.0 and Nx 24.2.1 for Habitat 0.29.0. Read the same-version
plugin names from Nx's own migration group. Validate declared companions
without installing unused ones. Preserve independently versioned members.

Finish the [Nx migration](https://nx.dev/docs/features/automate-updating-dependencies)
first. Each planning command writes the same file. Preserve a pending plan
before creating another. The Habitat package group moves root CLI and SDK
selections. Its migration moves exact 0.28.2 pins in recognized generated
packages, leaving customized declarations for review.

Require the inferred ESLint fileset with `always: true`. The existing input
comparison can check that object directly. Leave task edge verification
on the current Nx representation.

## Risks / Trade-offs

An older toolchain must be upgraded before setup succeeds. A mixed
installation can survive an edit to one manifest, so verify the resolved
tools with `bunx nx report` and run the ordinary checks. Restore manifests,
configuration and the matching lock together if the upgrade fails.
