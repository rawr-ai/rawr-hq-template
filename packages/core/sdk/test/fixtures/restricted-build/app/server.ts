import { defineEntrypoint } from "@habitat-ai/sdk/app";
import { app } from "./calendar.app.js";
import { processes } from "./runtime/processes.js";
import { profile } from "./runtime/profiles/peer.js";
import { start } from "./src/start.js";

export const entrypoint = defineEntrypoint({
  id: "server",
  app,
  profile,
  process: processes.peer,
  identity: {
    app: app.id,
    process: processes.peer.id,
    entrypoint: "server",
    deployment: "peer",
    source: "calendar",
  },
});
if (import.meta.main) await start(entrypoint);
