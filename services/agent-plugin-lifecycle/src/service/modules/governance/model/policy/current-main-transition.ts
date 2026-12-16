import {
  type CanonicalChannelSelection,
  CanonicalChannelSelectionSchema,
} from "../../../../model/dto/current-main-selection";
import type {
  CurrentMainTransitionDifference,
  CurrentMainTransitionRefusal,
} from "../dto/current-main-transition";

const selectorFields = Object.keys(
  CanonicalChannelSelectionSchema.properties
) as (keyof CanonicalChannelSelection)[];

export function transitionRefusal(
  code: CurrentMainTransitionRefusal["code"],
  reason: string,
  differences: CurrentMainTransitionDifference[] = []
): CurrentMainTransitionRefusal {
  return { kind: "TRANSITION_REFUSED", code, reason, differences };
}

/** Compares every field in the canonical selector, including the release-input digest. */
export function selectorDifferences(
  expected: CanonicalChannelSelection,
  observed: CanonicalChannelSelection
): CurrentMainTransitionDifference[] {
  return selectorFields.flatMap((field) =>
    expected[field] === observed[field]
      ? []
      : [{ field, expected: String(expected[field]), observed: String(observed[field]) }]
  );
}

/** Requires a fresh tagged content commit and the same canonical authority. */
export function validateForwardSelector(
  base: CanonicalChannelSelection,
  candidate: CanonicalChannelSelection
): CurrentMainTransitionRefusal | undefined {
  const differences: CurrentMainTransitionDifference[] = [];
  if (candidate.contentAuthority !== base.contentAuthority) {
    differences.push({
      field: "contentAuthority",
      expected: base.contentAuthority,
      observed: candidate.contentAuthority,
    });
  }
  for (const field of ["sourceRef", "contentCommit"] as const) {
    if (candidate[field] === base[field]) {
      differences.push({
        field,
        expected: `different from ${base[field]}`,
        observed: candidate[field],
      });
    }
  }
  return differences.length === 0
    ? undefined
    : transitionRefusal(
        "INVALID_FORWARD_SELECTION",
        "A forward selection must keep the content authority and use a new tag and commit",
        differences
      );
}
