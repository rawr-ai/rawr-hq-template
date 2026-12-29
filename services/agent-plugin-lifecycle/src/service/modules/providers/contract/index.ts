import { listLocal } from "./list-local";
import { status } from "./status";
import { sync } from "./sync";
import { test } from "./test";

/** Composes native observations and lifecycle operations. */
export const contract = {
  listLocal,
  test,
  status,
  sync,
};
