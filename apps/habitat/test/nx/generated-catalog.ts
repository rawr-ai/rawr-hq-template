import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { vi } from "vitest";

// Nx's in-memory Tree has no installed policy pack. Exercise real asset binding
// against a stable file alongside this fixture.
vi.mock("../../src/nx/workspace.js", () => ({
  resolveForWorkspace: vi.fn(async () => ({
    blueprints: [
      ["service", 5],
      ["service", 8],
      ["service", 9],
      ["service", 10],
      ["service", 11],
      ["service", 12],
      ["resource", 3],
      ["provider", 1],
      ["plugin-cli-topic", 3],
      ["app", 2],
      ["app", 3],
    ].map(([id, version]) => ({
      definition: {
        id,
        version,
        rules: [{ runner: { name: "structure", structure: "generated-catalog.ts" } }],
      },
      provenance: {
        kind: "policy-pack",
        packageName: "@habitat-ai/sdk",
        packageRoot: dirname(fileURLToPath(import.meta.url)),
        packageRelativePath: "blueprint.toml",
      },
    })),
    instances: [],
    compatibility: { ownerRoots: {}, rules: [] },
  })),
}));
