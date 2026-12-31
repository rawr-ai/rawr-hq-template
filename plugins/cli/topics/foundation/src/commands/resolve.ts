import { createOclifCommand, type OclifCommandContext } from "@habitat-ai/sdk/plugins/cli/oclif";
import { Flags } from "@oclif/core";
import { writeJsonResult, writeResult } from "../output.js";
import type { services } from "../services.js";

const resolveFlags = {
  placement: Flags.boolean({ description: "Report production placement issues and repairs" }),
  json: Flags.boolean({ description: "Include the full catalog in machine-readable JSON" }),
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
  async present(result, command, { flags }) {
    if (flags.placement && !flags.json) {
      const issues = result._tag === "Rejected" ? result.issues : result.placementIssues;
      const lines = (issues ?? []).map(
        ({ path, code, message }) => `${path || "."} [${code}] ${message}`
      );
      if (result._tag === "Resolved" && result.placementTruncation)
        lines.push(result.placementTruncation.message);
      await writeResult(lines.length ? lines.join("\n") : "No placement issues found.");
    } else if (result._tag === "Resolved") {
      // Only the managed workspace verifier consumes the candidate paths.
      const { sourceCandidates: _sourceCandidates, ...output } = result;
      await writeJsonResult(output);
    } else {
      await writeJsonResult(result);
    }
    if (result._tag !== "Resolved" || result.placementIssues?.length) command.exit(1);
  },
});
