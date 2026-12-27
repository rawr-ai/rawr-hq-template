import { type OclifCommandSource, readOclifCommandSource } from "@habitat-ai/sdk/plugins/cli/oclif";
import type { RuntimeDerivationResult } from "@habitat-ai/sdk/runtime/derivation";
import { Command, type Interfaces } from "@oclif/core";

import { type CliExecutionRef, readOclifBinding } from "./binding.js";

const bundleIdentity = Symbol("habitat.oclif-source-bundle");

export interface OclifSourceBundle {
  readonly [bundleIdentity]: true;
  readonly entries: readonly {
    readonly ref: CliExecutionRef;
    readonly source: OclifCommandSource;
  }[];
  readonly COMMANDS: Readonly<Record<string, Command.Class>>;
}

/** Cold explicit discovery projects only the derivation owner's selected command inventory. */
export function createOclifSourceBundle(derivation: RuntimeDerivationResult): OclifSourceBundle {
  const entries = derivation.cliCommandSources
    .map(({ ref, source }) => ({
      ref: Object.freeze({ ...ref }),
      source: readOclifCommandSource(source),
    }))
    .sort((left, right) =>
      left.ref.commandId < right.ref.commandId
        ? -1
        : left.ref.commandId > right.ref.commandId
          ? 1
          : 0
    );
  const commands: Record<string, Command.Class> = Object.create(null);
  for (const entry of entries) {
    const { ref, source } = entry;
    if (Object.hasOwn(commands, ref.commandId))
      throw new TypeError("Selected CLI command IDs collide.");
    class SelectedCommand extends Command {
      static override id = ref.commandId;
      static override args = source.args;
      static override flags = source.flags;

      protected override logJson(value: unknown): void {
        if (readOclifBinding(this.config).presentation) super.logJson(value);
      }

      protected override toErrorJson(error: unknown): unknown {
        if (this.parsed) return super.toErrorJson(error);

        // Native parser errors retain the command registry and argv. Project only the diagnostic.
        const diagnostic =
          error instanceof Error ? error : { name: "Error", message: "Invalid command input" };
        const code = "code" in diagnostic ? diagnostic.code : undefined;
        return {
          error: {
            name: diagnostic.name,
            message: diagnostic.message,
            oclif: { exit: Number(process.exitCode) },
            ...(typeof code === "string" && { code }),
          },
        };
      }

      protected override async catch(error: Interfaces.CommandError): Promise<void> {
        if (!("habitatRuntime" in this.config.options)) throw error;
        const binding = readOclifBinding(this.config);
        if (!binding.presentation) throw error;
        // Native catch rethrows ordinary errors and returns only after rendering JSON.
        await super.catch(error);
        binding.onJsonError(error, Number(process.exitCode));
      }

      async run(): Promise<unknown> {
        const parsed = await this.parse(this.ctor);
        const binding = readOclifBinding(this.config);
        const input = { args: parsed.args, flags: parsed.flags };
        const value = await binding.invoke(ref, source, input);
        if (binding.presentation) await source.present(value, this, input);
        return value;
      }
    }
    Object.assign(SelectedCommand, source.metadata);
    // Oclif assigns its own plugin/id metadata to native classes during loading.
    commands[ref.commandId] = SelectedCommand;
  }
  return Object.freeze({
    [bundleIdentity]: true as const,
    entries: Object.freeze(entries.map((entry) => Object.freeze(entry))),
    COMMANDS: Object.freeze(commands),
  });
}

/** App-private helper that attaches one cold app-native Oclif command without altering public host exports. */
export function attachAppNativeCommand(
  bundle: OclifSourceBundle,
  id: string,
  command: Command.Class
): OclifSourceBundle {
  const verified = readOclifSourceBundle(bundle);
  if (Object.hasOwn(verified.COMMANDS, id)) {
    throw new TypeError("Selected CLI command IDs collide.");
  }
  const commands: Record<string, Command.Class> = Object.assign(
    Object.create(null),
    verified.COMMANDS,
    { [id]: command }
  );
  return Object.freeze({
    [bundleIdentity]: true as const,
    entries: verified.entries,
    COMMANDS: Object.freeze(commands),
  });
}

export function readOclifSourceBundle(value: OclifSourceBundle): OclifSourceBundle {
  if (typeof value !== "object" || value === null || value[bundleIdentity] !== true) {
    throw new TypeError("Native Oclif mounting requires its cold selected source bundle.");
  }
  return value;
}
