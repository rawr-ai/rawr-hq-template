import { mkdtemp, open, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";

import { runCommand } from "../support/run-command";

it.skipIf(process.platform === "win32").each(["abort", "timeout"])(
  "joins the writer on %s and preserves the failure when cleanup exits zero",
  async (mode) => {
    const root = await mkdtemp(path.join(tmpdir(), "habitat-command-"));
    try {
      const output = path.join(root, "output");
      await using report = await open(output, "wx");
      const controller = new AbortController();
      const reason = new Error("fixture expired");
      const options = {
        cwd: root,
        stdoutFd: report.fd,
        signal: controller.signal,
      };
      // waitFor advances fake time as it polls. Keep its 3s budget below the 10s command limit.
      if (mode === "timeout") vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const writer = runCommand(
        process.execPath,
        [
          "-e",
          `
      const { writeSync } = require("node:fs");
      process.on("SIGTERM", () => setTimeout(() => {
        writeSync(1, " closed");
        process.exit(0);
      }, 50));
      writeSync(1, "ready");
      setTimeout(() => process.exit(1), 4000);
    `,
        ],
        options
      );
      try {
        await vi.waitFor(async () => expect(await readFile(output, "utf8")).toBe("ready"), {
          timeout: 3000,
        });
      } finally {
        if (mode === "timeout") {
          vi.advanceTimersByTime(10_000);
          await expect(writer).rejects.toThrow("Command timed out after 10000ms");
        } else {
          controller.abort(reason);
          await expect(writer).rejects.toBe(reason);
        }
      }
      expect(await readFile(output, "utf8")).toBe("ready closed");
      if (mode === "timeout") return;
      await expect(
        runCommand(process.execPath, ["-e", 'require("node:fs").writeSync(1, " late")'], options)
      ).rejects.toBe(reason);
      expect(await readFile(output, "utf8")).toBe("ready closed");
    } finally {
      if (mode === "timeout") vi.useRealTimers();
      await rm(root, { recursive: true, force: true });
    }
  }
);
