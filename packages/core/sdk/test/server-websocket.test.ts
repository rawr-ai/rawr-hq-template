import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { test } from "vitest";

test("serves overlapping calls, drains each peer and rebinds the selected listener", async () => {
  const fixture = fileURLToPath(new URL("./fixtures/server-websocket.ts", import.meta.url));
  await promisify(execFile)("bun", ["--no-install", fixture], {
    timeout: 12_000,
    killSignal: "SIGKILL",
  });
}, 15_000);
