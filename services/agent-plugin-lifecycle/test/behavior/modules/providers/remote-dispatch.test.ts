import { describe, expect, it } from "vitest";
import type {
  ProviderSyncPreviewTarget,
  ProviderTarget,
} from "../../../../src/service/modules/providers/model/dto/provider-lifecycle";
import { SSH_SYNC_STDIN_FLAG } from "../../../../src/service/modules/providers/model/dto/provider-lifecycle";
import {
  appendRemoteOutput,
  type RemoteProcessFacts,
  type RemoteSshTargetGroup,
  remoteApplyRequest,
  remoteApplyTargets,
  remoteOutputCapture,
  remotePreviewRequest,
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
    codexDisabledPreservation: `sha256_${"0".repeat(64)}`,
    facts: [],
    issues: [],
  } as ProviderSyncPreviewTarget;
}

function startedFacts(overrides: Partial<RemoteProcessFacts>): RemoteProcessFacts {
  return {
    capability: true,
    started: true,
    failure: undefined,
    exitCode: undefined,
    stdout: remoteOutputCapture(1_024),
    stderr: remoteOutputCapture(1_024),
    ...overrides,
  };
}

describe("remote SSH dispatch bounds and outcomes (HAB-12)", () => {
  it("bounds SSH connection setup and liveness without a deadline for the remote operation", () => {
    const selection = selectedContentObservation(selectedContent());
    const pin = selection.selectionPin!;
    const preview = plannedPreview(remoteTarget, [
      { kind: "command", condition: "IfMissing", action: "marketplace-add", identity: "rawr" },
    ] as ProviderSyncPreviewTarget["plannedSteps"]);
    for (const request of [
      remoteStatusRequest(group, selection, pin),
      remotePreviewRequest(group, selection, pin, true),
      remoteApplyRequest(group, [preview], selection, pin)!,
    ]) {
      expect(request.args).toEqual(
        expect.arrayContaining([
          "BatchMode=yes",
          "ConnectTimeout=15",
          "ServerAliveInterval=15",
          "ServerAliveCountMax=3",
        ])
      );
      expect(request.args.some((arg) => arg.startsWith("StrictHostKeyChecking="))).toBe(false);
      expect(request).not.toHaveProperty("timeoutMs");
    }
  });

  it("requires the stdin protocol for every remote sync phase while leaving status unchanged", () => {
    const selection = selectedContentObservation(selectedContent());
    const pin = selection.selectionPin!;
    const marker = `--${SSH_SYNC_STDIN_FLAG}`;
    const preview = plannedPreview(remoteTarget, [
      { kind: "command", condition: "Always", action: "plugin-install", selector: "a@rawr" },
    ] as ProviderSyncPreviewTarget["plannedSteps"]);

    expect(remoteStatusRequest(group, selection, pin).args.at(-1)).not.toContain(marker);
    for (const request of [
      remotePreviewRequest(group, selection, pin, true),
      remotePreviewRequest(group, selection, pin, false),
      remoteApplyRequest(group, [preview], selection, pin)!,
    ]) {
      expect(request.args.at(-1)).toContain(`--json ${marker} `);
    }
  });

  it.each([
    ["[2001:db8::8]", "2001:db8::8"],
    ["operator@[2001:db8::8]", "operator@2001:db8::8"],
  ])("passes the IPv6 endpoint %s to OpenSSH as %s and keeps the binding", (endpoint, host) => {
    const selection = selectedContentObservation(selectedContent());
    const location = { ...group.location, destination: endpoint, port: 2222 };
    const ipv6Group = { location, targets: [{ ...remoteTarget, location }] };
    const request = remotePreviewRequest(ipv6Group, selection, selection.selectionPin!, true);
    expect(request.location).toEqual(location);
    expect(request.args.slice(-5, -1)).toEqual(["-p", "2222", "--", host]);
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
      startedFacts({}),
      startedFacts({ failure: "stream closed" }),
      startedFacts({ exitCode: 255 }),
    ]) {
      const result = project(facts);
      expect(result.classification).toBe("Uncertain");
      expect(result.issues.map((issue) => issue.detail).join(" ")).toContain(
        "may still be running and was not confirmed stopped"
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
      remotePreviewRequest(prefixedGroup, selection, pin, true),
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
