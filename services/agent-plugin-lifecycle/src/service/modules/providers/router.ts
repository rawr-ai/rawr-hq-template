import { listLocal } from "./router/list-local";
import { status } from "./router/status";
import { sync } from "./router/sync";
import { test } from "./router/test";

/**
 * Composes the Providers module's public operations for the service root.
 *
 * Provider transitions remain authored in the named router leaves; this face
 * only preserves the module’s public operations.
 */
export const router = { listLocal, test, status, sync };
