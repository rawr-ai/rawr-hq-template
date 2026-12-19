import type { RouterContract } from "@orpc/contract";
import { DEFAULT_OPENAPI_METHOD, getOpenAPIMeta, OpenAPIGenerator } from "@orpc/openapi";
import { walkProcedureContractsAsync } from "@orpc/server";
import { mergeHttpPath, pathToHttpPath } from "@orpc/shared";
import type { ElysiaRoutePayload } from "../../process-runtime/src/adapters/elysia";
import type { MountReadySurfaceRuntimeRecord } from "../../process-runtime/src/mount-ready-process";
import type { ElysiaHarnessConfig } from "./index";
import { assertRouteOwnership, type SurfaceRoute } from "./route-overlap";

/** Generate once from native document-only contracts, never merge generated documents. */
export async function createPublicDocument(
  records: readonly MountReadySurfaceRuntimeRecord<ElysiaRoutePayload>[],
  publication: ElysiaHarnessConfig["publicDocument"]
): Promise<string | undefined> {
  const contracts: Record<string, RouterContract> = Object.create(null);
  const routes: SurfaceRoute[] = [];
  const publicPaths = new Set<string>();
  const hasPublic = records.some((record) => record.payload.kind === "server/api");
  if (hasPublic && publication === undefined)
    throw new TypeError("Public server surfaces require explicit publication configuration.");
  if (hasPublic && publication !== undefined) {
    for (const { payload } of records) {
      if (await payload.matches("GET", publication.path as `/${string}`))
        throw new TypeError("The publication path is claimed by a native handler.");
    }
  }
  for (const record of records) {
    if (record.payload.kind === "server/internal") {
      for (const route of await record.payload.routes()) routes.push({ record, ...route });
      continue;
    }
    if (Object.hasOwn(contracts, record.surfacePlanId))
      throw new TypeError("A public server surface is duplicated.");
    const contract = await record.payload.document();
    contracts[record.surfacePlanId] = contract;
    await walkProcedureContractsAsync(contract, (procedure, path) => {
      const meta = getOpenAPIMeta(procedure);
      const localPath = meta?.path ?? pathToHttpPath(path);
      const fullPath = meta?.prefix ? mergeHttpPath(meta.prefix, localPath) : localPath;
      const method = meta?.method ?? DEFAULT_OPENAPI_METHOD;
      const key = method + " " + fullPath;
      if (publicPaths.has(key)) throw new TypeError("Public HTTP routes conflict.");
      publicPaths.add(key);
      routes.push({ record, method, path: fullPath });
    });
  }
  await assertRouteOwnership(routes);
  if (!hasPublic || publication === undefined) return undefined;
  // Preserve the previously published document version across the native default change.
  const document = await new OpenAPIGenerator().generate(contracts, {
    version: "3.1.2",
    base: { info: publication.info },
  });
  return JSON.stringify(document);
}
