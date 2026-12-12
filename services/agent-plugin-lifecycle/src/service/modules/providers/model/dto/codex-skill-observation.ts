import { ReadonlyObject, type Static, Type } from "typebox";
import { BoundedReadonlyArray } from "../../../../model/dto/structural";

/** Byte limit for the CLI's invocation-local stdin carrier. */
export const MAX_CODEX_SKILL_OBSERVATION_BYTES = 1_048_576;
const MAX_DISCOVERED_SKILLS = 4_096;

const nativeText = (maxLength: number) =>
  Type.String({ minLength: 1, maxLength, pattern: "^[^\\u0000-\\u001f\\u007f]+$" });

const nativeSkillProperties = {
  name: nativeText(512),
  path: nativeText(16_384),
  scope: Type.Union([
    Type.Literal("user"),
    Type.Literal("repo"),
    Type.Literal("system"),
    Type.Literal("admin"),
  ]),
  pluginId: Type.Optional(Type.Union([nativeText(512), Type.Null()])),
  enabled: Type.Boolean(),
};

const evidenceProperties = {
  source: Type.Literal("codex.skills/list"),
  forceReload: Type.Literal(true),
  host: nativeText(512),
  userHome: nativeText(16_384),
  codexHome: nativeText(16_384),
  cwd: nativeText(16_384),
  codexVersion: nativeText(128),
  observedAtMs: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
};

const evidenceSchema = ReadonlyObject(Type.Object(evidenceProperties), {
  additionalProperties: false,
});

/** Caller attribution plus the native result of one forced reload for one cwd. */
export const CodexSkillObservationSchema = ReadonlyObject(
  Type.Object({
    ...evidenceProperties,
    result: ReadonlyObject(
      Type.Object({
        data: BoundedReadonlyArray(
          ReadonlyObject(
            Type.Object({
              cwd: evidenceProperties.cwd,
              skills: BoundedReadonlyArray(ReadonlyObject(Type.Object(nativeSkillProperties)), {
                maxItems: MAX_DISCOVERED_SKILLS,
              }),
              errors: BoundedReadonlyArray(Type.Unknown(), { maxItems: MAX_DISCOVERED_SKILLS }),
            })
          ),
          { maxItems: 1 }
        ),
      })
    ),
  }),
  { additionalProperties: false }
);

const outputSkill = ReadonlyObject(Type.Object(nativeSkillProperties), {
  additionalProperties: false,
});
const overlapSchema = ReadonlyObject(
  Type.Object({
    qualifiedName: nativeSkillProperties.name,
    managed: BoundedReadonlyArray(outputSkill, { maxItems: MAX_DISCOVERED_SKILLS }),
    loose: BoundedReadonlyArray(outputSkill, { maxItems: MAX_DISCOVERED_SKILLS }),
    looseProvenance: Type.Literal("Unverified"),
  }),
  { additionalProperties: false }
);

/** Skill discovery is scoped separately from the managed mutation plan. */
export const CodexSkillDiscoverySchema = ReadonlyObject(
  Type.Object({
    status: Type.Union([
      Type.Literal("Unavailable"),
      Type.Literal("Insufficient"),
      Type.Literal("NoOverlap"),
      Type.Literal("Overlap"),
    ]),
    reason: Type.Optional(
      Type.Union([
        Type.Literal("ObservationMissing"),
        Type.Literal("HostScopeUnavailable"),
        Type.Literal("RemoteTarget"),
        Type.Literal("HomeOrHostMismatch"),
        Type.Literal("ObservationExpired"),
        Type.Literal("NativeDiscoveryIncomplete"),
        Type.Literal("ManagedInstallationUnverified"),
        Type.Literal("EntryIdentityUnobserved"),
      ])
    ),
    evidence: Type.Optional(evidenceSchema),
    overlaps: BoundedReadonlyArray(overlapSchema, { maxItems: MAX_DISCOVERED_SKILLS }),
    pluginEntries: Type.Optional(
      BoundedReadonlyArray(outputSkill, { maxItems: MAX_DISCOVERED_SKILLS })
    ),
    contradictoryPaths: Type.Optional(
      BoundedReadonlyArray(nativeSkillProperties.path, { maxItems: MAX_DISCOVERED_SKILLS })
    ),
    errorPaths: Type.Optional(
      BoundedReadonlyArray(nativeSkillProperties.path, { maxItems: MAX_DISCOVERED_SKILLS })
    ),
    unattributedEntries: Type.Optional(
      BoundedReadonlyArray(outputSkill, { maxItems: MAX_DISCOVERED_SKILLS })
    ),
    unobservedInstallations: Type.Optional(
      BoundedReadonlyArray(nativeText(512), { maxItems: MAX_DISCOVERED_SKILLS })
    ),
  }),
  { additionalProperties: false }
);

export type CodexSkillObservation = Static<typeof CodexSkillObservationSchema>;
export type CodexSkillDiscovery = Static<typeof CodexSkillDiscoverySchema>;
