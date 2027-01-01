# How Greeting gets its words

Why can the same `hello` command print `Hello` or `Bună`? The service asks for
a word. The application chooses where that word comes from.

After you [build Greeting](../../apps/habitat/README.md#build-your-first-command)
with Habitat 0.45.3, run these commands from the workspace root.

```sh
GREETING_LANGUAGE=en bun apps/greeting/dist/src/index.js hello
GREETING_LANGUAGE=ro bun apps/greeting/dist/src/index.js hello
```

The commands print `Hello` and then `Bună`. Each starts its own process.
Follow the Romanian run through the generated TypeScript.

## What starts

In `apps/greeting/`, open `cli.ts`. The `greeting.cli` entry point brings
three choices together.

| File | What it chooses |
| --- | --- |
| `greeting.app.ts` | The app includes the Greeting CLI plugin. |
| `runtime/processes.ts` | The `cli` process runs CLI plugins using the `greeting.oclif` host. |
| `runtime/profiles/local.ts` | The local profile reads `GREETING_LANGUAGE`. For `ro`, it selects the `words.ro` dictionary with the value `Bună`. |

In `apps/greeting/src/index.ts`, the host gets a function that calls
`startApp`.
[Oclif finds and parses the command](../system/HABITAT_RUNTIME_REALIZATION.md#213-oclif-harness)
first. When Oclif invokes `hello`, Habitat starts the selected process,
acquires the dictionary and supplies the plugin with a service client.

## What happens on one call

```text
hello  →  greeting.greet({})  →  say()
       ←  { message: "Bună" } ←  "Bună"
```

In `plugins/cli/topics/greeting/src/`, `services.ts` declares the plugin’s
service dependency as `greetings`. Open `commands/hello.ts` to see the
in-process call.

```ts
clients.greetings.withInvocation({}).greeting.greet({})
```

The first `{}` supplies no caller details. The second is the operation's
input. The language is already set.

In `services/greeting/src/`, `client.ts` declares the dependency as
`greeting: resourceDep(words)`. In `service/modules/greeting/router/greet.ts`,
the handler calls `context.greeting.say()` and returns the message. The command
prints `Bună`. The host flushes output before Habitat releases the dictionary.

## Where to add French

Replace `ro` with `fr` in the second command. The original profile reports
`Invalid GREETING_LANGUAGE` before `hello` runs.
[Add French](../../apps/habitat/README.md#add-french) by accepting `fr` and
passing `Bonjour` to the dictionary in `apps/greeting/runtime/profiles/local.ts`.
Rebuild and repeat the command with `fr` to see `Bonjour`.

The [resource and provider](../system/HABITAT_ARCHITECTURE.md#7-resource-provider-and-profile-model)
live in one package. In `resources/words/`, `contract.ts` promises
`say(): string` and `providers/dictionary/index.ts` implements it for any
supplied string. Both stay unchanged, as do the service and command.
This is why [Habitat separates these decisions](../system/HABITAT_DESIGN_PHILOSOPHY.md#purpose).
Only the profile needs to know which languages this app supports.

## Share the same service with another caller

If a second caller needs the same greeting, reuse the service. Each plugin
supplies its own command or tool. [Check which callers would gain a new
operation](sdk/author-service.md#preview-a-new-operation-and-its-callers)
before extending the router. If both callers only need a pure calculation,
[share that function](sdk/sdk-reference.md#share-a-calculation-across-hosts).

## Who can call a service through a tool?

The Greeting generator creates a CLI. A
[separate SDK test](../../packages/core/sdk/test/fixtures/mcp-runtime.ts)
uses the Model Context Protocol (MCP) over HTTP to call an inspection service.

- **Selection.** The app includes a reader and a writer. The reader process
  exposes `inspect`. Even Alice gets “Tool 'write' not found” if she asks for `write`.
- **Authentication.** The example checks a test credential on each HTTP
  request. The tool passes the verified actor to `withInvocation`.
- **Authorization.** The service allows only Alice to inspect a private
  record. The test switches credentials in the same session and repeats
  Alice’s call with `actor: "alice"` still in the arguments. The service
  sees Bob and refuses the request.

Read [how plugins establish the caller](../system/plugin-invocation.md#mcp-catalogue)
or [try the Calendar example over MCP](sdk/mcp.md#serve-a-service-over-mcp)
to see how a tool reads the date. To distribute the original CLI on macOS
arm64, [package Greeting with Bun](cli/ship-greeting.md#package-the-command).
