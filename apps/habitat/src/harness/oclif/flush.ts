import { Errors } from "@oclif/core";

// Core 5.1.18 leaves a drain listener behind when the empty write succeeds.
// Keep its timeout and exit semantics, but own the listener only while waiting.
export async function flushStdout(
  stdout: NodeJS.WritableStream,
  timeoutMs = 10_000
): Promise<void> {
  if (stdout.write("")) return;
  await new Promise<void>((resolve, reject) => {
    const drained = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      stdout.off("drain", drained);
      reject(new Errors.CLIError("timed out"));
    }, timeoutMs);
    timer.unref();
    stdout.once("drain", drained);
  });
}
