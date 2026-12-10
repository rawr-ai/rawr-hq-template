# HAB-38 renewed synthetic rehearsals

These scripts are disposable. They exercise no server, external network, store or production records.

## Existing SDK selection and release

Use Node 24.18.1. In a disposable directory, install the published dependencies and save the first script as `authority-rehearsal.mjs`. This starts two app runtimes in a single process with fake resources.

```sh
bun add --exact --ignore-scripts @habitat-ai/sdk@0.9.3 effect@4.1.4
node authority-rehearsal.mjs
```

As a negative control, run `node authority-rehearsal.mjs --premature-review-release`. The faulty projector shutdown closes the reviewer's lease. The subsequent review read must reject with `reader lease 1 is closed`, and the script must exit nonzero.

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
const readerLeases = [];
const prematureRelease = process.argv.includes("--premature-review-release");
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

function openReader() {
  const id = readerLeases.length + 1;
  let closed = false;
  const lease = {
    id,
    read: () => Effect.suspend(() => closed
      ? Effect.fail(new Error(`reader lease ${id} is closed`))
      : Effect.succeed(cut)),
    close() {
      if (closed) return;
      closed = true;
      events.push(`close:reader:${id}`);
    },
  };
  readerLeases.push(lease);
  events.push(`acquire:reader:${id}`);
  return lease;
}

function fakeProvider(resource, name, acquire, release) {
  return defineRuntimeProvider({
    id: `witness.${name}`, title: name, provides: resource, requires: [],
    build() {
      return providerFx.acquireRelease({
        acquire: Effect.sync(acquire),
        release: (value) => Effect.sync(() => release(value)),
      });
    },
  });
}

const selectedReader = providerSelection({
  resource: Reader, provider: fakeProvider(Reader, "reader", openReader, (lease) => {
    events.push(`release:reader:${lease.id}`);
    lease.close();
  }), instance: "review",
});
const selectedProjector = providerSelection({
  resource: Projector,
  provider: fakeProvider(Projector, "projector", () => {
    events.push("acquire:projector");
    return "synthetic-projection";
  }, () => {
    events.push("release:projector");
    if (prematureRelease) readerLeases[0].close();
  }),
  instance: "materialize",
});

function plugin(capability, resourceRequirements, result) {
  return defineAgentToolPlugin.factory()({
    capability, services: {}, resourceRequirements,
    tools: [defineTool({ id: capability, description: capability, input: toolSchema.object({}),
      effect: (context) => result(context.resources),
    })],
  })();
}

const reviewPlugin = plugin("review", [reader], (resources) => resources.get(reader).read());
const projectionPlugin = plugin("project", [reader, projector], (resources) =>
  Effect.map(resources.get(reader).read(), (source) => ({
    source, projection: resources.get(projector),
  })));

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
const reviewLease = readerLeases[0];
try {
  assert.deepEqual(await review.invoke(), cut);
  assert.deepEqual(events, [`acquire:reader:${reviewLease.id}`, "mount:isolated-review"]);
  const projection = await start("isolated-projection", projectionPlugin, [selectedReader, selectedProjector]);
  const projectionLease = readerLeases[1];
  try {
    assert.notEqual(projectionLease.id, reviewLease.id);
    assert.deepEqual(await projection.invoke(), { source: cut, projection: "synthetic-projection" });
  } finally {
    await projection.running.stop();
  }
  assert.equal(events.filter((item) => item === "release:projector").length, 1);
  assert.deepEqual(await review.invoke(), cut, "independent reader remains usable after projection stops");
  await assert.rejects(Effect.runPromise(projectionLease.read()), /reader lease 2 is closed/);
  assert.deepEqual(events.filter((item) => item.startsWith("close:reader:")), [
    `close:reader:${projectionLease.id}`,
  ]);
  assert.equal(events.filter((item) => item === `release:reader:${projectionLease.id}`).length, 1);
} finally {
  await review.running.stop();
}
await assert.rejects(Effect.runPromise(reviewLease.read()), /reader lease 1 is closed/);
assert.equal(events.filter((item) => item === `close:reader:${reviewLease.id}`).length, 1);
assert.equal(events.filter((item) => item === `release:reader:${reviewLease.id}`).length, 1);
console.log("PASS: reviewer used its live lease after projection stopped and closed it exactly once on review shutdown");
```

## Reconstructing a published inspection

Save the second script as `reconstruction-rehearsal.mjs`. It uses only Node. It substitutes the current cut or current rule and checks the expected changed result. It looks up two distinct inspection IDs in an in-memory service record fixture and checks that they have identical graph deltas with different reasons.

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
const serviceHistories = new Map([
  ["inspection-1", { graphDelta, admittedReason: "policy recheck" }],
  ["inspection-2", { graphDelta, admittedReason: "source correction" }],
]);

function readInspection(inspectionId) {
  const record = serviceHistories.get(inspectionId);
  if (!record) throw new Error(`unknown inspection ${inspectionId}`);
  return record;
}

assert.deepEqual(reconstruct(inspection.commit, inspection.rule), ["a"]);
assert.deepEqual(reconstruct(current.commit, inspection.rule), ["b"]);
assert.deepEqual(reconstruct(inspection.commit, current.rule), ["a", "b"]);
assert.deepEqual(readInspection("inspection-1").graphDelta, readInspection("inspection-2").graphDelta);
assert.equal(readInspection("inspection-1").admittedReason, "policy recheck");
assert.equal(readInspection("inspection-2").admittedReason, "source correction");
assert.throws(() => readInspection("missing"), /unknown inspection missing/);
console.log("PASS: exact cut and rule recover the publication; substituting either changes the rows");
console.log("PASS: two inspection IDs resolve different service-recorded reasons for identical graph deltas");
```
