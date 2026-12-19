import { describe, expect, it } from "vitest";
import {
  MAX_PROVIDER_ISSUES,
  type ProviderSyncPreviewTarget,
} from "../../../../src/service/modules/providers/model/dto/provider-lifecycle";
import { withClaudeRegistrationObservations } from "../../../../src/service/modules/providers/model/policy/claude-registration-observation";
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
  it("reports omitted Claude registrations as observations", () => {
    const inventory = {
      provider: "claude" as const,
      marketplaces: [],
      mcpServers: [],
      managedMcpServers: [],
      plugins: Array.from({ length: 33 }, (_, index) => {
        const name = `plugin-${String(index).padStart(2, "0")}`;
        return {
          selector: `${name}@fixture`,
          marketplaceIdentity: "fixture",
          name,
          installed: true,
          enabled: null,
          version: null,
          root: null,
        };
      }),
    };
    const observation: Pick<ProviderSyncPreviewTarget, "facts" | "issues"> = {
      facts: [
        {
          kind: "plugin-installed",
          subject: "plugin-00@fixture",
          detail: "Plugin is installed from the selected marketplace.",
        },
      ],
      issues: [],
    };
    const withinLimit = withClaudeRegistrationObservations(observation, {
      ...inventory,
      plugins: inventory.plugins.slice(0, 32),
    });
    expect(withinLimit.facts).toHaveLength(32);
    expect(withinLimit.facts[0]).toMatchObject({
      subject: "plugin-00@fixture",
      detail: expect.stringContaining("Observed marketplace source: unobserved."),
    });
    expect(withinLimit.facts[0]?.detail).not.toContain("from the selected marketplace");
    expect(withinLimit.issues).toEqual([]);

    const overLimit = withClaudeRegistrationObservations(observation, inventory);
    expect(overLimit.facts).toEqual(withinLimit.facts);
    expect(overLimit.issues).toEqual([
      {
        code: "ProviderObservationsOmitted",
        detail: "1 further provider observation omitted.",
        omittedCount: 1,
      },
    ]);
  });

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
        detail: "315 further provider observations omitted.",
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
      detail: "2 further provider observations omitted.",
      omittedCount: 2,
    });
  });
});
