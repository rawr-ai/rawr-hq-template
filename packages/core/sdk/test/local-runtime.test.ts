import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, test } from "vitest";

test.each([
  ["procedure-policy", "procedure policy complete"],
  ["local-runtime", "local fixture complete"],
  ["shared-local-runtime", "shared local fixture complete"],
])(
  "runs the installed public API example %s",
  async (file, expected) => {
    const fixture = fileURLToPath(new URL(`./fixtures/${file}.ts`, import.meta.url));
    const { stdout } = await promisify(execFile)("bun", [fixture], {
      timeout: 24_000,
      killSignal: "SIGKILL",
    });
    expect(stdout.trim()).toBe(expected);
  },
  26_000
);
