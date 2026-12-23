import { expect, test } from "bun:test";
import { PassThrough } from "node:stream";
import { Cause, Deferred, Effect, Exit } from "effect";
import { SyncInputError, withSshSyncStdin } from "../src/flags.js";

function expectDetached(stdin: PassThrough) {
  for (const event of ["data", "end", "close", "error"]) {
    expect(stdin.listenerCount(event)).toBe(0);
  }
  if (!stdin.destroyed) expect(stdin.isPaused()).toBe(true);
}

test("a piped handshake gates provider invocation and releases stdin on normal completion", async () => {
  const stdin = new PassThrough();
  let calls = 0;
  const sync = Effect.sync(() => ++calls);
  const result = Effect.runPromise(withSshSyncStdin(stdin, false, sync));
  expect(calls).toBe(0);
  stdin.write(Uint8Array.of(1));
  expect(await result).toBe(1);
  expect(calls).toBe(1);
  expect(stdin.writableEnded).toBe(false);
  expectDetached(stdin);
  stdin.destroy();
});

test("a TTY is refused without reading or invoking the provider", async () => {
  const stdin = new PassThrough();
  let calls = 0;
  const result = Effect.runPromise(
    withSshSyncStdin(
      stdin,
      true,
      Effect.sync(() => ++calls)
    )
  );
  await expect(result).rejects.toThrow("piped stdin");
  expect(calls).toBe(0);
  expect(stdin.listenerCount("data")).toBe(0);
  stdin.destroy();
});

for (const [name, disconnect] of [
  ["EOF", (stdin: PassThrough) => stdin.end()],
  ["close", (stdin: PassThrough) => stdin.destroy()],
  ["error", (stdin: PassThrough) => stdin.destroy(new Error("pipe failed"))],
  ["unexpected second byte", (stdin: PassThrough) => stdin.write(Uint8Array.of(1))],
] as const) {
  test(`SSH sync interrupts in-flight provider work on ${name}`, async () => {
    const stdin = new PassThrough();
    const started = Deferred.makeUnsafe<void>();
    let laterWrite = false;
    let released = false;
    const sync = Effect.gen(function* () {
      yield* Deferred.succeed(started, undefined);
      yield* Effect.sleep("1 second");
      laterWrite = true;
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          released = true;
        })
      )
    );
    const result = Effect.runPromiseExit(withSshSyncStdin(stdin, false, sync));
    stdin.write(Uint8Array.of(1));
    await Effect.runPromise(Deferred.await(started));
    disconnect(stdin);
    const exit = await result;
    if (Exit.isSuccess(exit)) throw new Error("Expected the SSH exchange to fail");
    expect(exit.cause.reasons.filter(Cause.isFailReason).map((reason) => reason.error)).toEqual([
      expect.any(SyncInputError),
    ]);
    expect(Cause.hasDies(exit.cause)).toBe(false);
    expect(released).toBe(true);
    expect(laterWrite).toBe(false);
    expectDetached(stdin);
    stdin.destroy();
  });
}
