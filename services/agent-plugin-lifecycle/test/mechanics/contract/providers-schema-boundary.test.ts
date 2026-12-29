import { MAX_CODEX_MISSING_LOCAL_CATALOG_SOURCES } from "@habitat-ai/resource-native-agent-provider";
import { getProcedureMetadata } from "@habitat-ai/sdk/service";
import { standard } from "@habitat-ai/sdk/service/schema";
import type { InferRouterContractInputs, InferRouterContractOutputs } from "@orpc/contract";
import type { Static, TSchema } from "typebox";
import { Value } from "typebox/value";
import { describe, expect, expectTypeOf, it } from "vitest";
import { contract as serviceContract } from "../../../src/service/contract";
import { contract } from "../../../src/service/modules/providers/contract";
import {
  ProviderListLocalRequestSchema,
  ProviderListLocalResultSchema,
  type ProviderMutationTargetResult,
  ProviderMutationTargetResultSchema,
  ProviderStatusRequestSchema,
  ProviderStatusResultSchema,
  ProviderSyncRequestSchema,
  ProviderSyncResultSchema,
  ProviderTargetsSchema,
  ProviderTestRequestSchema,
  ProviderTestResultSchema,
  SelectedContentObservationSchema,
  VerificationFactSchema,
} from "../../../src/service/modules/providers/model/dto/provider-lifecycle";
import {
  collectTargetIssues,
  mutationClassification,
} from "../../../src/service/modules/providers/model/policy/operation-result";
import {
  channelRequest,
  createProviderLifecycleClient,
  FakeNativeProviders,
  fakeNativeSession,
  selectedContent,
  testRequest,
} from "../../support/modules/providers/fixture";
import { testInvocation } from "../../support/service/client";

describe("provider public schema boundary", () => {
  it("preserves decisive aggregate issues and counts prior target omissions", () => {
    const advisory = {
      code: "RuntimeCapabilityShadowed",
      detail: "A runtime name is shadowed.",
    } as const;
    const failure = {
      code: "TargetUnavailable",
      detail: "Could not inspect the native target.",
    } as const;
    const result = collectTargetIssues([
      {
        target: { provider: "claude", home: "/tmp/runtime-observed" },
        classification: "Blocked",
        operations: [],
        facts: [],
        issues: [
          ...Array.from({ length: 255 }, () => advisory),
          {
            code: "ProviderObservationsOmitted",
            detail: "Seven further observations omitted.",
            omittedCount: 7,
          },
        ],
      },
      {
        target: { provider: "codex", home: "/tmp/runtime-unavailable" },
        classification: "Failed",
        operations: [],
        facts: [],
        issues: [failure],
      },
    ]);

    expect(result).toHaveLength(256);
    expect(result[0]).toEqual(failure);
    expect(result.at(-1)).toMatchObject({ code: "ProviderObservationsOmitted", omittedCount: 8 });
  });

  it("derives every public provider contract type from its TypeBox schema", () => {
    type ContractInputs = InferRouterContractInputs<typeof contract>;
    type ContractOutputs = InferRouterContractOutputs<typeof contract>;

    expectTypeOf<ContractInputs["listLocal"]>().toEqualTypeOf<
      Static<typeof ProviderListLocalRequestSchema>
    >();
    expectTypeOf<ContractOutputs["listLocal"]>().toEqualTypeOf<
      Static<typeof ProviderListLocalResultSchema>
    >();
    expectTypeOf<ContractInputs["test"]>().toEqualTypeOf<
      Static<typeof ProviderTestRequestSchema>
    >();
    expectTypeOf<ContractOutputs["test"]>().toEqualTypeOf<
      Static<typeof ProviderTestResultSchema>
    >();
    expectTypeOf<ContractInputs["status"]>().toEqualTypeOf<
      Static<typeof ProviderStatusRequestSchema>
    >();
    expectTypeOf<ContractOutputs["status"]>().toEqualTypeOf<
      Static<typeof ProviderStatusResultSchema>
    >();
    expectTypeOf<ContractInputs["sync"]>().toEqualTypeOf<
      Static<typeof ProviderSyncRequestSchema>
    >();
    expectTypeOf<ContractOutputs["sync"]>().toEqualTypeOf<
      Static<typeof ProviderSyncResultSchema>
    >();
  });

  it("inherits service metadata and keeps provider overrides local", () => {
    const expectedMetadata = {
      listLocal: {
        idempotent: true,
        domain: "agent-plugin-lifecycle",
        audience: "internal",
        audit: "basic",
        entity: "providers",
      },
      test: {
        idempotent: true,
        domain: "agent-plugin-lifecycle",
        audience: "internal",
        audit: "full",
        entity: "providers",
      },
      status: {
        idempotent: true,
        domain: "agent-plugin-lifecycle",
        audience: "internal",
        audit: "basic",
        entity: "providers",
      },
      sync: {
        idempotent: true,
        domain: "agent-plugin-lifecycle",
        audience: "internal",
        audit: "full",
        entity: "providers",
      },
    } as const;
    const expectedOverrides = {
      listLocal: { idempotent: true, entity: "providers" },
      test: { idempotent: true, audit: "full", entity: "providers" },
      status: { idempotent: true, entity: "providers" },
      sync: { idempotent: true, audit: "full", entity: "providers" },
    } as const;

    for (const operation of ["listLocal", "test", "status", "sync"] as const) {
      expect(getProcedureMetadata(contract[operation])).toEqual(expectedOverrides[operation]);
      expect(getProcedureMetadata(serviceContract.providers[operation])).toEqual(
        expectedMetadata[operation]
      );
    }
  });

  it("admits one local list target without any release or remote authority", () => {
    const target = { provider: "codex", home: "/tmp/codex" };
    expect(Value.Check(ProviderListLocalRequestSchema, { target })).toBe(true);
    for (const request of [
      { targets: [target] },
      { target, channel: "current-main" },
      { target, disposableRoot: "/tmp" },
      { target: { ...target, location: { kind: "ssh", destination: "host" } } },
    ]) {
      expect(Value.Check(ProviderListLocalRequestSchema, request)).toBe(false);
    }
  });

  it("admits only closed requests with structurally distinct provider targets", () => {
    expect(Value.Check(ProviderStatusRequestSchema, channelRequest)).toBe(true);
    expect(Value.Check(ProviderSyncRequestSchema, channelRequest)).toBe(true);
    expect(Value.Check(ProviderTestRequestSchema, testRequest)).toBe(true);
    expect(
      Value.Check(ProviderTestRequestSchema, {
        ...testRequest,
        targets: [{ provider: "codex", home: testRequest.disposableRoot }],
      })
    ).toBe(true);
    expect(
      Value.Check(ProviderTestRequestSchema, {
        ...testRequest,
        targets: [{ provider: "codex", home: "/tmp/rawr-provider-test-sibling/codex-home" }],
      })
    ).toBe(true);
    expect(
      Value.Check(ProviderTestRequestSchema, {
        ...testRequest,
        targets: [
          {
            provider: "codex",
            home: `${testRequest.disposableRoot}/nested/../codex-home`,
          },
        ],
      })
    ).toBe(true);
    expect(
      Value.Check(ProviderTestRequestSchema, {
        ...testRequest,
        disposableRoot: "/",
      })
    ).toBe(false);
    expect(
      Value.Check(ProviderStatusRequestSchema, { ...channelRequest, artifact: "ar1_dead" })
    ).toBe(false);
    expect(
      Value.Check(ProviderTargetsSchema, [
        { provider: "codex", home: "/tmp/home" },
        { provider: "codex", home: "/tmp/home" },
      ])
    ).toBe(false);
    expect(Value.Check(ProviderTargetsSchema, [{ provider: "codex", home: "/" }])).toBe(false);
  });

  it("publishes provider-home structure without losing noncanonical-path rejection", () => {
    const request = {
      ...testRequest,
      targets: [
        {
          provider: "codex" as const,
          home: "relative/provider-home",
        },
      ],
    };
    const projected = standard(ProviderTestRequestSchema)["~standard"].jsonSchema.input({
      target: "draft-2020-12",
    });
    const published = JSON.parse(JSON.stringify(projected)) as TSchema;

    expect(Value.Check(ProviderTestRequestSchema, request)).toBe(false);
    expect(Value.Check(published, request)).toBe(false);
  });

  it("rejects semantic provider-home policy at every Provider procedure boundary", async () => {
    const content = selectedContent();
    const { client, resourceCalls } = createProviderLifecycleClient(
      content,
      new FakeNativeProviders([])
    );
    const noncanonicalHome = `${testRequest.disposableRoot}/nested/../codex-home`;

    for (const { home, message } of [
      {
        home: testRequest.disposableRoot,
        message: "Every provider test home must be a strict descendant of the disposable root",
      },
      {
        home: "/tmp/rawr-provider-test-sibling/codex-home",
        message: "Every provider test home must be a strict descendant of the disposable root",
      },
      {
        home: noncanonicalHome,
        message: "Expected a canonical non-root absolute path",
      },
    ]) {
      await expect(
        client.providers.test(
          { ...testRequest, targets: [{ provider: "codex", home }] },
          testInvocation
        )
      ).rejects.toMatchObject({ code: "BAD_REQUEST", message });
    }
    const channelWithNoncanonicalHome = {
      ...channelRequest,
      targets: [{ provider: "codex" as const, home: noncanonicalHome }],
    };
    await expect(
      client.providers.status(channelWithNoncanonicalHome, testInvocation)
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "Expected a canonical non-root absolute path",
    });
    await expect(
      client.providers.sync(channelWithNoncanonicalHome, testInvocation)
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "Expected a canonical non-root absolute path",
    });
    expect(resourceCalls).toEqual([]);
  });

  it("validates a complete finite public status result from the handler", async () => {
    const content = selectedContent();
    const session = fakeNativeSession({
      target: channelRequest.targets[0],
      content,
      installed: ["cognition"],
    });
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));
    const result = await client.providers.status(channelRequest, testInvocation);
    expect(Value.Check(ProviderStatusResultSchema, result)).toBe(true);
    expect(Value.Check(ProviderStatusResultSchema, { ...result, plan: [] })).toBe(false);
    expect(
      Value.Check(ProviderStatusResultSchema, {
        ...result,
        targets: result.targets.map((target) => ({ ...target, classification: "Changed" })),
      })
    ).toBe(false);
    expect(
      Value.Check(ProviderStatusResultSchema, {
        ...result,
        targets: result.targets.map((target) => ({
          ...target,
          operations: [{ kind: "plugin-installed", selector: "cognition@rawr-hq" }],
        })),
      })
    ).toBe(false);
    expect(result).not.toHaveProperty("receipt");
    expect(result).not.toHaveProperty("projection");
    expect(result).not.toHaveProperty("evidence");
  });

  it("admits preview only on sync and separates planned steps from confirmed operations", async () => {
    const request = { ...channelRequest, dryRun: true } as const;
    expect(Value.Check(ProviderSyncRequestSchema, request)).toBe(true);
    expect(Value.Check(ProviderStatusRequestSchema, request)).toBe(false);
    expect(Value.Check(ProviderSyncRequestSchema, { ...request, dryRun: false })).toBe(false);
    const content = selectedContent();
    const session = fakeNativeSession({
      target: channelRequest.targets[0],
      content,
      marketplace: "absent",
    });
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));
    const preview = await client.providers.sync(request, testInvocation);
    expect(Value.Check(ProviderSyncResultSchema, preview)).toBe(true);
    expect(
      Value.Check(ProviderSyncResultSchema, {
        ...preview,
        targets: preview.targets.map((target) => ({
          ...target,
          operations: [{ kind: "plugin-installed", selector: "cognition@rawr-hq" }],
        })),
      })
    ).toBe(false);
    const applied = await client.providers.sync(channelRequest, testInvocation);
    expect(Value.Check(ProviderSyncResultSchema, applied)).toBe(true);
    expect(
      Value.Check(ProviderSyncResultSchema, {
        ...applied,
        targets: applied.targets.map((target) => ({ ...target, plannedSteps: [] })),
      })
    ).toBe(false);
  });

  describe("missing Codex local catalog source facts", () => {
    const first = "entry-0000@imported";
    const second = "entry-0001@imported";
    const full = Array.from(
      { length: MAX_CODEX_MISSING_LOCAL_CATALOG_SOURCES },
      (_, index) => `entry-${String(index).padStart(4, "0")}@imported`
    );

    it.each([
      { name: "minimum list", selectors: [first], additionalCount: 0, valid: true },
      { name: "maximum list", selectors: full, additionalCount: 0, valid: true },
      { name: "maximum list with omitted rows", selectors: full, additionalCount: 1, valid: true },
      { name: "empty list", selectors: [], additionalCount: 0, valid: false },
      {
        name: "oversized list",
        selectors: [...full, "entry-9999@imported"],
        additionalCount: 0,
        valid: false,
      },
      { name: "unsorted selectors", selectors: [second, first], additionalCount: 0, valid: false },
      { name: "duplicate selectors", selectors: [first, first], additionalCount: 0, valid: false },
      {
        name: "omitted rows before the limit",
        selectors: [first],
        additionalCount: 1,
        valid: false,
      },
    ])("validates $name", ({ selectors, additionalCount, valid }) => {
      expect(
        Value.Check(VerificationFactSchema, {
          kind: "codex-local-catalog-sources-missing",
          subject: "Codex local marketplace catalogs",
          detail: "These catalog entries still declare local sources that could not be found.",
          sources: { selectors, additionalCount },
        })
      ).toBe(valid);
    });
  });

  it("validates the disposable-test result and rejects surplus public fields", async () => {
    const content = selectedContent();
    const session = fakeNativeSession({
      target: testRequest.targets[0],
      content,
      installed: ["cognition"],
    });
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

    const result = await client.providers.test(testRequest, testInvocation);

    expect(Value.Check(ProviderTestResultSchema, result)).toBe(true);
    expect(Value.Check(ProviderTestResultSchema, { ...result, unexpected: true })).toBe(false);
  });

  it("keeps possible mutation histories in Provider result policy", () => {
    const operation = { kind: "plugin-installed", selector: "cognition@rawr-hq" } as const;
    const base = {
      target: channelRequest.targets[0],
      facts: [],
      issues: [],
    };
    expect(
      Value.Check(ProviderMutationTargetResultSchema, {
        ...base,
        classification: "Converged",
        operations: [],
      })
    ).toBe(true);
    expect(
      Value.Check(ProviderMutationTargetResultSchema, {
        ...base,
        classification: "Changed",
        operations: [operation],
      })
    ).toBe(true);
    expect(
      Value.Check(ProviderMutationTargetResultSchema, {
        ...base,
        classification: "Drifted",
        operations: [],
      })
    ).toBe(false);
    for (const candidate of [
      { ...base, classification: "Changed", operations: [] },
      { ...base, classification: "Converged", operations: [operation] },
      { ...base, classification: "Blocked", operations: [operation] },
      { ...base, classification: "NotAttempted", operations: [operation] },
    ]) {
      expect(Value.Check(ProviderMutationTargetResultSchema, candidate)).toBe(true);
    }
    const impossibleCandidates: readonly ProviderMutationTargetResult[] = [
      { ...base, classification: "Changed", operations: [] },
      { ...base, classification: "Converged", operations: [operation] },
      { ...base, classification: "Blocked", operations: [operation] },
      { ...base, classification: "NotAttempted", operations: [operation] },
    ];
    for (const candidate of impossibleCandidates) {
      expect(() => mutationClassification([candidate])).toThrow(
        "impossible confirmed-operation history"
      );
    }
  });

  it("admits the release-owned member bound beyond the retired 256-member limit", () => {
    const pluginIds = Array.from(
      { length: 257 },
      (_, index) => `plugin-${index.toString().padStart(3, "0")}`
    );
    expect(
      Value.Check(ProviderTestRequestSchema, {
        ...testRequest,
        mode: { kind: "targeted", pluginIds },
      })
    ).toBe(true);

    const content = selectedContent();
    expect(
      Value.Check(SelectedContentObservationSchema, {
        repositoryIdentity: content.repositoryIdentity,
        sourceCommit: content.sourceCommit,
        sourceTree: content.sourceTree,
        releaseInputDigest: content.releaseInputDigest,
        releaseSetDigest: content.releaseSetDigest,
        pluginIds,
      })
    ).toBe(true);
  });

  it("distinguishes same home path across hosts while rejecting invalid SSH destinations and disposable SSH targets", async () => {
    const sshHostA = {
      kind: "ssh" as const,
      destination: "host-a",
      contentWorkspace: "/srv/a/rawr-hq",
    };
    const sshHostB = {
      kind: "ssh" as const,
      destination: "alice@host-b",
      port: 2222,
      contentWorkspace: "/srv/b/rawr-hq",
    };
    expect(
      Value.Check(ProviderTargetsSchema, [
        { provider: "codex", home: "/Users/dev/.codex" },
        { provider: "codex", home: "/Users/dev/.codex", location: sshHostA },
        { provider: "codex", home: "/Users/dev/.codex", location: sshHostB },
      ])
    ).toBe(true);
    expect(
      Value.Check(ProviderTestRequestSchema, {
        ...testRequest,
        targets: [{ provider: "codex", home: "/tmp/rawr-provider-test/codex", location: sshHostA }],
      })
    ).toBe(false);
    for (const badDestination of [
      "-oProxyCommand=evil",
      "user@-oProxyCommand=evil",
      "user:secret@host",
      "host;rm -rf /",
      "host/path",
    ]) {
      expect(
        Value.Check(ProviderTargetsSchema, [
          {
            provider: "codex",
            home: "/Users/dev/.codex",
            location: {
              kind: "ssh",
              destination: badDestination,
              contentWorkspace: "/srv/rawr-hq",
            },
          },
        ])
      ).toBe(false);
    }

    const content = selectedContent();
    const { client, resourceCalls } = createProviderLifecycleClient(
      content,
      new FakeNativeProviders([])
    );
    await expect(
      client.providers.sync(
        {
          ...channelRequest,
          targets: [
            {
              provider: "codex",
              home: "/Users/dev/.codex",
              location: { kind: "ssh", destination: "host-a", contentWorkspace: "/srv/one" },
            },
            {
              provider: "claude",
              home: "/Users/dev/.claude",
              location: { kind: "ssh", destination: "host-a", contentWorkspace: "/srv/two" },
            },
          ],
        },
        testInvocation
      )
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message:
        "Targets on the same SSH location must declare the same remote content workspace and executable search path",
    });
    expect(resourceCalls).toEqual([]);
  });

  it("validates bounded canonical executableSearchPath and rejects contradictory per-endpoint bindings", async () => {
    const validPath = Array.from({ length: 16 }, (_, index) => `/opt/bin-${index}`);
    expect(
      Value.Check(ProviderTargetsSchema, [
        {
          provider: "codex",
          home: "/Users/dev/.codex",
          location: {
            kind: "ssh",
            destination: "host-a",
            contentWorkspace: "/srv/rawr-hq",
            executableSearchPath: validPath,
          },
        },
      ])
    ).toBe(true);

    for (const invalidPath of [
      [],
      Array.from({ length: 17 }, (_, index) => `/opt/bin-${index}`),
      [""],
      ["/"],
      ["relative/bin"],
      ["/opt/bin/"],
      ["/opt/a:b/bin"],
      ["/opt/bin\n/bad"],
    ]) {
      expect(
        Value.Check(ProviderTargetsSchema, [
          {
            provider: "codex",
            home: "/Users/dev/.codex",
            location: {
              kind: "ssh",
              destination: "host-a",
              contentWorkspace: "/srv/rawr-hq",
              executableSearchPath: invalidPath,
            },
          },
        ])
      ).toBe(false);
    }

    const content = selectedContent();
    const { client, resourceCalls } = createProviderLifecycleClient(
      content,
      new FakeNativeProviders([])
    );

    await expect(
      client.providers.status(
        {
          ...channelRequest,
          targets: [
            {
              provider: "codex",
              home: "/Users/dev/.codex",
              location: {
                kind: "ssh",
                destination: "host-a",
                contentWorkspace: "/srv/rawr-hq",
                executableSearchPath: ["/opt/released/../bin"],
              },
            },
          ],
        },
        testInvocation
      )
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "Expected a canonical non-root absolute path",
    });

    for (const mismatch of [
      [
        ["/abs/released/bin", "/abs/runtime/bin"],
        ["/abs/runtime/bin", "/abs/released/bin"],
      ],
      [["/abs/released/bin"], undefined],
    ] as const) {
      const [firstPath, secondPath] = mismatch;
      await expect(
        client.providers.sync(
          {
            ...channelRequest,
            targets: [
              {
                provider: "codex",
                home: "/Users/dev/.codex",
                location: {
                  kind: "ssh",
                  destination: "host-a",
                  contentWorkspace: "/srv/rawr-hq",
                  executableSearchPath: firstPath,
                },
              },
              {
                provider: "claude",
                home: "/Users/dev/.claude",
                location: {
                  kind: "ssh",
                  destination: "host-a",
                  contentWorkspace: "/srv/rawr-hq",
                  ...(secondPath === undefined ? {} : { executableSearchPath: secondPath }),
                },
              },
            ],
          },
          testInvocation
        )
      ).rejects.toMatchObject({
        code: "BAD_REQUEST",
        message:
          "Targets on the same SSH location must declare the same remote content workspace and executable search path",
      });
    }

    expect(resourceCalls).toEqual([]);
  });
});
