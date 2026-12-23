import { handle } from "@oclif/core";
import { Effect } from "effect";
import { syncCommand } from "../../src/commands/sync.js";
import { parse, program, recordingBoundary } from "./fixture.js";

const cache = "native cached stdin is not this invocation";
const nativeGlobals = Object.assign(globalThis, { oclif: { stdinCache: cache } });
const recording = recordingBoundary();
try {
  const parsed = await parse(syncCommand, process.argv.slice(2));
  await Effect.runPromise(program(syncCommand, parsed, recording));
  process.stdout.write(
    JSON.stringify({
      calls: recording.calls,
      cacheUnchanged: nativeGlobals.oclif.stdinCache === cache,
    })
  );
} catch (error) {
  if (recording.calls.length !== 0 || recording.invocations.length !== 0) {
    throw new Error("Invalid stdin reached the lifecycle service", { cause: error });
  }
  if (!(error instanceof Error)) throw error;
  await handle(error);
}
