import { ReadonlyObject, type Static, Type } from "typebox";

import {
  CanonicalChannelSelectionSchema,
  CurrentMainSelectionLocatorSchema,
  MAX_CURRENT_MAIN_SELECTION_REASON_LENGTH,
} from "../../../../model/dto/current-main-selection";
import { GitCommitIdSchema } from "../../../../model/dto/release-identity";

const eventCommits = {
  eventBaseCommit: GitCommitIdSchema,
  testedCommit: GitCommitIdSchema,
  currentMainCommit: GitCommitIdSchema,
};

/** Trusted CI event evidence. The current main SHA comes from an independent observation. */
export const CurrentMainTransitionInputSchema = ReadonlyObject(
  Type.Object({
    locator: CurrentMainSelectionLocatorSchema,
    event: Type.Union([
      ReadonlyObject(
        Type.Object({
          kind: Type.Literal("pull_request"),
          ...eventCommits,
          prHeadCommit: GitCommitIdSchema,
        }),
        { additionalProperties: false }
      ),
      ReadonlyObject(Type.Object({ kind: Type.Literal("merge_group"), ...eventCommits }), {
        additionalProperties: false,
      }),
    ]),
  }),
  { additionalProperties: false }
);

const TransitionDifferenceSchema = ReadonlyObject(
  Type.Object({
    field: Type.String({ minLength: 1, maxLength: 128 }),
    expected: Type.String({ maxLength: MAX_CURRENT_MAIN_SELECTION_REASON_LENGTH }),
    observed: Type.String({ maxLength: MAX_CURRENT_MAIN_SELECTION_REASON_LENGTH }),
  }),
  { additionalProperties: false }
);

const TransitionRefusalSchema = ReadonlyObject(
  Type.Object({
    kind: Type.Literal("TRANSITION_REFUSED"),
    code: Type.Union([
      Type.Literal("STALE_BASE"),
      Type.Literal("INVALID_PARENTAGE"),
      Type.Literal("WRONG_REPOSITORY"),
      Type.Literal("UNAVAILABLE_GIT_EVIDENCE"),
      Type.Literal("INVALID_SELECTOR"),
      Type.Literal("INVALID_TAG_BINDING"),
      Type.Literal("INVALID_RELEASE_INPUT"),
      Type.Literal("INVALID_FORWARD_SELECTION"),
      Type.Literal("PREDECESSOR_MISMATCH"),
    ]),
    reason: Type.String({ minLength: 1, maxLength: MAX_CURRENT_MAIN_SELECTION_REASON_LENGTH }),
    differences: Type.Array(TransitionDifferenceSchema, { maxItems: 16 }),
  }),
  { additionalProperties: false }
);

/** Reports the verified selector or the reason the exact Git transition was refused. */
export const CurrentMainTransitionResultSchema = Type.Union([
  ReadonlyObject(
    Type.Object({
      kind: Type.Union([Type.Literal("TRANSITION_UNCHANGED"), Type.Literal("TRANSITION_FORWARD")]),
      eventBaseCommit: GitCommitIdSchema,
      testedCommit: GitCommitIdSchema,
      selection: CanonicalChannelSelectionSchema,
    }),
    { additionalProperties: false }
  ),
  TransitionRefusalSchema,
]);

export type CurrentMainTransitionInput = Static<typeof CurrentMainTransitionInputSchema>;
export type CurrentMainTransitionRefusal = Static<typeof TransitionRefusalSchema>;
export type CurrentMainTransitionDifference = Static<typeof TransitionDifferenceSchema>;
