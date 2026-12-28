import { serviceRuntimeExport } from "@habitat-ai/agent-plugin-lifecycle-service/client";
import { useService } from "@habitat-ai/sdk/plugins/cli";
import type { ServiceClients, ServiceUse } from "@habitat-ai/sdk/service";

export type Services = {
  readonly lifecycle: ServiceUse<typeof serviceRuntimeExport>;
};

/** One app-bound lifecycle service shared by every command in this topic. */
export const services: Services = { lifecycle: useService(serviceRuntimeExport) };

/** Operations available to a bound command invocation. */
export type LifecycleClient = ReturnType<ServiceClients<Services>["lifecycle"]["withInvocation"]>;
