import { createOclifCommand, type OclifCommandContext } from "@habitat-ai/sdk/plugins/cli/oclif";
import { Flags } from "@oclif/core";
import { targetFlag } from "../flags.js";
import { present } from "../output.js";
import type { services } from "../services.js";

const listFlags = {
  target: targetFlag({
    required: true,
    description: "One local home, for example codex=/absolute/home",
  }),
  json: Flags.boolean({ description: "Emit the versioned local registration report as JSON" }),
};

/** Inspect a single native home without a content checkout or a selected release. */
export const listCommand = createOclifCommand({
  id: "agent:plugins:list",
  description: "List local plugin registrations and report gaps in coverage",
  args: {},
  flags: listFlags,
  effect: function* ({
    flags,
    clients,
  }: OclifCommandContext<{}, typeof listFlags, typeof services>) {
    return {
      operation: "providers.listLocal" as const,
      json: flags.json === true,
      result: yield* clients.lifecycle
        .withInvocation({ invocation: undefined })
        .providers.listLocal({
          target: flags.target,
        }),
    };
  },
  async present(outcome, command) {
    await present(outcome, command);
  },
});
