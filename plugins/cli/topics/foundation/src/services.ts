import { serviceRuntimeExport } from "@habitat-ai/catalog-service/client";
import { useService } from "@habitat-ai/sdk/plugins/cli";
import type { ServiceUse } from "@habitat-ai/sdk/service";

export type Services = {
  readonly catalog: ServiceUse<typeof serviceRuntimeExport>;
};

export const services: Services = {
  catalog: useService(serviceRuntimeExport, {
    binding: {
      scope: { kind: "runtime.config", key: "habitat.catalog.scope" },
      config: { kind: "runtime.config", key: "habitat.catalog.config" },
    },
  }),
};
