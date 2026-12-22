// This oracle belongs to the test application. No production observer, schema or global queue.
import assert from "node:assert/strict";
import {
  Cause,
  createProcedureClient,
  Effect,
  Exit,
  loadComparison,
  logs,
  os,
  trace,
} from "./installed.mjs";

// Declared independently of settlement order. The caller carries 72 across two attempts.
const plan = [
  ["success", 71, 1, 101, 17, [true, false, false, false]],
  ["typed", 72, 1, 102, 23, [false, true, false, false]],
  ["defect", 73, 1, 103, 29, [false, false, true, false]],
  ["abort", 74, 1, 104, 31, [false, false, false, true]],
  ["retry", 72, 2, 105, 37, [true, false, false, false]],
];
const fields = [
  "invocation",
  "attempt",
  "event",
  "early",
  "returned",
  "typed",
  "defect",
  "interrupted",
  "source_ms",
];
export const paths = fields.map((k) => "attempt." + k);
const expected = plan.map(([_name, i, a, e, f, flags]) => [i, a, e, f, ...flags]);
function terminal(exit) {
  if (Exit.isSuccess(exit)) return [false, false, false];
  return [Cause.hasFails(exit.cause), Cause.hasDies(exit.cause), Cause.hasInterrupts(exit.cause)];
}
const lookup = os.errors({ FORBIDDEN: {} }).effect(function* ({ context: { slot }, errors }) {
  return yield* Effect.onExit(
    Effect.ensuring(
      Effect.gen(function* () {
        // Capture the native handler independently of the interceptor that will log its parent.
        const handler = trace.getActiveSpan()?.spanContext();
        slot.handler = handler && [handler.traceId, handler.spanId];
        slot.enrich(slot.early);
        slot.entered.resolve();
        if (slot.kind === "abort") return yield* Effect.never;
        yield* Effect.promise(() => slot.proceed.promise);
        if (slot.kind === "typed") {
          slot.target = errors.FORBIDDEN({ message: "PRIVATE_REJECTION" });
          return yield* Effect.fail(slot.target);
        }
        if (slot.kind === "defect") {
          slot.target = new Error("PRIVATE_DEFECT");
          return yield* Effect.die(slot.target);
        }
        slot.target = { value: "PRIVATE_RESPONSE" };
        return slot.target;
      }),
      Effect.promise(async () => {
        slot.releases++;
        slot.cleaning.resolve();
        await slot.release.promise;
      })
    ),
    (exit) =>
      Effect.sync(() => {
        slot.bodyExit = exit;
      })
  );
});
export async function qualify(candidate, observer, offset = 0) {
  const sequence = plan.map(([kind, i, a, e, f, flags]) => [
    kind,
    i + offset,
    a,
    e + offset,
    f,
    flags,
  ]);
  const wantedRows = expected.map(([i, a, e, ...rest]) => [i + offset, a, e + offset, ...rest]);
  const { createRequestLogger } = candidate === "evlog" ? await loadComparison() : {};
  if (candidate === "evlog") assert.equal(typeof createRequestLogger, "function");
  const local = [];
  const called = [];
  const handlers = [];
  const faults = [];
  let finishes = 0;
  const sink = (data) => {
    called.push(data.event);
    if (observer === "throw") throw new Error("PRIVATE_SINK");
    if (observer === "reject") return Promise.reject(new Error("PRIVATE_SINK"));
    if (observer === "pending") return new Promise(() => {});
    logs.getLogger("proof").emit({
      eventName: "probe.terminal",
      severityNumber: 9,
      attributes: Object.fromEntries(fields.map((k) => ["attempt." + k, data[k]])),
    });
  };
  function begin([kind, invocation, attempt, event, early, flags]) {
    const bag = createRequestLogger?.();
    let field;
    let sealed = false;
    let returned;
    const readEarly = () => (bag ? bag.getContext().early : field);
    const controller = new AbortController();
    const slot = {
      kind,
      early,
      releases: 0,
      entered: Promise.withResolvers(),
      proceed: Promise.withResolvers(),
      cleaning: Promise.withResolvers(),
      release: Promise.withResolvers(),
      enrich(n) {
        if (!sealed) {
          if (bag) bag.set({ early: n });
          else field = n;
        }
      },
    };
    function finish(result) {
      if (sealed) return;
      sealed = true;
      finishes++;
      returned = result;
      if (observer === "off") return;
      try {
        const [typed, defect, interrupted] = terminal(slot.bodyExit);
        const row = Object.freeze({
          invocation,
          attempt,
          event,
          early: readEarly(),
          returned: result,
          typed,
          defect,
          interrupted,
          source_ms: Date.now(),
        });
        local.push(row);
        // Never await an optional observer on the return or rejection path.
        if (observer !== "absent") void Promise.resolve(sink(row)).catch(() => faults.push(event));
      } catch {
        faults.push(event);
      }
    }
    const client = createProcedureClient(lookup, {
      path: ["lookup"],
      context: { slot },
      interceptors: [
        async ({ next }) => {
          try {
            const value = await next();
            finish(true);
            return value;
          } catch (error) {
            finish(false);
            throw error;
          }
        },
      ],
    });
    const observed = client(undefined, { signal: controller.signal }).then(
      (value) => ({ value }),
      (error) => ({ error })
    );
    async function complete() {
      if (kind === "abort") {
        slot.target = new Error("PRIVATE_ABORT");
        controller.abort(slot.target);
      } else slot.proceed.resolve();
      await slot.cleaning.promise;
      assert.equal(slot.bodyExit, undefined);
      assert.equal(returned, undefined);
      assert(!local.some((row) => row.event === event));
      slot.release.resolve();
      const result = await observed;
      handlers.push([event, ...(slot.handler ?? [])]);
      assert.equal(slot.releases, 1);
      const rawExit = slot.bodyExit;
      assert.ok(rawExit);
      assert.equal("value" in result, kind === "success" || kind === "retry");
      assert.equal("value" in result ? result.value : result.error, slot.target);
      if (kind === "abort") assert(Cause.hasInterruptsOnly(rawExit.cause));
      else if (Exit.isFailure(rawExit)) assert.equal(Cause.squash(rawExit.cause), slot.target);
      else assert.equal(rawExit.value, slot.target);
      assert.deepEqual([returned, ...terminal(rawExit)], flags);
      slot.enrich(-999);
      assert.equal(readEarly(), early);
      finish(!returned);
    }
    return { entered: slot.entered.promise, complete };
  }
  // A barrier proves overlap. Interrupt only after entry and hold cleanup until observed.
  const first = sequence.slice(0, 4).map(begin);
  await Promise.all(first.map((a) => a.entered));
  assert.equal(local.length, 0);
  for (const current of first.reverse()) await current.complete();
  const retry = begin(sequence[4]);
  await retry.entered;
  await retry.complete();
  await new Promise((resolve) => setImmediate(resolve));
  const wanted = wantedRows.map((x) => x[2]);
  const sorted = (xs) => [...xs].sort((a, b) => a - b);
  assert.deepEqual(sorted(called), ["off", "absent"].includes(observer) ? [] : wanted);
  assert.deepEqual(sorted(faults), ["throw", "reject"].includes(observer) ? wanted : []);
  const rows = local
    .map((row) => fields.slice(0, -1).map((k) => row[k]))
    .sort((a, b) => a[2] - b[2]);
  assert.deepEqual(rows, observer === "off" ? [] : wantedRows);
  assert.equal(finishes, sequence.length);
  return { observer, local, handlers, finishes };
}
