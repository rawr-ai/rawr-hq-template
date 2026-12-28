import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { useService } from "@habitat-ai/sdk/service";
import { Effect, FileSystem, Path } from "effect";
import * as catalog from "../../../../src/client";

test("Catalog selects a cold service and checks unknown results through the client", async () => {
  const root = await mkdtemp(join(tmpdir(), "catalog-runtime-export-"));
  try {
    const { serviceRuntimeExport, createClient, parseResolveResult, parseCheckResult } = catalog;
    expect(Object.keys(catalog).sort()).toEqual([
      "contract",
      "createClient",
      "definition",
      "parseCheckResult",
      "parseResolveResult",
      "serviceRuntimeExport",
    ]);
    expect(Reflect.ownKeys(serviceRuntimeExport).sort()).toEqual(["kind", "serviceId"]);
    expect(useService(serviceRuntimeExport).serviceId).toBe("habitat.catalog");
    let operations = 0;
    const filesystem = await Effect.runPromise(
      Effect.gen(function* () {
        return { fileSystem: yield* FileSystem.FileSystem, path: yield* Path.Path };
      }).pipe(Effect.provide(NodeServices.layer))
    );
    const client = createClient({
      deps: {
        ...filesystem,
        ruleEvaluation: {
          evaluate: () => {
            operations++;
            return Effect.succeed({ results: [] });
          },
        },
        sourceInventory: {
          observe: () => {
            operations++;
            return Effect.succeed({ paths: [], trackedNonFilePaths: [] });
          },
        },
      },
      scope: { workspaceRoot: root },
      config: {
        policyPack: {
          name: "test-pack",
          packageJsonPath: join(root, "package.json"),
          manifestPath: join(root, "habitat-pack.json"),
        },
      },
    });
    expect(operations).toBe(0);
    const resolution = await client.catalog.resolve({});
    expect(resolution._tag).toBe("Rejected");
    expect(await parseResolveResult(resolution)).toEqual(resolution);
    const check = await client.catalog.check({});
    expect(await parseCheckResult(check)).toEqual(check);
    await expect(parseResolveResult(check)).rejects.toThrow(TypeError);
    await expect(parseCheckResult(resolution)).rejects.toThrow(TypeError);
    await expect(parseResolveResult({ ...resolution, issues: [] })).rejects.toThrow(TypeError);
    await expect(parseCheckResult({ ...check, extra: true })).rejects.toThrow(TypeError);
    expect(parseResolveResult).not.toHaveProperty("schema");
    expect(parseCheckResult).not.toHaveProperty("schema");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
