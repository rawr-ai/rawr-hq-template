import { standard, type TypeBoxStandardSchema } from "@habitat-ai/sdk/service/schema";
import { oc } from "@orpc/contract";
import { ResolveCatalogInputSchema, ResolveCatalogResultSchema } from "../model/dto/catalog.js";
import {
  CheckCatalogInputSchema,
  CheckCatalogResultSchema,
  ObserveInputSchema,
  ObserveResultSchema,
} from "../model/dto/check.js";

const resolveInput: TypeBoxStandardSchema<typeof ResolveCatalogInputSchema> =
  standard(ResolveCatalogInputSchema);
const resolveOutput: TypeBoxStandardSchema<typeof ResolveCatalogResultSchema> = standard(
  ResolveCatalogResultSchema
);
const checkInput: TypeBoxStandardSchema<typeof CheckCatalogInputSchema> =
  standard(CheckCatalogInputSchema);
const checkOutput: TypeBoxStandardSchema<typeof CheckCatalogResultSchema> =
  standard(CheckCatalogResultSchema);

/** Catalog procedure group exposed through the module contract face. */
export const catalog = {
  resolve: oc.input(resolveInput).output(resolveOutput),
  check: oc.input(checkInput).output(checkOutput),
  observe: oc.input(standard(ObserveInputSchema)).output(standard(ObserveResultSchema)),
};
