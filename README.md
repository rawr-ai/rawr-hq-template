# Habitat

Build a TypeScript service once and choose how people and programs can use it.
A command, an HTTP endpoint, an MCP tool and a background workflow can all
call the same service. Each caller can get a different set of operations.

You write the business rules and choose what to run. Habitat connects the
selected components, supplies their dependencies and manages startup and
shutdown. Its CLI generates a Bun and Nx workspace and checks those boundaries
as the application changes.

**[Build your first command](apps/habitat/README.md#build-your-first-command)**
with the published CLI. You need Git, Bun 1.5.0 and Node.js 26.15.1 on macOS
or Linux. You can start in an empty directory without cloning this repository
or installing a global CLI.

## One change in Greeting

The tutorial builds an application with a command called `hello`. From the
generated workspace, run the built command twice.

```sh
GREETING_LANGUAGE=en bun apps/greeting/dist/src/index.js hello
GREETING_LANGUAGE=ro bun apps/greeting/dist/src/index.js hello
```

The first run prints `Hello`. The second prints `Bună`. The command asks the
service for a greeting. The service asks for a word. The application's local
profile chooses the dictionary that supplies it.

```text
hello command ──▶ greeting service ──▶ context.greeting.say()
                                                  ▲
                                              dictionary
                                                  ▲
                                            local profile
```

[Add French](apps/habitat/README.md#add-french) in
`apps/greeting/runtime/profiles/local.ts` and rebuild to see `Bonjour`.
The command, service and dictionary implementation stay the same.
[Follow the call through the generated files](docs/product/understand-habitat.md).

## Start where you are

| You want to | Open |
| --- | --- |
| Try a typed service call in one file | [SDK example](packages/core/sdk/README.md#call-a-service-from-typescript) |
| Use Habitat in an existing Bun and Nx workspace | [Adopt the preset](docs/product/cli/adopt-workspace.md) or [add checks to your existing tools](docs/product/cli/require-checks.md) |
| Use `habitat` outside a project | [Install the global CLI with Bun](docs/product/cli/install-cli.md) |
| Update an application | [Upgrade the CLI and SDK together](docs/product/cli/upgrade-workspace.md) |
| Choose what to build next | [Application guides](docs/product/README.md) and [when Habitat fits](docs/PRODUCT.md) |

Habitat keeps the native programming model of each tool. For example, oRPC
runs a service procedure, Effect manages a resource's lifetime and Inngest
retries a durable step. Read the [design philosophy](docs/system/HABITAT_DESIGN_PHILOSOPHY.md)
for the decisions behind those boundaries.

## Work on Habitat itself

Start with [Contributing](CONTRIBUTING.md) for the source checkout, checks
and change process. The [architecture](docs/system/HABITAT_ARCHITECTURE.md)
and [runtime specification](docs/system/HABITAT_RUNTIME_REALIZATION.md)
describe the platform. [Runbooks](docs/process/RUNBOOKS.md) cover release
and maintenance work.
