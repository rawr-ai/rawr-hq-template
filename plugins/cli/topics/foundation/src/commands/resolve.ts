import { createOclifCommand, type OclifCommandContext } from "@habitat-ai/sdk/plugins/cli/oclif";
import { Flags } from "@oclif/core";
import { writeJsonResult } from "../output.js";
import type { services } from "../services.js";

const resolveFlags = {
  placement: Flags.boolean({ description: "Verify current production project locations" }),
};

export const resolveCommand = createOclifCommand({
  id: "resolve",
  description: "Resolve Habitat applications",
  args: {},
  flags: resolveFlags,
  effect: function* ({
    clients,
    flags,
  }: OclifCommandContext<{}, typeof resolveFlags, typeof services>) {
    return yield* clients.catalog
      .withInvocation({ invocation: undefined })
      .catalog.resolve(flags.placement ? { placement: true } : {});
  },
  async present(result, command) {
    await writeJsonResult(result);
    if (result._tag !== "Resolved" || result.placementIssues?.length) command.exit(1);
  },
});
