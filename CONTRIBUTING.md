# Contributing to Habitat

Use this checkout to change the platform. To build an application with the
released packages, [start with Greeting](apps/habitat/README.md#build-your-first-command).
To update an existing application, [upgrade its CLI and SDK together](docs/product/cli/upgrade-workspace.md).

## Start with a source checkout

Use Git, Bun 1.5.0 and Node.js 26.15.1. From the root of this repository,
install the locked dependencies and locate the project you plan to change.

```sh
bun install --frozen-lockfile
bunx nx show projects
bunx nx show project @habitat-ai/cli --json
bunx nx graph
```

The install also configures the Git hooks. The example inspects the CLI.
Use the name of your project to find its targets and dependencies. For a
full test run, use `bun run test`. Before submitting, run the separate
[repository check](#quality-gates).

## Find the owner

Start with [the repository guide](AGENTS_SPLIT.md) and the nearest
`AGENTS.md`. For a change to Habitat’s **command generator**, inspect
[`@habitat-ai/cli`](apps/habitat/AGENTS.md). For a new **application
command**, [edit the application’s topic](docs/product/cli/cli-commands.md#add-a-command-to-a-cli-topic).

Nx describes the project graph. Verify static references with TypeScript
and runtime behavior at the registration or call site. The
[Nx workflow](docs/process/NX_AGENT_WORKFLOW.md) covers code search,
official Nx skills, optional tools and the repository’s MCP policy.

## What belongs here

Habitat owns the public SDK, CLI, runtime, adapters, reusable capabilities,
schemas, blueprints, validation and platform documentation. See the
[architecture](docs/system/HABITAT_ARCHITECTURE.md) and
[documentation guide](docs/DOCS.md).

Rawr owns its domain services, topics, profiles and application composition.
Marketplace owns curated plugin content, its origins, evaluation inputs
and release records. Personal workflows and machine settings stay local.
The repositories exchange [versioned data and released packages](docs/process/CROSS_REPO_WORKFLOWS.md).
Keep the implementation and Git history with each owner.

## Fixture admission

Keep each platform fixture deterministic and close to the project it tests.
Give it one public contract to exercise. Keep it out of the Nx product graph,
application and topic membership, and release group. Installed-package
tests must work without a fallback to the source checkout.

## Command surfaces

- [External Oclif extensions](docs/product/cli/cli-commands.md#external-oclif-extensions) use `habitat plugins`.
- [Curated agent plugins](docs/product/cli/cli-commands.md#curated-agent-plugins) use `habitat agent plugins`.

Habitat supplies these commands. Marketplace supplies the curated content.
There is no Rawr alias for either command family.

## Quality gates

Use Nx to run the owning project’s focused tests, typecheck and build. For
changes that affect installation or discovery, also exercise the installed
package. Run `bun run check` before pushing. The remote Repository Ratchet
checks the candidate commit and determines whether it can merge.

## Change shape

Keep the implementation, proof, guidance and any required migration in
one reviewable change. Follow the [Graphite workflow](docs/process/GRAPHITE.md)
for branches, stacks and cleanup. See [Updating Habitat](UPDATING.md) for
public interface changes and the [runbooks](docs/process/RUNBOOKS.md) for
release operations.
