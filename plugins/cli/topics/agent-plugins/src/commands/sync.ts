import { createOclifCommand, type OclifCommandContext } from "@habitat-ai/sdk/plugins/cli/oclif";
import { Flags } from "@oclif/core";
import { channelFlags } from "../flags.js";
import { channelTargets, locator } from "../input.js";
import { present } from "../output.js";
import type { services } from "../services.js";

const syncFlags = {
  ...channelFlags,
  "dry-run": Flags.boolean({ description: "Preview sync without applying changes" }),
};

/** Converges only the reviewed channel against caller-selected provider homes. */
export const syncCommand = createOclifCommand({
  id: "agent:plugins:sync",
  description: "Converge native providers to the reviewed channel",
  args: {},
  flags: syncFlags,
  effect: function* ({
    flags,
    clients,
  }: OclifCommandContext<{}, typeof syncFlags, typeof services>) {
    const targets = channelTargets(flags);
    return {
      operation: "providers.sync" as const,
      json: flags.json === true,
      result: yield* clients.lifecycle.withInvocation({ invocation: undefined }).providers.sync({
        channel: flags.channel,
        locator: locator(flags),
        targets,
        ...(flags["selection-pin"] === undefined
          ? {}
          : { expectedSelectionPin: flags["selection-pin"] }),
        ...(flags["dry-run"] ? { dryRun: true as const } : {}),
      }),
    };
  },
  async present(outcome, command) {
    await present(outcome, command);
  },
});
