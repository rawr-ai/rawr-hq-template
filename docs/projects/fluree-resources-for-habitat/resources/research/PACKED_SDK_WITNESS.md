# Packed SDK named binding witness

This fixture uses published Habitat SDK 0.9.3 and Effect 4.1.4 on Node 24.18.1. It starts three Habitat runtime instances in one Node process, with no listener, Fluree client, external service or data store. It checks cold definitions, name-directed selection between two instances of the same resource, release and refusal of the stopped tool, and a return to the baseline with the previous profile. This establishes the released composition mechanics. A separate fixture is needed for native Fluree reads and process restart.

In a disposable directory, install exactly the dependencies and save the script below as `packed-named-binding.mjs`.

```sh
npm install --no-audit --no-fund --ignore-scripts @habitat-ai/sdk@0.9.3 effect@4.1.4
node packed-named-binding.mjs
```

The expected final line is `Packed named-binding witness passed: cold build, isolated instances, candidate release, and restored baseline`.

```js
import assert from "node:assert/strict";
import { defineApp, defineEntrypoint, defineProcessCatalog, startApp } from "@habitat-ai/sdk/app";
import { defineAgentToolPlugin } from "@habitat-ai/sdk/plugins/agent";
import { defineTool } from "@habitat-ai/sdk/plugins/agent/effect";
import { toolSchema } from "@habitat-ai/sdk/plugins/agent/schema";
import { defineRuntimeProfile, providerSelection } from "@habitat-ai/sdk/runtime/profiles";
import { defineRuntimeProvider } from "@habitat-ai/sdk/runtime/providers";
import { providerFx } from "@habitat-ai/sdk/runtime/providers/effect";
import { defineRuntimeResource, requireResource } from "@habitat-ai/sdk/runtime/resources";
import { Effect } from "effect";

const events = [];
const Reader = defineRuntimeResource({ id: "witness.reader", title: "Reader", purpose: "Synthetic binding witness" });
const selected = requireResource({ resource: Reader, instance: "selected", reason: "Synthetic named reader" });
const alternate = requireResource({ resource: Reader, instance: "alternate", reason: "Synthetic negative control" });

function provider(name, data) {
  return defineRuntimeProvider({
    id: `witness.${name}`,
    title: name,
    provides: Reader,
    requires: [],
    build() {
      events.push(`build:${name}`);
      return providerFx.acquireRelease({
        acquire: Effect.sync(() => {
          events.push(`acquire:${name}`);
          return data;
        }),
        release: () => Effect.sync(() => events.push(`release:${name}`)),
      });
    },
  });
}

const plugin = defineAgentToolPlugin.factory()({
  capability: "read-witness",
  services: {},
  resourceRequirements: [selected, alternate],
  tools: [
    defineTool({
      id: "read",
      description: "Read two selected witness values",
      input: toolSchema.object({}),
      effect: function* (context) {
        return [context.resources.get(selected), context.resources.get(alternate)];
      },
    }),
  ],
})();

const app = defineApp({ id: "witness.app", plugins: [plugin] });
const process = defineProcessCatalog({ witness: { id: "witness", roles: ["agent"] } }).witness;
const current = provider("current", "known-cut");
const candidate = provider("candidate", "known-cut");
const decoy = provider("decoy", "other-ledger");

async function run(name, chosen) {
  let mounted;
  const profile = defineRuntimeProfile({
    id: name,
    providers: [
      providerSelection({ resource: Reader, provider: chosen, instance: "selected" }),
      providerSelection({ resource: Reader, provider: decoy, instance: "alternate" }),
    ],
    harnesses: ["witness.local"],
  });
  const entrypoint = defineEntrypoint({
    id: name, app, profile, process,
    identity: { app: app.id, process: process.id, entrypoint: name, deployment: "test", source: "public-sdk-0.9.3" },
  });
  const harness = {
    id: "witness.local",
    roles: ["agent"],
    surfaces: ["agent/tools"],
    async mount(input) {
      mounted = input.mountReadyPayloads[0].payload[0];
      return { stop: async () => events.push(`stop:${name}`) };
    },
  };
  const running = await startApp(entrypoint, {
    sources: { appRoot: import.meta.dirname },
    integrations: [{ surface: "agent/tools", harness }],
    finalization: { policy: "waitForNativeStop", deadlineMs: 100 },
  });
  try {
    return await mounted.invoke({});
  } finally {
    await running.stop();
    await assert.rejects(() => mounted.invoke({}));
  }
}

assert.deepEqual(events, []);
const baseline = await run("baseline", current);
assert.deepEqual(baseline, ["known-cut", "other-ledger"]);
assert.deepEqual(await run("candidate", candidate), baseline);
assert.deepEqual(await run("rollback", current), baseline);
assert.equal(events.filter((event) => event === "acquire:candidate").length, 1);
assert.equal(events.filter((event) => event === "release:candidate").length, 1);
assert.ok(events.indexOf("stop:candidate") < events.indexOf("release:candidate"));
assert.ok(events.indexOf("release:candidate") < events.lastIndexOf("acquire:current"));
console.log("Packed named-binding witness passed: cold build, isolated instances, candidate release, and restored baseline");
```
