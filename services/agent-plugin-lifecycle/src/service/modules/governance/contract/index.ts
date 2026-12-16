import { currentMainRecord } from "./current-main-record";
import { currentMainSelection } from "./current-main-selection";
import { currentMainTransition } from "./current-main-transition";

/** Governance contract composed from its current-main operation leaves. */
export const contract = {
  currentMainRecord,
  currentMainSelection,
  currentMainTransition,
};
