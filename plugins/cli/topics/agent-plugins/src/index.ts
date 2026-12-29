import { defineCliTopicPlugin } from "@habitat-ai/sdk/plugins/cli";
import { checkCommand } from "./commands/check.js";
import { listCommand } from "./commands/list.js";
import { packageCommand } from "./commands/package.js";
import { statusCommand } from "./commands/status.js";
import { syncCommand } from "./commands/sync.js";
import { testCommand } from "./commands/test.js";
import { vendorsUpdateCommand } from "./commands/vendors/update.js";
import { services } from "./services.js";

/** Declares the curated lifecycle commands and their one shared service use. */
export const plugin = defineCliTopicPlugin({
  capability: "agent-plugins",
  services,
  commands: [
    checkCommand,
    listCommand,
    packageCommand,
    statusCommand,
    syncCommand,
    testCommand,
    vendorsUpdateCommand,
  ],
});
