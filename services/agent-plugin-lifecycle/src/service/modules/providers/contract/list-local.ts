import { procedureMetadata } from "@habitat-ai/sdk/service";
import { standard } from "@habitat-ai/sdk/service/schema";
import { oc } from "@orpc/contract";

import {
  ProviderListLocalRequestSchema,
  ProviderListLocalResultSchema,
} from "../model/dto/provider-lifecycle";

/** Reports native registrations in one local home independently of release selection. */
export const listLocal = oc
  .meta(
    procedureMetadata({
      idempotent: true,
      entity: "providers",
    })
  )
  .input(standard(ProviderListLocalRequestSchema))
  .output(standard(ProviderListLocalResultSchema))
  .errors({
    BAD_REQUEST: { message: "Local provider list request is invalid" },
  });
