import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "vitest";
import { verifyCodexDisabledMarketplacePin } from "../support/agent-plugin-native-matrix";

it.skipIf(process.env.HABITAT_NATIVE_AGENT_ACCEPTANCE !== "1" || process.platform === "win32")(
  "preserves a disabled member across native marketplace pins in Codex 0.177.1",
  async () => {
    const codex = process.env.HABITAT_ACCEPTANCE_CODEX_BIN;
    const git = process.env.HABITAT_ACCEPTANCE_GIT_BIN;
    if (codex === undefined || git === undefined) {
      throw new Error("Codex marketplace pin acceptance requires explicit Codex and Git binaries.");
    }
    const ownedRoot = await mkdtemp(join(tmpdir(), "habitat-codex-marketplace-pin-"));
    try {
      await verifyCodexDisabledMarketplacePin({
        root: join(ownedRoot, "native-fixture"),
        binaries: { codex, git },
        signal: AbortSignal.timeout(180_000),
      });
    } finally {
      await rm(ownedRoot, { recursive: true, force: true });
    }
  },
  210_000
);
