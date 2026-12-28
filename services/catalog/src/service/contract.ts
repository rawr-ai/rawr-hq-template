import { type AugmentedRouterContract, oc } from "@orpc/contract";
import { contract as catalog } from "./modules/catalog/contract/index.js";

const routes: { readonly catalog: typeof catalog } = { catalog };

/** Private aggregate used for client inference. */
export type Contract = AugmentedRouterContract<typeof routes, object>;

/** Root Habitat semantic contract composed from the catalog module. */
export const contract: Contract = oc.router(routes);
