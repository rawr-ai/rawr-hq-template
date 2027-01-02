# `@habitat-ai/sdk`

Write the rules for a service in TypeScript. Call it directly in your
process or select the operations a command, HTTP route, MCP tool or workflow
can use. When Habitat runs your application, it supplies the selected
dependencies and releases them at shutdown.

[Build a complete app with the CLI](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/apps/habitat/README.md#build-your-first-command)
or start here with one Bun file. The [application guides](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/README.md)
explain when to use each path.

## Call a service from TypeScript

In a Bun 1.5.0 project with Node.js 26.15.1 available, install the packages
below. Run this example from the project root. You don't need a global
Habitat install or a running server.

```sh
bun add --exact @habitat-ai/sdk@0.49.0 @orpc/contract@2.0.0-beta.54 @orpc/server@2.0.0-beta.54 typebox@1.4.9
```

Save this as `greeting.ts`.

```ts
import { defineService, sealService } from "@habitat-ai/sdk/service";
import { standard } from "@habitat-ai/sdk/service/schema";
import { oc } from "@orpc/contract";
import { createRouterClient, implement } from "@orpc/server";
import { Type } from "typebox";

const contract = {
  hello: oc
    .input(standard(Type.String({ minLength: 1 })))
    .output(standard(Type.String())),
};
const impl = implement(contract);
const router = {
  hello: impl.hello.handler(({ input }) => `Hello, ${input}!`),
};

const definition = defineService({ id: "greeting", deps: {} });
export const greeting = sealService(definition, { view: router });

if (import.meta.main) {
  const client = createRouterClient(router);
  console.log(await client.hello("Ada"));
}
```

Run `bun greeting.ts`. Expect `Hello, Ada!`. Try another name and then
an empty string. TypeScript rejects a number at the call site. An empty
string has the right type, but oRPC checks the minimum length at runtime
and returns `BAD_REQUEST`. Supply a nonempty name to run the handler again.

The service has no external dependencies. `createRouterClient` calls its
router in this process. `sealService` gives a Habitat plugin a way to use
the same implementation. Importing `greeting` leaves the sample call alone.
In a generated service, keep the router private and use the service
package’s `./client` entry for callers.

## Choose a guide

Import the subpath you use, such as `@habitat-ai/sdk/service` or
`@habitat-ai/sdk/app`. The package root has no exports.
Each link below opens the guide for this release. The installed SDK also
includes the guides in `dist/guides/` and complete Calendar examples in
`dist/examples/`.

| You want to | Guide |
| --- | --- |
| Add an operation to a service | [Check which callers gain access](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/sdk/author-service.md#preview-a-new-operation-and-its-callers) |
| Create a service in an empty directory | [Customize a generated service](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/sdk/author-service.md#customize-a-generated-service) |
| Use a ready dependency | [Select providers for a service](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/sdk/select-providers.md#select-providers-for-a-service) and [decide who owns cleanup](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/sdk/lifecycle.md#decide-who-owns-cleanup) |
| Add another way to call a service | [Internal HTTP](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/sdk/http-services.md#call-a-managed-service-over-internal-http), [browser WebSockets](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/sdk/websockets.md#call-a-service-over-a-browser-websocket) or [MCP](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/sdk/mcp.md#serve-a-service-over-mcp) |
| Launch a local web app on macOS | [Open a local web app from the Mac menu bar](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/sdk/mac-menu.md#open-a-local-web-app-from-the-mac-menu-bar) |
| Refresh data or retry work | [Run a local trigger](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/sdk/local-triggers.md#run-a-service-when-local-state-changes) or [choose a durable workflow](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/workflows.md) |
| Follow a request | [Trace one process](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/sdk/observability.md#trace-one-local-process) or [trace a call across processes](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/sdk/observability.md#trace-an-http-call-between-two-processes) |
| Find a specific API | [Public imports](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/sdk/sdk-reference.md#public-interface) and [plugin lifetimes](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/system/plugin-invocation.md) |

## Find the rules for your service

Read `blueprint` and `blueprintVersion` in the service's `habitat.toml`.
From the workspace root, run `bunx --no-install habitat resolve --json`.
In `catalog.applications`, find the service's manifest and rule. The
record identifies the selected SDK version and explains how to repair a
finding. For a pattern rule, `runner.pattern.absolutePath` leads to the
installed examples.

For version 11, those files are under `dist/blueprints/service/versions/11/`
in the SDK. The unversioned `dist/blueprints/service/README.md` and
`skill.md` describe version 1. To [select service version 12 for one owner](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/sdk/upgrade-services.md#select-service-version-12-for-one-owner),
follow `dist/guides/upgrade-services.md` in the installed SDK.

[Choose a caller for your service](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/sdk/author-service.md#choose-who-calls-the-service).

### Give managed callers different operations

In `src/client.ts`, select the final router procedures each caller needs.
Check the resources each selection can reach and verify that a sibling
operation stays unavailable. See the [two-client example](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/sdk/author-service.md#give-managed-callers-different-operations)
in `dist/guides/author-service.md`.

### Migrate a service and its consumers to version 11

If a migration reports a changed Greeting file, keep your edits. Start at
`src/client.ts` and check each call to `sealService` before updating callers.
Follow [the migration and verification steps](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/sdk/upgrade-services.md#migrate-a-service-and-its-consumers-to-version-11)
in `dist/guides/upgrade-services.md`. Review the changes together and run
the workspace checks.
