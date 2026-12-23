import { defineProcessCatalog } from "@habitat-ai/sdk/app";

const pluginId = "server.local.calendar";
export const processes = defineProcessCatalog({
  peer: {
    id: "peer",
    roles: ["server"],
    harness: "local",
    pluginIdentities: [{ pluginId, instance: "peer" }],
  },
  writer: {
    id: "writer",
    roles: ["server"],
    harness: "local",
    pluginIdentities: [{ pluginId, instance: "writer" }],
  },
});
