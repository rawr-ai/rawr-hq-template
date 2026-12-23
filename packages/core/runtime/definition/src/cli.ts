import type { RuntimeSchema } from "../../schema/src/runtime-schema";
import type { HabitatEffect } from "./effect";
import type { EffectExecutionPolicy } from "./execution";
import type { BoundaryTelemetry, EffectBoundaryContext } from "./execution-context";
import {
  freezeLocalExecutionPolicy,
  type LocalEffectProgram,
  type LocalProgramError,
  type LocalProgramOutput,
  type LocalProgramRequirements,
} from "./local-effect";
import {
  assertNoPluginClassificationFields,
  definePlugin,
  frozenProjection,
  type LanePluginInput,
  type PluginDefinition,
} from "./plugin";
import type { RuntimeResourceMap } from "./provider";
import type { ResourceRequirement } from "./resource";
import type { ServiceClients, ServiceUses } from "./service";

export interface CommandExecutionContext<I, U extends ServiceUses = Record<never, never>> {
  readonly input: I;
  readonly clients: ServiceClients<U>;
  readonly resources: RuntimeResourceMap;
  readonly telemetry: BoundaryTelemetry;
  readonly execution: EffectBoundaryContext;
}

export interface CommandDescriptor<
  I = unknown,
  A = unknown,
  E = unknown,
  R = unknown,
  C = CommandExecutionContext<I>,
> {
  readonly kind: "cli.command";
  readonly id: string;
  readonly inputSchema: RuntimeSchema<I>;
  /** Exact native contribution; only its selected host interprets this value. */
  readonly source: unknown;
  readonly policy: EffectExecutionPolicy;
  readonly effect: (
    context: C
  ) => HabitatEffect<A, E, R> | Generator<HabitatEffect<unknown, unknown, unknown>, A, unknown>;
}

/** Cold command grammar; parsing, presentation and dispatch stay native host concerns. */
export function defineCommand<
  I,
  C extends CommandExecutionContext<I>,
  P extends LocalEffectProgram,
>(input: {
  readonly id: string;
  readonly input: RuntimeSchema<I>;
  readonly source: unknown;
  readonly policy?: EffectExecutionPolicy;
  readonly effect: (context: C) => P;
}): CommandDescriptor<
  I,
  LocalProgramOutput<P>,
  LocalProgramError<P>,
  LocalProgramRequirements<P>,
  NoInfer<C>
> {
  return Object.freeze({
    kind: "cli.command",
    id: input.id,
    inputSchema: input.input,
    source: input.source,
    policy: freezeLocalExecutionPolicy(input.policy),
    effect: input.effect,
  }) as CommandDescriptor<
    I,
    LocalProgramOutput<P>,
    LocalProgramError<P>,
    LocalProgramRequirements<P>,
    C
  >;
}

type AnyCommand = CommandDescriptor<unknown, unknown, unknown, unknown, never>;

// Check each command against its own parsed input and the topic's shared services.
// A widened descriptor whose callback accepts only never cannot satisfy this contract.
type TopicCommand<C, U extends ServiceUses> =
  C extends CommandDescriptor<infer I, unknown, unknown, unknown, never>
    ? CommandDescriptor<I, unknown, unknown, unknown, CommandExecutionContext<I, U>>
    : never;

export type CliTopicPluginInput<
  K extends string = string,
  U extends ServiceUses = ServiceUses,
  T extends readonly AnyCommand[] = readonly AnyCommand[],
  Q extends readonly ResourceRequirement[] = readonly [],
  Name extends string = string,
> = LanePluginInput<K, U, Q, Name> & {
  readonly commands: T & { readonly [P in keyof T]: TopicCommand<T[P], NoInfer<U>> };
} & ([] extends Q ? unknown : { readonly resourceRequirements: NoInfer<Q> });

export interface CliTopicPluginDefinition<
  K extends string = string,
  U extends ServiceUses = ServiceUses,
  T extends readonly AnyCommand[] = readonly AnyCommand[],
  Q extends readonly ResourceRequirement[] = readonly ResourceRequirement[],
  Name extends string = string,
> extends PluginDefinition<"cli", "cli/commands", K, Readonly<U>, Name> {
  readonly id: `cli.topic.${K}`;
  readonly commands: readonly [...T];
  readonly resourceRequirements: Readonly<Q>;
}

/** Snapshot membership now. Parsing, acquisition and execution belong to the selected host. */
export function defineCliTopicPlugin<
  const K extends string,
  const U extends ServiceUses,
  const T extends readonly AnyCommand[],
  const Q extends readonly ResourceRequirement[] = readonly [],
  const Name extends string = string,
>(input: CliTopicPluginInput<K, U, T, Q, Name>): CliTopicPluginDefinition<K, U, T, Q, Name> {
  assertNoPluginClassificationFields(input);
  const { capability, instance, services } = input;
  const id = `cli.topic.${capability}` as const;
  const members: T = input.commands;
  const commands = Object.freeze([...members] as const);
  const base = definePlugin({
    id,
    role: "cli",
    surface: "cli/commands",
    capability,
    ...(instance === undefined ? {} : { instance }),
    services,
    resourceRequirements: input.resourceRequirements ?? [],
    project: ({ pluginId }) =>
      frozenProjection({
        pluginId,
        lane: "cli/commands",
        definitions: Object.freeze(commands.map((command) => command.id)),
      }),
  });
  return Object.freeze({
    ...base,
    id,
    commands,
    resourceRequirements: base.resourceRequirements as Readonly<Q>,
  });
}
