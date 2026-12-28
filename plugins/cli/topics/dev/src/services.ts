import { serviceRuntimeExport } from "@habitat-ai/dev-service/client";
import { useService } from "@habitat-ai/sdk/plugins/cli";
import type { ServiceUse } from "@habitat-ai/sdk/service";

export type Services = {
  readonly dev: ServiceUse<typeof serviceRuntimeExport>;
};

/** One app-bound developer service shared by every retained command. */
export const services: Services = { dev: useService(serviceRuntimeExport) };
