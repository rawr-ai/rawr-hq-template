import {
  SSH_SYNC_APPLY_PREFLIGHT_FLAG,
  SSH_SYNC_CODEX_DISABLED_PRESERVATION_FLAG,
  SSH_SYNC_REQUIRE_READ_ONLY_CODEX_FLAG,
  SSH_SYNC_STDIN_FLAG,
} from "@habitat-ai/agent-plugin-lifecycle-service/client";
import { createOclifCommand, type OclifCommandContext } from "@habitat-ai/sdk/plugins/cli/oclif";
import { Flags } from "@oclif/core";
import { Effect } from "effect";
import {
  channelFlags,
  readCodexSkillObservation,
  SyncInputError,
  textFlag,
  withSshSyncStdin,
} from "../flags.js";
import { channelTargets, locator } from "../input.js";
import { present } from "../output.js";
import type { services } from "../services.js";

const syncFlags = {
  ...channelFlags,
  "dry-run": Flags.boolean({ description: "Preview sync without applying changes" }),
  "claude-from-ref": textFlag({
    description:
      "Bare installed Claude tag to verify against local history on each host. Requires --selection-pin.",
    dependsOn: ["selection-pin"],
  }),
  [SSH_SYNC_APPLY_PREFLIGHT_FLAG]: Flags.boolean({
    hidden: true,
    dependsOn: ["selection-pin"],
    exclusive: ["dry-run", SSH_SYNC_REQUIRE_READ_ONLY_CODEX_FLAG, "codex-skills-observation-stdin"],
  }),
  [SSH_SYNC_REQUIRE_READ_ONLY_CODEX_FLAG]: Flags.boolean({
    hidden: true,
    dependsOn: ["dry-run", "selection-pin"],
  }),
  [SSH_SYNC_CODEX_DISABLED_PRESERVATION_FLAG]: Flags.string({
    hidden: true,
    allowStdin: false,
    multiple: true,
    multipleNonGreedy: true,
    dependsOn: ["selection-pin"],
    exclusive: [
      "dry-run",
      SSH_SYNC_APPLY_PREFLIGHT_FLAG,
      SSH_SYNC_REQUIRE_READ_ONLY_CODEX_FLAG,
      "codex-skills-observation-stdin",
    ],
  }),
  [SSH_SYNC_STDIN_FLAG]: Flags.boolean({
    hidden: true,
    dependsOn: ["selection-pin"],
    exclusive: ["codex-skills-observation-stdin"],
  }),
  "codex-skills-observation-stdin": Flags.boolean({
    description: "Read a Codex skills/list observation as JSON from piped stdin",
    dependsOn: ["dry-run"],
  }),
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
    const sshStdin = flags[SSH_SYNC_STDIN_FLAG] === true;
    if (sshStdin && flags.target.some((target) => "ssh" in target)) {
      return yield* Effect.fail(new SyncInputError("SSH sync stdin requires local targets."));
    }
    const targets = channelTargets(flags);
    const applyPreflight = flags[SSH_SYNC_APPLY_PREFLIGHT_FLAG] === true;
    const expectedCodexDisabledPreservation = flags[SSH_SYNC_CODEX_DISABLED_PRESERVATION_FLAG];
    const codexSkillObservation = flags["codex-skills-observation-stdin"]
      ? yield* Effect.tryPromise({
          try: () => readCodexSkillObservation(process.stdin, process.stdin.isTTY),
          catch: (cause) =>
            cause instanceof Error
              ? new SyncInputError(cause.message, cause)
              : new SyncInputError("Failed to read Codex skills observation."),
        })
      : undefined;
    const sync = Effect.suspend(() =>
      clients.lifecycle.withInvocation({ invocation: undefined }).providers.sync({
        channel: flags.channel,
        locator: locator(flags),
        targets,
        ...(flags["selection-pin"] === undefined
          ? {}
          : { expectedSelectionPin: flags["selection-pin"] }),
        ...(flags["claude-from-ref"] === undefined
          ? {}
          : { claudeFromRef: flags["claude-from-ref"] }),
        ...(expectedCodexDisabledPreservation === undefined
          ? {}
          : { expectedCodexDisabledPreservation }),
        ...(flags["dry-run"] ? { dryRun: true as const } : {}),
        ...(applyPreflight ? { applyPreflight: true as const } : {}),
        ...(codexSkillObservation === undefined ? {} : { codexSkillObservation }),
      })
    );
    return {
      operation: "providers.sync" as const,
      json: flags.json === true,
      result: yield* sshStdin ? withSshSyncStdin(process.stdin, process.stdin.isTTY, sync) : sync,
    };
  },
  async present(outcome, command) {
    await present(outcome, command);
  },
});
