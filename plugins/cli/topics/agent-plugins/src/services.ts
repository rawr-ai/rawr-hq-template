import {
  type Contract,
  serviceRuntimeExport,
} from "@habitat-ai/agent-plugin-lifecycle-service/client";
import { useService } from "@habitat-ai/sdk/plugins/cli";
import type { ServiceUse } from "@habitat-ai/sdk/service";

// Keep the large contract named so declaration emit can share it across all six commands.
export type Services = { readonly lifecycle: ServiceUse<Contract, typeof serviceRuntimeExport> };

/** One app-bound lifecycle service shared by every command in this topic. */
export const services: Services = { lifecycle: useService(serviceRuntimeExport) };
