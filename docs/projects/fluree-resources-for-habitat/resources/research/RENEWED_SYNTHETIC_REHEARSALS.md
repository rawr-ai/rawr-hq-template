# HAB-38 renewed synthetic rehearsals

These scripts are disposable. They exercise no server, external network, store or production records.

## Existing SDK selection and release

Use Node 24.18.1. In a disposable directory, install the published dependencies and save the first script as `authority-rehearsal.mjs`. This starts two app runtimes in a single process with fake resources.

```sh
npm install --no-audit --no-fund --ignore-scripts @habitat-ai/sdk@0.9.3 effect@4.1.4
node authority-rehearsal.mjs
```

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
const Reader = defineRuntimeResource({
  id: "witness.evidence-read", title: "Evidence reader", purpose: "Read at a selected immutable cut",
});
const Projector = defineRuntimeResource({
  id: "witness.projection", title: "Projection host", purpose: "Materialize an inspection",
});
const cut = Object.freeze({
  ledger: "evidence", incarnation: "synthetic-incarnation", cid: "synthetic-cut",
});
const reader = requireResource({ resource: Reader, instance: "review", reason: "Review one cut" });
const projector = requireResource({ resource: Projector, instance: "materialize", reason: "Publish one inspection" });

function fakeProvider(resource, name, value) {
  return defineRuntimeProvider({
    id: `witness.${name}`, title: name, provides: resource, requires: [],
    build() {
      return providerFx.acquireRelease({
        acquire: Effect.sync(() => { events.push(`acquire:${name}`); return value; }),
        release: () => Effect.sync(() => { events.push(`release:${name}`); }),
      });
    },
  });
}

const selectedReader = providerSelection({
  resource: Reader, provider: fakeProvider(Reader, "reader", cut), instance: "review",
});
const selectedProjector = providerSelection({
  resource: Projector,
  provider: fakeProvider(Projector, "projector", "synthetic-projection"),
  instance: "materialize",
});

function plugin(capability, resourceRequirements, result) {
  return defineAgentToolPlugin.factory()({
    capability, services: {}, resourceRequirements,
    tools: [defineTool({ id: capability, description: capability, input: toolSchema.object({}),
      effect: function* (context) { return result(context.resources); },
    })],
  })();
}

const reviewPlugin = plugin("review", [reader], (resources) => resources.get(reader));
const projectionPlugin = plugin("project", [reader, projector], (resources) => ({
  source: resources.get(reader), projection: resources.get(projector),
}));

async function start(id, selectedPlugin, providers) {
  let tool;
  const app = defineApp({ id, plugins: [selectedPlugin] });
  const profile = defineRuntimeProfile({ id, providers, harnesses: ["witness.local"] });
  const process = defineProcessCatalog({ witness: { id: "witness", roles: ["agent"] } }).witness;
  const entrypoint = defineEntrypoint({ id, app, profile, process,
    identity: { app: app.id, process: process.id, entrypoint: id, deployment: "fixture", source: "hab38" },
  });
  const running = await startApp(entrypoint, {
    sources: { appRoot: import.meta.dirname },
    integrations: [{ surface: "agent/tools", harness: {
      id: "witness.local", roles: ["agent"], surfaces: ["agent/tools"],
      async mount(input) {
        tool = input.mountReadyPayloads[0].payload[0];
        events.push(`mount:${id}`);
        return { stop: async () => { events.push(`stop:${id}`); } };
      },
    } }],
    finalization: { policy: "waitForNativeStop", deadlineMs: 100 },
  });
  return { running, invoke: () => tool.invoke({}) };
}

assert.deepEqual(events, []);
await assert.rejects(start("missing-projector", projectionPlugin, [selectedReader]), /resource|derivation/i);
assert.deepEqual(events, [], "a missing required selection must refuse before acquisition or mount");
const review = await start("isolated-review", reviewPlugin, [selectedReader]);
try {
  assert.deepEqual(await review.invoke(), cut);
  assert.deepEqual(events, ["acquire:reader", "mount:isolated-review"]);
  const projection = await start("isolated-projection", projectionPlugin, [selectedReader, selectedProjector]);
  try {
    assert.deepEqual(await projection.invoke(), { source: cut, projection: "synthetic-projection" });
  } finally {
    await projection.running.stop();
  }
  assert.equal(events.filter((item) => item === "release:projector").length, 1);
  assert.deepEqual(await review.invoke(), cut, "independent reader remains usable after projection stops");
} finally {
  await review.running.stop();
}
assert.equal(events.filter((item) => item === "release:reader").length, 2);
console.log("PASS: missing selection refused before acquisition; independent review remained available after projector release");
```

## Reconstructing a published inspection

Save the second script as `reconstruction-rehearsal.mjs`. It uses only Node. It substitutes the current cut or current rule and checks the expected changed result. It supplies two service-recorded reasons with identical graph deltas.

```sh
node reconstruction-rehearsal.mjs
```

```js
import assert from "node:assert/strict";

const snapshots = Object.freeze({
  "commit-1": Object.freeze([
    Object.freeze({ id: "a", eligible: true, approved: true }),
    Object.freeze({ id: "b", eligible: true, approved: false }),
  ]),
  "commit-2": Object.freeze([
    Object.freeze({ id: "a", eligible: true, approved: false }),
    Object.freeze({ id: "b", eligible: true, approved: true }),
  ]),
});
const rules = Object.freeze({
  "approval-v1": (item) => item.approved,
  "eligibility-v2": (item) => item.eligible,
});
const inspection = Object.freeze({
  ledger: "synthetic-evidence",
  incarnation: "synthetic-incarnation",
  commit: "commit-1",
  rule: "approval-v1",
  sourceRevision: "synthetic-source-revision",
});
const current = Object.freeze({ commit: "commit-2", rule: "eligibility-v2" });

function reconstruct(commit, rule) {
  return snapshots[commit].filter(rules[rule]).map((row) => row.id);
}

const graphDelta = Object.freeze(["a approved true -> false", "b approved false -> true"]);
const serviceHistories = [
  { graphDelta, admittedReason: "policy recheck" },
  { graphDelta, admittedReason: "source correction" },
];

assert.deepEqual(reconstruct(inspection.commit, inspection.rule), ["a"]);
assert.deepEqual(reconstruct(current.commit, inspection.rule), ["b"]);
assert.deepEqual(reconstruct(inspection.commit, current.rule), ["a", "b"]);
assert.deepEqual(serviceHistories[0].graphDelta, serviceHistories[1].graphDelta);
assert.notEqual(serviceHistories[0].admittedReason, serviceHistories[1].admittedReason);
console.log("PASS: exact cut and rule together recover the publication; removing either changes the rows");
console.log("PASS: identical graph deltas allow distinct service-recorded reasons");
```
