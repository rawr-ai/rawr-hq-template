import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { flushStdout } from "../../src/harness/oclif/flush";

describe("Oclif stdout settlement", () => {
  it("does not leave a listener on a writable stream", async () => {
    const output = new PassThrough();
    const sentinel = () => {};
    output.on("drain", sentinel);
    for (let i = 0; i < 4; i++) {
      await flushStdout(output);
      expect(output.listeners("drain")).toEqual([sentinel]);
    }
  });

  it("waits for a genuinely backpressured reader and keeps the output intact", async () => {
    const output = new PassThrough({ highWaterMark: 1 });
    const payload = Buffer.alloc(128 * 1024, 65);
    expect(output.write(payload)).toBe(false);
    expect(output.writableNeedDrain).toBe(true);
    const order: string[] = [];
    output.once("drain", () => order.push("drain"));
    const pending = flushStdout(output).then(() => order.push("settled"));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(order).toEqual([]);
    expect(output.read().equals(payload)).toBe(true);
    await pending;
    expect(order).toEqual(["drain", "settled"]);
    expect(output.listenerCount("drain")).toBe(0);
  });

  it("removes only its own listener on timeout and preserves the native exit", async () => {
    const output = new PassThrough({ highWaterMark: 1 });
    const sentinel = () => {};
    output.on("drain", sentinel);
    expect(output.write("blocked")).toBe(false);
    await expect(flushStdout(output, 10)).rejects.toMatchObject({
      message: "timed out",
      oclif: { exit: 2 },
    });
    expect(output.listeners("drain")).toEqual([sentinel]);
    output.destroy();
  });
});
