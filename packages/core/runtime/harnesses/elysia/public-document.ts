import type { RouterContract } from "@orpc/contract";
import { DEFAULT_OPENAPI_METHOD, getOpenAPIMeta, OpenAPIGenerator } from "@orpc/openapi";
import { walkProcedureContractsAsync } from "@orpc/server";
import { mergeHttpPath, pathToHttpPath } from "@orpc/shared";
import type { ElysiaRoutePayload } from "../../process-runtime/src/adapters/elysia";
import type { WebSocketProjection } from "../../process-runtime/src/adapters/websocket";
import type { MountReadySurfaceRuntimeRecord } from "../../process-runtime/src/mount-ready-process";
import type { ElysiaHarnessConfig } from "./index";
import { assertRouteOwnership, type SurfaceRoute } from "./route-overlap";

/** Reserve all paths before binding. Generate one document from native public contracts. */
export async function prepareServerRoutes(
  records: readonly MountReadySurfaceRuntimeRecord<ElysiaRoutePayload>[],
  publication: ElysiaHarnessConfig["publicDocument"]
) {
  const upgrades = new Map<`/${string}`, WebSocketProjection>();
  const contracts: Record<string, RouterContract> = Object.create(null);
  const routes: SurfaceRoute[] = [];
  const publicPaths = new Set<string>();
  const hasPublic = records.some((record) => record.payload.kind === "server/api");
  if (hasPublic && publication === undefined)
    throw new TypeError("Public server surfaces require explicit publication configuration.");
  if (hasPublic && publication) {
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
    const socket = record.payload.webSocket;
    if (socket) {
      if (
        upgrades.has(socket.path) ||
        (publication && publication.path.replace(/\/$/, "") === socket.path)
      )
        throw new TypeError(
          "WebSocket upgrade paths must be distinct from each other and publication."
        );
      upgrades.set(socket.path, socket);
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
  if (upgrades.size) {
    // Native matchers already know how to resolve dynamic and internal routes.
    const methods = new Set(routes.map(({ method }) => method));
    for (const path of upgrades.keys()) {
      for (const { payload } of records) {
        for (const method of methods) {
          if (await payload.matches(method, path))
            throw new TypeError("A WebSocket upgrade path is claimed by a native handler.");
        }
      }
    }
  }
  if (!hasPublic || !publication) return { upgrades, document: undefined };
  // Preserve the previously published document version across the native default change.
  const document = await new OpenAPIGenerator().generate(contracts, {
    version: "3.1.2",
    base: { info: publication.info },
  });
  return { upgrades, document: JSON.stringify(document) };
}
