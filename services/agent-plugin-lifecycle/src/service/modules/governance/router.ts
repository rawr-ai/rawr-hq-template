import { currentMainRecord } from "./router/current-main-record";
import { currentMainSelection } from "./router/current-main-selection";
import { currentMainTransition } from "./router/current-main-transition";

/** Governance operation tree composed for aggregate implementation at the service root. */
export const router = {
  currentMainRecord,
  currentMainSelection,
  currentMainTransition,
};
