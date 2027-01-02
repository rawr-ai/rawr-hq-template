# Application guides

**New to Habitat?** [Build Greeting](../../apps/habitat/README.md#build-your-first-command).
You’ll generate an application, run one command in two languages and add
a third. To try the SDK on its own, [call a service from TypeScript](../../packages/core/sdk/README.md#call-a-service-from-typescript).
[When Habitat fits](../PRODUCT.md) explains what the platform can do for your team.

## Set up a workspace

- [Add Habitat to a Bun and Nx workspace](cli/adopt-workspace.md) or [keep your current tools and add a check](cli/require-checks.md#adopt-the-check-while-keeping-your-own-tools).
- [Install a global CLI](cli/install-cli.md) for work outside a project. In a project, use its pinned copy.
- [Upgrade the CLI and SDK together](cli/upgrade-workspace.md). If a service has local changes, [migrate it with its callers](sdk/upgrade-services.md#migrate-a-service-and-its-consumers-to-version-11).
- [Select service version 12 for one owner](sdk/upgrade-services.md#select-service-version-12-for-one-owner).

## Change an application

| I need to… | Start here |
| --- | --- |
| Understand a generated application | [Follow one startup and one greeting](understand-habitat.md) |
| Add an operation | [Preview who gains access](sdk/author-service.md#preview-a-new-operation-and-its-callers) |
| Create a new service in an empty directory | [Generate and customize a service](sdk/author-service.md#customize-a-generated-service) |
| Give a caller only the operations it needs | [Select operations and their resources](sdk/author-service.md#give-managed-callers-different-operations) |
| Choose a dependency for one environment | [Select providers in the profile](sdk/select-providers.md) and [decide who releases them](sdk/lifecycle.md) |
| Add a CLI command | [Declare a command in a topic](cli/cli-commands.md#add-a-command-to-a-cli-topic) |
| Call a service from another process | [Use internal HTTP](sdk/http-services.md#call-a-managed-service-over-internal-http) or [share a port with a built web app](sdk/http-services.md#serve-a-built-web-app-and-internal-rpc-on-one-port) |
| Receive messages in a browser | [Open a WebSocket and recheck access before replying](sdk/websockets.md) |
| Offer a tool to an MCP client | [Run the same catalogue over stdio or HTTP](sdk/mcp.md) |
| React to changes or retry work | [Run a local trigger](sdk/local-triggers.md) or [choose a durable workflow](workflows.md) |

## Check, diagnose and ship

- [Verify a workspace](cli/verify-workspace.md), [check a single rule](cli/verify-workspace.md#check-one-rule-while-editing) or [fix a production import](cli/source-placement.md#fix-a-production-import).
- [Diagnose app selection](cli/verify-workspace.md#diagnose-app-selection) when `app_v2_selection` flags an SDK import or a profile.
- [Ship `LICENSE` and `NOTICE` with a package](sdk/sdk-reference.md#ship-license-and-notice-with-a-package) and check the archive.
- [Add local policy](extend-policy.md) and [require coverage in CI](cli/require-checks.md#require-inherited-policy-coverage-in-ci).
- [Trace a call across processes](sdk/observability.md#trace-an-http-call-between-two-processes).
- [Package Greeting with Bun](cli/ship-greeting.md) for a supported target. [Practice an upgrade and restore](standalone-greeting.md) with the versions pinned for that exercise.

## Look up a contract

[CLI commands](cli/cli-commands.md) distinguish application commands,
external Oclif extensions and curated agent plugins. [SDK imports](sdk/sdk-reference.md)
map each API to its public entry point. [Plugin calls](../system/plugin-invocation.md)
show where identity, authorization and lifetime change across plugin kinds.

Read the [design philosophy](../system/HABITAT_DESIGN_PHILOSOPHY.md) for
why the platform owns a decision, the [architecture](../system/HABITAT_ARCHITECTURE.md)
for where it belongs and the [runtime specification](../system/HABITAT_RUNTIME_REALIZATION.md)
for how it executes. For work on the platform, see [Contributing](../../CONTRIBUTING.md).
