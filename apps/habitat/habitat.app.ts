import { plugin as agentPluginsPlugin } from "@habitat-ai/plugin-agent-plugins";
import { createPlugin as createAuthoringPlugin } from "@habitat-ai/plugin-authoring";
import { plugin as devPlugin } from "@habitat-ai/plugin-dev";
import { plugin as foundationPlugin } from "@habitat-ai/plugin-foundation";
import { defineApp } from "@habitat-ai/sdk/app";
import { runCliCommandGenerator } from "./src/generators/run-cli-command.js";
import { runCliExtensionGenerator } from "./src/generators/run-cli-extension.js";

export const habitatApp = defineApp({
  id: "habitat",
  plugins: [
    foundationPlugin,
    agentPluginsPlugin,
    devPlugin,
    createAuthoringPlugin({ runCliCommandGenerator, runCliExtensionGenerator }),
  ],
});
