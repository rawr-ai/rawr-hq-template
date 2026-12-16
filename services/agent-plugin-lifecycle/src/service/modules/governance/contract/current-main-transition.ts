import { procedureMetadata } from "@habitat-ai/sdk/service";
import { standard } from "@habitat-ai/sdk/service/schema";
import { oc } from "@orpc/contract";
import {
  CurrentMainTransitionInputSchema,
  CurrentMainTransitionResultSchema,
} from "../model/dto/current-main-transition";

/** Verifies current-main continuity between an event base and its exact tested result. */
export const currentMainTransition = oc
  .meta(
    procedureMetadata({
      idempotent: true,
      audit: "full",
      entity: "governance",
    })
  )
  .input(standard(CurrentMainTransitionInputSchema))
  .output(standard(CurrentMainTransitionResultSchema));
