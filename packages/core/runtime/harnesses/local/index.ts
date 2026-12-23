import { Effect, Queue } from "effect";
import type { LocalMountPayload } from "../../process-runtime/src/local-mount";
import type { MountReadySurfaceRuntimeRecord } from "../../process-runtime/src/mount-ready-process";
import type {
  HarnessDescriptor,
  HarnessHealthKind,
  HarnessHealthReport,
  HarnessMountInput,
} from "../src/harness-descriptor";
import { assertRequiredResourcesReady, createOwnerStop } from "../src/native-contract";

export interface LocalHarnessConfig {
  readonly id: string;
}

type LocalRecord = MountReadySurfaceRuntimeRecord<LocalMountPayload>;

/** A local caller waits for each answer. Its application owns what to retain and when to wake. */
export function createLocalHarness({ id }: LocalHarnessConfig): HarnessDescriptor<LocalRecord> {
  if (typeof id !== "string" || !id.trim()) throw new TypeError("A local harness requires an ID.");
  return Object.freeze({
    id,
    roles: Object.freeze(["server"] as const),
    surfaces: Object.freeze(["server/local"]),
    async mount(input: HarnessMountInput<LocalRecord>) {
      assertRequiredResourcesReady(input.requiredResources);
      const records = input.mountReadyPayloads;
      if (
        !input.roles.includes("server") ||
        !records.length ||
        new Set(records.map((record) => record.surfacePlanId)).size !== records.length ||
        records.some(
          (record) =>
            record.role !== "server" ||
            record.harnessId !== id ||
            record.surface !== "server/local" ||
            record.payload.kind !== "server/local" ||
            typeof record.payload.serve !== "function"
        )
      )
        throw new TypeError("Local mount requires distinct selected server/local handlers.");

      const controller = new AbortController();
      const { signal } = controller;
      let failed = false;
      const drivers = new Set<{
        readonly wakes: Queue.Dequeue<unknown, unknown>;
        ready: boolean;
        retrying: boolean;
      }>();
      // Like Effect's runMain, retain a standalone process even with an in-memory
      // subscription. This handle never triggers application work.
      const keepAlive = setInterval(() => {}, 2_147_483_647);
      const tasks = records.map(async ({ payload }) => {
        try {
          await payload.serve((wakes, pass, closing) => {
            if (!Queue.isDequeue(wakes))
              throw new TypeError("A local source must supply a dequeue.");
            const driver = { wakes, ready: false, retrying: false };
            const run = Effect.gen(function* () {
              drivers.add(driver);
              // Queue.await sees Done. A Closing queue may still contain buffered
              // items, but it no longer represents a live change subscription.
              while (wakes.state._tag === "Open") {
                const ok = yield* pass;
                driver.retrying = !ok;
                if (ok) driver.ready = true;
                yield* Queue.take(wakes);
              }
            });
            return Effect.raceFirst(Queue.await(wakes), run, {
              // A terminal source can interrupt a pass with slow cleanup. Retire
              // health at the loss of the driver, before waiting on its children.
              onWinner: () => {
                if (!closing.aborted) failed = true;
              },
            }).pipe(
              Effect.ensuring(
                Effect.sync(() => {
                  drivers.delete(driver);
                  if (wakes.state._tag !== "Open") failed = true;
                })
              )
            );
          }, signal);
        } catch {
          failed = true;
        }
      });
      const settled = Promise.all(tasks).finally(() => clearInterval(keepAlive));
      const stop = createOwnerStop(async () => {
        controller.abort();
        await settled;
        if (failed) throw new Error("A local subscription or handler failed.");
      });
      const health = async (kind: HarnessHealthKind): Promise<HarnessHealthReport> => {
        const active = [...drivers];
        const terminated = failed || active.some(({ wakes }) => wakes.state._tag !== "Open");
        return {
          launchIdentity: input.launchIdentity,
          harnessId: id,
          kind,
          status:
            !signal.aborted &&
            !terminated &&
            active.length === records.length &&
            (kind === "liveness" || active.every(({ ready }) => ready))
              ? "passing"
              : "failing",
          findings: terminated
            ? [
                {
                  code: "local.terminated",
                  message: "A local handler or source stopped.",
                  severity: "error",
                },
              ]
            : active.some(({ retrying }) => retrying)
              ? [
                  {
                    code: "local.pass.failed",
                    message: "A local pass failed. Waiting for the next wake.",
                    severity: "warning",
                  },
                ]
              : [],
        };
      };
      return Object.freeze({
        stop,
        readiness: () => health("readiness"),
        liveness: () => health("liveness"),
      });
    },
  });
}
