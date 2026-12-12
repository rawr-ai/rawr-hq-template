import { deriveRuntimeArtifacts } from "@habitat-ai/sdk/runtime/derivation";
import { entrypoint } from "../cli.js";
import { attachExternalPluginCommands, UPDATE_HOOK } from "./external-plugins/index.js";
import { attachAppNativeCommand } from "./harness/oclif/source-bundle.js";
import { createOclifSourceBundle } from "./host.js";
import { VersionCheckCommand } from "./lib/version-check.js";

export const sourceBundle = attachExternalPluginCommands(
  attachAppNativeCommand(
    createOclifSourceBundle(
      deriveRuntimeArtifacts({ entrypoint, profileId: entrypoint.profile.id })
    ),
    "version:check",
    VersionCheckCommand
  )
);
export const COMMANDS = sourceBundle.COMMANDS;
export { FINALLY_HOOK } from "./host.js";
export { UPDATE_HOOK };
