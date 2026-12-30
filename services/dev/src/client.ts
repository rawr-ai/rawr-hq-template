import { ChildProcessRuntimeResource } from "@habitat-ai/resource-child-process/runtime";
import { FilesystemRuntimeResource } from "@habitat-ai/resource-filesystem/runtime";
import { defineService, resourceDep, sealService } from "@habitat-ai/sdk/service";
import {
  createRouterClient,
  type InferRouterInitialContext,
  type RouterClient,
} from "@orpc/server";
import { Context as NativeContext } from "effect";
import { router } from "./service/router";

type RouterInitialContext = InferRouterInitialContext<typeof router>;
type CallerContext = Partial<Pick<RouterInitialContext, "effect/context">>;

/** Ready capabilities needed by an unmanaged native client. */
export type CreateClientOptions = Pick<RouterInitialContext, "deps" | "scope" | "config">;

/** Typed local procedures, with optional native caller Effect context. */
export type Client = RouterClient<typeof router, CallerContext>;

/** Constructs the public local client without constructing a runtime or provider. */
export function createClient({ deps, scope, config }: CreateClientOptions): Client {
  return createRouterClient(router, {
    context: (caller: CallerContext) =>
      ({
        deps,
        scope,
        config,
        invocation: {},
        provided: {},
        "effect/context": caller["effect/context"] ?? NativeContext.empty(),
      }) satisfies RouterInitialContext,
  });
}

/** Cold native dependency declaration; command targets are explicit per-invocation inputs. */
const definition = defineService({
  id: "habitat.dev",
  deps: {
    filesystem: resourceDep(FilesystemRuntimeResource),
    childProcess: resourceDep(ChildProcessRuntimeResource),
  },
});

/** Expose all completed development operations to the selected process. */
export const serviceRuntimeExport = sealService(definition, { view: router });
