import { ReadonlyObject, type Static, type TSchema, Type } from "typebox";
import { RuntimeSchema } from "../../schema/src/runtime-schema";
import type { PluginDefinition } from "./plugin";
import type { RuntimeProfile } from "./profile";
import type { ResourceRequirement } from "./resource";

export const AppRoleSchema = Type.Union([
  Type.Literal("server"),
  Type.Literal("async"),
  Type.Literal("cli"),
  Type.Literal("web"),
  Type.Literal("agent"),
  Type.Literal("desktop"),
]);
export type AppRole = Static<typeof AppRoleSchema>;

export interface AppDefinition<
  TId extends string = string,
  TPlugins extends readonly PluginDefinition[] = readonly PluginDefinition[],
> {
  readonly kind: "app.definition";
  readonly id: TId;
  readonly plugins: TPlugins;
}

export function defineApp<
  const TId extends string,
  const TPlugins extends readonly PluginDefinition[],
>(input: { readonly id: TId; readonly plugins: TPlugins }): AppDefinition<TId, TPlugins> {
  return Object.freeze({
    kind: "app.definition",
    id: input.id,
    plugins: Object.freeze([...input.plugins]) as unknown as TPlugins,
  });
}

export const ProcessPluginIdentitySchema = ReadonlyObject(
  Type.Object({
    pluginId: Type.String(),
    instance: Type.Optional(Type.String()),
  }),
  { additionalProperties: false }
);
export type ProcessPluginIdentity = Static<typeof ProcessPluginIdentitySchema>;

export interface ProcessDefinition<
  TId extends string = string,
  TRoles extends readonly AppRole[] = readonly AppRole[],
> {
  readonly id: TId;
  readonly roles: TRoles;
  readonly pluginIdentities?: readonly ProcessPluginIdentity[];
  readonly harness?: string;
  readonly resourceRequirements?: readonly ResourceRequirement[];
}

export type ProcessCatalog<
  TProcesses extends Readonly<Record<string, ProcessDefinition>> = Readonly<
    Record<string, ProcessDefinition>
  >,
> = Readonly<TProcesses>;

// Check the process record, leaving operational resource references to their owner.
const processSchema = RuntimeSchema.fromTypeBox(
  Type.Object(
    {
      id: Type.String(),
      roles: Type.Array(AppRoleSchema),
      pluginIdentities: Type.Optional(Type.Array(ProcessPluginIdentitySchema)),
      harness: Type.Optional(Type.String()),
      resourceRequirements: Type.Optional(Type.Array(Type.Unknown())),
    } satisfies Record<keyof ProcessDefinition, TSchema>,
    { additionalProperties: false }
  )
);

type DefinedProcessCatalog<TInput extends ProcessCatalog> = Readonly<{
  [TKey in keyof TInput]: ProcessDefinition<TInput[TKey]["id"], TInput[TKey]["roles"]> & {
    readonly resourceRequirements: readonly ResourceRequirement[];
  };
}>;

export function readProcessPluginSelection(
  process: ProcessDefinition
): readonly ProcessPluginIdentity[] | undefined {
  const result = processSchema.validate(process);
  if (!result.success) {
    throw new TypeError(
      `Invalid process definition. ${result.issues.map((issue) => issue.message).join(". ")}`
    );
  }
  if (!("pluginIdentities" in process)) return undefined;
  // JSON has neither explicit undefined nor array holes. Neither means omission here.
  if (process.pluginIdentities === undefined) {
    throw new TypeError("A supplied pluginIdentities must be an array.");
  }
  return Object.freeze(
    Array.from(process.pluginIdentities, (identity) => {
      if (identity === undefined || ("instance" in identity && identity.instance === undefined)) {
        throw new TypeError("A process plugin identity and its instance cannot be undefined.");
      }
      const { pluginId, instance } = identity;
      return Object.freeze(instance === undefined ? { pluginId } : { pluginId, instance });
    })
  );
}

export function defineProcessCatalog<const TInput extends ProcessCatalog>(
  input: TInput & ProcessCatalog
): DefinedProcessCatalog<TInput> {
  return Object.freeze(
    Object.fromEntries(
      Object.entries(input).map(([name, process]) => {
        const pluginIdentities = readProcessPluginSelection(process);
        return [
          name,
          Object.freeze({
            id: process.id,
            roles: Object.freeze([...process.roles]),
            resourceRequirements: Object.freeze([...(process.resourceRequirements ?? [])]),
            ...(pluginIdentities === undefined ? {} : { pluginIdentities }),
            ...(process.harness === undefined ? {} : { harness: process.harness }),
          }),
        ];
      })
    )
  ) as DefinedProcessCatalog<TInput>;
}

export interface RuntimeLaunchIdentity {
  readonly app: string;
  readonly process: string;
  readonly entrypoint: string;
  readonly deployment: string;
  readonly source: string;
}

export function runtimeLaunchIdentity(input: RuntimeLaunchIdentity): RuntimeLaunchIdentity {
  return Object.freeze({
    app: input.app,
    process: input.process,
    entrypoint: input.entrypoint,
    deployment: input.deployment,
    source: input.source,
  });
}

export interface Entrypoint<
  TApp extends AppDefinition = AppDefinition,
  TProfile extends RuntimeProfile = RuntimeProfile,
  TProcess extends ProcessDefinition = ProcessDefinition,
> {
  readonly kind: "app.entrypoint";
  readonly id: string;
  readonly app: TApp;
  readonly profile: TProfile;
  readonly process: TProcess;
  readonly identity: RuntimeLaunchIdentity;
}

export function defineEntrypoint<
  const TApp extends AppDefinition,
  const TProfile extends RuntimeProfile,
  const TProcess extends ProcessDefinition,
>(
  input: Omit<Entrypoint<TApp, TProfile, TProcess>, "kind" | "identity"> & {
    readonly identity: RuntimeLaunchIdentity;
  }
): Entrypoint<TApp, TProfile, TProcess> {
  if (
    input.identity.app !== input.app.id ||
    input.identity.process !== input.process.id ||
    input.identity.entrypoint !== input.id
  ) {
    throw new TypeError("Entrypoint selection does not agree with launch identity.");
  }

  return Object.freeze({
    kind: "app.entrypoint",
    ...input,
    identity: runtimeLaunchIdentity(input.identity),
  });
}
