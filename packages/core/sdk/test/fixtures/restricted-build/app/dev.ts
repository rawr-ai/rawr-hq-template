import { defineEntrypoint } from "@habitat-ai/sdk/app";
import { app } from "./calendar.app.js";
import { processes } from "./runtime/processes.js";
import { profile } from "./runtime/profiles/writer.js";
import { start } from "./src/start.js";

export const entrypoint = defineEntrypoint({
  id: "dev",
  app,
  profile,
  process: processes.writer,
  identity: {
    app: app.id,
    process: processes.writer.id,
    entrypoint: "dev",
    deployment: "writer",
    source: "calendar",
  },
});
if (import.meta.main) await start(entrypoint);
