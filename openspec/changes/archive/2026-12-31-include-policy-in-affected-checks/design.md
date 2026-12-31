## Context

A compatibility rule owned by A reads tests in B. With the default
[Nx task selection](https://nx.dev/docs/features/ci-features/affected#how-nx-selects-affected-tasks),
editing B can affect A's policy while leaving A's `check` inputs unchanged.
The edge from A's check to its policy only helps when Nx schedules that check.

## Goals / Non-Goals

Let the unchanged affected command surface the cross-project violation.
Keep approval, rule inputs, Grit execution and the repository's own
custom CI configuration unchanged.

## Decisions

Request `nx affected -t build,check,test,check:policy`. This lets Nx select
the policy by its own inputs. A policy already scheduled as a dependency
has the same task identity. A second command would build another task
graph. Widening the parent check's inputs would schedule unrelated work.

Use the [package migration](https://nx.dev/docs/extending-nx/migration-generators)
for recognized full presets. Identify the previous scheduler by its exact
commands and excluded root scripts as well as the Bun workspace, tooling
project and plugin. The latter three can also occur in a checks-only setup.
Preserve extra scripts. A full copy of the generated scheduler is
indistinguishable from the generated original. Customizations that prevent
recognition leave the decision to the author.

## Risks / Trade-offs

Nx still applies its configured affected mode and ignore rules. An absent
policy task cannot select itself. The independent full check detects gaps
in required membership and execution. Keep workspace lint available
separately for paths that affected selection can miss.

A policy declaring a whole directory can run after an edit outside its
coverage patterns. Leave the input broad until the narrower declaration
preserves file creation, removal and changes across project boundaries.

## Migration Plan

Publish the paired packages. Apply the planned migration with the
workspace's Nx installation or refresh the full preset. Custom workflows
can include the target in their own list.

Compare both commands against a forced policy failure, a repeated edit
and a repair. Include a workspace with no policies and a policy already
required by another task. Test generation, explicit refresh, migration
and replay. A consumer rolling back restores its earlier root manifest
and lockfile together.
