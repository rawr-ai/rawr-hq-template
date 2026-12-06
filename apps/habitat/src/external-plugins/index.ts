import { attachAppNativeCommand, type OclifSourceBundle } from "../harness/oclif/source-bundle.js";
import { EXTERNAL_PLUGIN_COMMANDS, UPDATE_HOOK } from "./commands.js";

/** Attach the closed seven-command external CLI extension surface through the app-private seam. */
export function attachExternalPluginCommands(bundle: OclifSourceBundle): OclifSourceBundle {
  let current = bundle;
  for (const [id, command] of EXTERNAL_PLUGIN_COMMANDS) {
    current = attachAppNativeCommand(current, id, command);
  }
  return current;
}

export { EXTERNAL_PLUGIN_COMMANDS, UPDATE_HOOK };
