# Building an application with Habitat

Use Habitat when your application has decisions that change independently.
A service might be called from a terminal today and from a background job
tomorrow. A developer might need a local dictionary where a deployment needs
a shared data source. You can change a caller or a provider without giving
each of them a copy of the service's business rules.

[Build the Greeting command](../apps/habitat/README.md#build-your-first-command),
[try one service call in TypeScript](../packages/core/sdk/README.md#call-a-service-from-typescript)
or [find a guide for an existing workspace](product/README.md).

## When the structure helps

A service defines operations, checks their inputs and decides whether a
caller may make a change. A plugin decides how to receive a request or
trigger and present the result. The application selects both the code it
will run and the providers that meet its requirements. Habitat checks that
selection and manages the running process.

This separation pays off when a second caller needs fewer operations, a
team changes one provider, or two processes need different lifetimes.
For a short script with one caller and no shared dependencies, try the
single-file SDK example before taking on a workspace.

## What you get

| Part | What you can do with it |
| --- | --- |
| [CLI and Nx preset](../apps/habitat/README.md) | Generate a workspace, preview changes, check project boundaries and run migrations. |
| [TypeScript SDK](../packages/core/sdk/README.md) | Define services and plugins, supply dependencies and start a selected process. |
| [Blueprints and checks](product/cli/verify-workspace.md) | Find the conventions selected by each project, check code against them and [add local rules](product/extend-policy.md). |
| [Entry points](product/understand-habitat.md#what-starts) | Choose the app, process and profile to start. [Package a command](product/cli/ship-greeting.md) for a supported target. |

The application team still chooses where the process runs, provisions any
external services and decides how to deploy, monitor and restore it.
[Practice an upgrade and restore](product/standalone-greeting.md) on an
application that has a command and a separate local process.

## What stays with your application

The service owns the meaning of a successful operation. A transport can
report that a connection ended without telling you whether a write took
effect. The service decides how to answer a later question about that write.
[Trace a plugin call](system/plugin-invocation.md) to see where a caller's
identity comes from and where it must be checked again.

Habitat coordinates work where components meet. Native libraries still
define how their operations behave. The [design philosophy](system/HABITAT_DESIGN_PHILOSOPHY.md)
explains when that coordination is worth adding.

## Product roles

Habitat publishes its CLI and SDK together. Use the versions recorded in
the packages and [upgrade the pair](product/cli/upgrade-workspace.md) in
your own repository. The package release identifies the supported APIs and
blueprints. Each application team verifies the result in its environment.

Rawr is a separate application built with Habitat. Marketplace maintains
curated agent plugins, their upstream sources and release records. Habitat
supplies [the commands that work with those records](product/cli/cli-commands.md#curated-agent-plugins).
The projects share published packages and versioned data interfaces.
[Repository boundaries](process/CROSS_REPO_WORKFLOWS.md) explain where to
make a change.
