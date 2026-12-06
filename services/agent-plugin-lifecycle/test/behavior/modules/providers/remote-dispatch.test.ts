import { describe, expect, it } from "vitest";
import type {
  ProviderSyncPreviewTarget,
  ProviderTarget,
} from "../../../../src/service/modules/providers/model/dto/provider-lifecycle";
import {
  appendRemoteOutput,
  type RemoteProcessFacts,
  type RemoteSshTargetGroup,
  remoteApplyRequest,
  remoteApplyTargets,
  remoteApplyTimeoutMs,
  remoteOutputCapture,
  remotePreviewRequest,
  remoteReadTimeoutMs,
  remoteStatusRequest,
} from "../../../../src/service/modules/providers/model/policy/remote-ssh";
import { selectedContentObservation } from "../../../../src/service/modules/providers/model/policy/selected-content";
import {
  channelRequest,
  createProviderLifecycleClient,
  FakeNativeProviders,
  fakeNativeSession,
  selectedContent,
} from "../../../support/modules/providers/fixture";
import { testInvocation } from "../../../support/service/client";

const home = "/Users/dev/.codex";
const remoteTarget: ProviderTarget = {
  provider: "codex",
  home,
  location: { kind: "ssh", destination: "host-a", contentWorkspace: "/srv/a/rawr-hq" },
};
const group: RemoteSshTargetGroup = { location: remoteTarget.location!, targets: [remoteTarget] };

function plannedPreview(
  target: ProviderTarget,
  plannedSteps: ProviderSyncPreviewTarget["plannedSteps"]
): ProviderSyncPreviewTarget {
  return {
    target,
    classification: "Planned",
    operations: [],
    plannedSteps,
    facts: [],
    issues: [],
  } as ProviderSyncPreviewTarget;
}

function startedFacts(overrides: Partial<RemoteProcessFacts>): RemoteProcessFacts {
  return {
    capability: true,
    started: true,
    timedOut: false,
    failure: undefined,
    exitCode: undefined,
    stdout: remoteOutputCapture(1_024),
    stderr: remoteOutputCapture(1_024),
    ...overrides,
  };
}

describe("remote SSH dispatch bounds and outcomes (HAB-12)", () => {
  it("bounds an apply by its reads plus every planned native command", () => {
    const preview = plannedPreview(remoteTarget, [
      { kind: "command", condition: "IfMissing", action: "marketplace-add", identity: "rawr" },
      { kind: "command", condition: "Always", action: "plugin-install", selector: "a@rawr" },
      { kind: "command", condition: "Always", action: "plugin-install", selector: "b@rawr" },
      {
        kind: "retire-omitted",
        identity: "rawr",
        observedPluginSelectors: ["old@rawr", "older@rawr"],
        observedMcpNames: ["stale"],
      },
      { kind: "verify-member", selector: "a@rawr" },
    ] as ProviderSyncPreviewTarget["plannedSteps"]);
    const commandOnly = plannedPreview(remoteTarget, [
      { kind: "command", condition: "Always", action: "plugin-install", selector: "a@rawr" },
    ] as ProviderSyncPreviewTarget["plannedSteps"]);

    // Six native commands each keep the remote provider's full start and run bound.
    expect(remoteApplyTimeoutMs([preview]) - remoteApplyTimeoutMs([commandOnly])).toBe(5 * 130_000);
    expect(remoteApplyTimeoutMs([preview])).toBeGreaterThan(6 * 130_000);
    expect(remoteReadTimeoutMs(2)).toBeGreaterThan(remoteReadTimeoutMs(1));

    const selection = selectedContentObservation(selectedContent());
    const request = remoteApplyRequest(group, [preview], selection, selection.selectionPin!);
    expect(request?.timeoutMs).toBe(remoteApplyTimeoutMs([preview]));
    expect(request?.args).toContain("ConnectTimeout=15");
  });

  it("marks a started apply whose exit was not observed as possibly still running", () => {
    const selection = selectedContentObservation(selectedContent());
    const pin = selection.selectionPin!;
    const preview = plannedPreview(remoteTarget, [
      { kind: "command", condition: "Always", action: "plugin-install", selector: "a@rawr" },
    ] as ProviderSyncPreviewTarget["plannedSteps"]);
    const request = remoteApplyRequest(group, [preview], selection, pin)!;
    const project = (facts: RemoteProcessFacts) =>
      remoteApplyTargets(facts, request, group, [preview], selection, pin)[0]!;

    for (const facts of [
      startedFacts({ timedOut: true }),
      startedFacts({ failure: "stream closed" }),
      startedFacts({ exitCode: 255 }),
    ]) {
      const result = project(facts);
      expect(result.classification).toBe("Uncertain");
      expect(result.issues.map((issue) => issue.detail).join(" ")).toContain(
        "may still be running and was not stopped"
      );
    }

    const exitedWithoutJson = project(startedFacts({ exitCode: 1 }));
    expect(exitedWithoutJson.classification).toBe("Uncertain");
    expect(exitedWithoutJson.issues.map((issue) => issue.detail).join(" ")).not.toContain(
      "may still be running"
    );

    const neverStarted = project(startedFacts({ started: false, failure: "ssh: not found" }));
    expect(neverStarted.classification).toBe("Failed");
  });

  it("keeps captured output within its byte bound", () => {
    const capture = remoteOutputCapture(4);
    expect(appendRemoteOutput(capture, new Uint8Array([1, 2, 3]))).toBe(true);
    expect(appendRemoteOutput(capture, new Uint8Array([4, 5]))).toBe(false);
    expect(capture.exceeded).toBe(true);
    expect(capture.chunks.reduce((total, chunk) => total + chunk.byteLength, 0)).toBe(4);
  });

  it("serves local targets and refuses SSH targets when the client has no child-process resource", async () => {
    const content = selectedContent();
    const local = { provider: "codex" as const, home };
    const localSession = fakeNativeSession({ target: local, content, marketplace: "absent" });
    const { client } = createProviderLifecycleClient(
      content,
      new FakeNativeProviders([localSession])
    );

    const status = await client.providers.status(
      { ...channelRequest, targets: [local, remoteTarget] },
      testInvocation
    );
    expect(status.targets[0]!.classification).toBe("Drifted");
    expect(status.targets[1]!.classification).toBe("Failed");
    expect(status.targets[1]!.issues[0]!.detail).toContain("capability is unavailable");

    const sync = await client.providers.sync(
      { ...channelRequest, targets: [local, remoteTarget] },
      testInvocation
    );
    expect(sync.targets.every((target) => target.operations.length === 0)).toBe(true);
    expect(localSession.mutationCalls()).toEqual([]);
  });

  it("prepends location executableSearchPath to status, preview, and apply SSH commands only when set", () => {
    const selection = selectedContentObservation(selectedContent());
    const pin = selection.selectionPin!;
    const defaultStatus = remoteStatusRequest(group, selection, pin);
    expect(defaultStatus.args.at(-1)?.startsWith("habitat ")).toBe(true);

    const prefixedTarget: ProviderTarget = {
      provider: "codex",
      home,
      location: {
        kind: "ssh",
        destination: "host-a",
        contentWorkspace: "/srv/a/rawr-hq",
        executableSearchPath: ["/abs/released/bin", "/abs/runtime/bin"],
      },
    };
    const prefixedGroup: RemoteSshTargetGroup = {
      location: prefixedTarget.location!,
      targets: [prefixedTarget],
    };
    const preview = plannedPreview(prefixedTarget, [
      { kind: "command", condition: "Always", action: "plugin-install", selector: "a@rawr" },
    ] as ProviderSyncPreviewTarget["plannedSteps"]);

    for (const request of [
      remoteStatusRequest(prefixedGroup, selection, pin),
      remotePreviewRequest(prefixedGroup, selection, pin),
      remoteApplyRequest(prefixedGroup, [preview], selection, pin)!,
    ]) {
      const remoteCommand = request.args.at(-1) ?? "";
      expect(
        remoteCommand.startsWith(
          '(PATH=/abs/released/bin:/abs/runtime/bin"${PATH:+:$PATH}"; export PATH; exec habitat '
        )
      ).toBe(true);
    }
  });
});
