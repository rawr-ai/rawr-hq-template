import { describe, expect, it } from "vitest";
import { MAX_PROVIDER_ISSUES } from "../../../../src/service/modules/providers/model/dto/provider-lifecycle";
import {
  boundProviderIssues,
  syncPreviewResult,
} from "../../../../src/service/modules/providers/model/policy/operation-result";
import {
  providerIssue,
  selectedContentObservation,
} from "../../../../src/service/modules/providers/model/policy/selected-content";
import { selectedContent } from "../../../support/modules/providers/fixture";

describe("provider result issue limits", () => {
  it("keeps a preview's later target blockers and counts omissions across both boundaries", () => {
    const shadows = Array.from({ length: 300 }, (_, index) =>
      providerIssue("RuntimeCapabilityShadowed", `Shadow ${index}`)
    );
    const conflicts = Array.from({ length: 270 }, (_, index) =>
      providerIssue("RuntimeCapabilityConflict", `Conflict ${index}`)
    );
    const result = syncPreviewResult(selectedContentObservation(selectedContent()), [
      {
        target: { provider: "claude", home: "/tmp/claude" },
        classification: "Planned",
        facts: [],
        operations: [],
        plannedSteps: [],
        issues: boundProviderIssues(shadows),
      },
      {
        target: { provider: "codex", home: "/tmp/codex" },
        classification: "Blocked",
        facts: [],
        operations: [],
        plannedSteps: [],
        issues: boundProviderIssues(conflicts),
      },
    ]);

    expect(result.classification).toBe("Blocked");
    expect(result.issues).toEqual([
      ...conflicts.slice(0, MAX_PROVIDER_ISSUES - 1),
      {
        code: "ProviderObservationsOmitted",
        detail: "315 further provider issues omitted.",
        omittedCount: 315,
      },
    ]);
  });

  it("preserves a target's hard failure when runtime conflicts fill the issue limit", () => {
    const conflicts = Array.from({ length: MAX_PROVIDER_ISSUES }, (_, index) =>
      providerIssue("RuntimeCapabilityConflict", `Conflict ${index}`)
    );
    const failure = providerIssue("DesiredContentInvalid", "The selected manifest is invalid.");
    const issues = boundProviderIssues([...conflicts, failure]);

    expect(issues).toHaveLength(MAX_PROVIDER_ISSUES);
    expect(issues[0]).toEqual(failure);
    expect(issues.at(-1)).toEqual({
      code: "ProviderObservationsOmitted",
      detail: "2 further provider issues omitted.",
      omittedCount: 2,
    });
  });
});
