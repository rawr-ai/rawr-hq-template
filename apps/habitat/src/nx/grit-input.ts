import { createHash } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { access, stat } from "node:fs/promises";
import { gritInstallation } from "../../runtime/sources.js";
import { cliPackageRoot } from "../product-version.js";

/** A cache hit skips the provider. Observe the native file without running Grit or its installer. */
export async function gritInput(): Promise<string | undefined> {
  const { command, binary } = gritInstallation(cliPackageRoot());
  const { expected } = binary;
  if (!expected) return;
  const file = await stat(command);
  if (!file.isFile() || file.size !== expected.bytes) return;
  if (process.platform !== "win32") await access(command, constants.X_OK);

  const digest = createHash("sha256");
  // The end offset is inclusive. Read at most one byte beyond the pinned size.
  for await (const chunk of createReadStream(command, {
    end: expected.bytes,
    highWaterMark: 1_048_576,
  })) {
    digest.update(chunk);
  }
  if (digest.digest("hex") === expected.sha256) {
    return `${process.platform}-${process.arch} ${expected.sha256}`;
  }
}
