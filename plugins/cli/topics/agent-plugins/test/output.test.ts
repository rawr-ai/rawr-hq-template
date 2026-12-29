import { expect, test } from "bun:test";
import {
  exitCode,
  formatOmittedMcpNotices,
  formatOutcome,
  type LifecycleOutcome,
  preparePresentation,
  present,
} from "../src/output.js";
import { clean, currentMainBody } from "./support/fixture.js";

const digest = `ri1_${"a".repeat(64)}`;
const bytes = new TextEncoder().encode('{"canonical":"service bytes"}\n');
const release = {
  kind: "release",
  pluginId: "example",
  releaseDigest: `rd1_${"b".repeat(64)}`,
} as const;
const packageIdentity = {
  repositoryIdentity: clean.repositoryIdentity,
  sourceCommit: clean.sourceCommit,
  sourceTree: clean.sourceTree,
  release,
  format: "cowork-v1",
  outputPath: "/out/example.zip",
  packageDigest: `pkg1_${"c".repeat(64)}`,
} as const;
const packagingFailure = {
  code: "OutputVerifyFailed",
  phase: "verification",
  message: "original failure",
} as const;
const releaseIssue = {
  code: "INVALID_UTF8",
  path: "releaseInput",
  message: "original byte refusal",
} as const;
const vendorIssue = { code: "RuntimeFailure", detail: "original source refusal" } as const;

const recordOutcomes = [
  {
    operation: "releases.releaseInputRecord",
    json: false,
    result: {
      ok: true,
      value: { releaseInputDigest: digest, byteLength: bytes.byteLength, bytes },
    },
  },
  {
    operation: "governance.currentMainRecord",
    json: false,
    result: {
      ok: true,
      value: {
        protocol: "agent-plugin-current-main@v3",
        byteLength: bytes.byteLength,
        bytes,
        record: currentMainBody,
      },
    },
  },
  {
    operation: "releases.refreshReleaseInput",
    json: false,
    result: {
      kind: "ReleaseInputCandidateReady",
      releaseInputDigest: digest,
      byteLength: bytes.byteLength,
      bytes,
    },
  },
  {
    operation: "releases.refreshReleaseInput",
    json: false,
    result: {
      kind: "ReleaseInputReadOnlyConverged",
      releaseInputDigest: digest,
      byteLength: bytes.byteLength,
      bytes,
    },
  },
] as const satisfies readonly LifecycleOutcome[];

for (const outcome of recordOutcomes) {
  test(`${outcome.operation} preserves successful native byte output`, () => {
    expect(formatOutcome(outcome)).toBe(bytes);
    expect(exitCode(outcome)).toBe(0);
    const formatted = formatOutcome({ ...outcome, json: true });
    expect(typeof formatted).toBe("string");
    if (typeof formatted !== "string") throw new Error("Expected JSON presentation");
    const projected = JSON.parse(formatted);
    const value = projected.result.value ?? projected.result;
    expect(
      value[outcome.operation === "governance.currentMainRecord" ? "recordText" : "envelopeText"]
    ).toBe(new TextDecoder().decode(bytes));
    expect(value.bytes).toBeUndefined();
    expect(projected.json).toBeUndefined();
    expect(projected.operation).toBe(outcome.operation);
    expect("value" in outcome.result ? outcome.result.value.bytes : outcome.result.bytes).toBe(
      bytes
    );
  });
}

const classifications: readonly { outcome: LifecycleOutcome; code: 0 | 1 | 2 }[] = [
  {
    outcome: {
      operation: "releases.check",
      json: true,
      result: { kind: "EligibleReport", eligibilityBinding: "binding", derivation: release },
    },
    code: 0,
  },
  {
    outcome: {
      operation: "releases.check",
      json: true,
      result: {
        kind: "IneligibleReport",
        mode: { kind: "targeted", pluginId: "example" },
        issues: [{ kind: "ReleaseConstruction", detail: "original refusal" }],
      },
    },
    code: 1,
  },
  {
    outcome: {
      operation: "releases.checkRepository",
      json: true,
      result: {
        kind: "StagedRepositoryEligible",
        repositoryIdentity: clean.repositoryIdentity,
        refName: clean.refName,
        headCommit: clean.sourceCommit,
        headTree: clean.sourceTree,
        stagedBinding: "binding",
      },
    },
    code: 0,
  },
  {
    outcome: {
      operation: "releases.checkRepository",
      json: true,
      result: {
        kind: "CleanRepositoryEligible",
        repositoryIdentity: clean.repositoryIdentity,
        refName: clean.refName,
        sourceCommit: clean.sourceCommit,
        sourceTree: clean.sourceTree,
        eligibilityBinding: "binding",
      },
    },
    code: 0,
  },
  {
    outcome: {
      operation: "releases.checkRepository",
      json: true,
      result: { kind: "SourceChanged", mode: "staged", detail: "source moved" },
    },
    code: 1,
  },
  {
    outcome: {
      operation: "releases.releaseInputRecord",
      json: true,
      result: { ok: false, issues: [releaseIssue] },
    },
    code: 1,
  },
  {
    outcome: {
      operation: "releases.refreshReleaseInput",
      json: true,
      result: { kind: "ReleaseInputRejected", issues: [releaseIssue] },
    },
    code: 1,
  },
  {
    outcome: {
      operation: "governance.currentMainRecord",
      json: true,
      result: {
        ok: false,
        failure: {
          code: "NonCanonical",
          path: "currentMain",
          message: "original canonical refusal",
        },
      },
    },
    code: 1,
  },
  {
    outcome: {
      operation: "governance.currentMainSelection",
      json: true,
      result: { kind: "CURRENT_ELIGIBLE", selection: currentMainBody },
    },
    code: 0,
  },
  ...(["WRONG_REPOSITORY", "UNREACHABLE_REPOSITORY", "STALE_RECORD", "FORGED_RECORD"] as const).map(
    (kind) => ({
      outcome: {
        operation: "governance.currentMainSelection" as const,
        json: true,
        result: { kind, reason: "original selection refusal" },
      },
      code: 2 as const,
    })
  ),
  ...(["TRANSITION_FORWARD", "TRANSITION_UNCHANGED"] as const).map((kind) => ({
    outcome: {
      operation: "governance.currentMainTransition" as const,
      json: true,
      result: {
        kind,
        eventBaseCommit: "a".repeat(40),
        testedCommit: "b".repeat(40),
        selection: currentMainBody,
      },
    },
    code: 0 as const,
  })),
  {
    outcome: {
      operation: "governance.currentMainTransition",
      json: true,
      result: {
        kind: "TRANSITION_REFUSED",
        code: "PREDECESSOR_MISMATCH",
        reason: "original transition refusal",
        differences: [{ field: "sourceRef", expected: "refs/tags/v18", observed: "refs/tags/v17" }],
      },
    },
    code: 2,
  },
  {
    outcome: {
      operation: "packaging.package",
      json: true,
      result: { kind: "ReadOnlyConverged", ...packageIdentity },
    },
    code: 0,
  },
  {
    outcome: {
      operation: "packaging.package",
      json: true,
      result: { kind: "OutputReplacedVerified", ...packageIdentity, priorOutput: "Absent" },
    },
    code: 0,
  },
  {
    outcome: {
      operation: "packaging.package",
      json: true,
      result: { kind: "RejectedBeforeOutputMutation", primaryFailure: packagingFailure },
    },
    code: 1,
  },
  {
    outcome: {
      operation: "packaging.package",
      json: true,
      result: {
        kind: "OutputUnsettled",
        ...packageIdentity,
        primaryFailure: packagingFailure,
        cleanupFailure: { ...packagingFailure, message: "separate cleanup failure" },
      },
    },
    code: 1,
  },
  {
    outcome: {
      operation: "vendors.update",
      json: true,
      result: { kind: "ReadOnlyConverged", sourceIds: ["upstream"] },
    },
    code: 0,
  },
  {
    outcome: {
      operation: "vendors.update",
      json: true,
      result: {
        kind: "AuthoredReviewableChanges",
        sourceIds: ["upstream"],
        changedPaths: ["vendor/provenance.json"],
      },
    },
    code: 0,
  },
  {
    outcome: {
      operation: "vendors.update",
      json: true,
      result: { kind: "Rejected", sourceIds: ["upstream"], issues: [vendorIssue] },
    },
    code: 1,
  },
  {
    outcome: {
      operation: "vendors.update",
      json: true,
      result: {
        kind: "FailedRestored",
        sourceIds: ["upstream"],
        restoredPaths: ["vendor/provenance.json"],
        issues: [vendorIssue],
      },
    },
    code: 1,
  },
  {
    outcome: {
      operation: "vendors.update",
      json: true,
      result: {
        kind: "RestorationFailed",
        sourceIds: ["upstream"],
        unsettledPaths: ["vendor/provenance.json"],
        issues: [vendorIssue],
      },
    },
    code: 1,
  },
  ...(["Converged", "Drifted", "Blocked", "Failed"] as const).map((classification) => ({
    outcome: {
      operation: "providers.status" as const,
      json: true,
      result: {
        operation: "status" as const,
        classification,
        selection: null,
        targets: [],
        issues: [],
      },
    },
    code:
      classification === "Blocked"
        ? (2 as const)
        : classification === "Converged"
          ? (0 as const)
          : (1 as const),
  })),
  ...(["Converged", "Changed", "Blocked", "Failed", "Partial", "Uncertain"] as const).flatMap(
    (classification) => {
      const code =
        classification === "Blocked"
          ? (2 as const)
          : classification === "Converged" || classification === "Changed"
            ? (0 as const)
            : (1 as const);
      return [
        {
          outcome: {
            operation: "providers.sync" as const,
            json: true,
            result: {
              operation: "sync" as const,
              classification,
              selection: null,
              targets: [],
              issues: [],
            },
          },
          code,
        },
        {
          outcome: {
            operation: "providers.test" as const,
            json: true,
            result: {
              operation: "test" as const,
              classification,
              selection: null,
              targets: [],
              issues: [],
            },
          },
          code,
        },
      ];
    }
  ),
];

for (const { outcome, code } of classifications) {
  test(`${outcome.operation} keeps its exact result and exit classification: ${JSON.stringify(outcome.result).slice(0, 90)}`, () => {
    expect(exitCode(outcome)).toBe(code);
    const formatted = formatOutcome(outcome);
    if (typeof formatted !== "string") throw new Error("Expected structured result");
    expect(JSON.parse(formatted)).toEqual({ operation: outcome.operation, result: outcome.result });
  });
}

test("the managed unknown byte carrier is checked only at the presentation boundary", () => {
  const invalid: LifecycleOutcome = {
    operation: "releases.releaseInputRecord",
    json: false,
    result: { ok: true, value: { releaseInputDigest: digest, byteLength: 1, bytes: "not bytes" } },
  };
  expect(() => formatOutcome(invalid)).toThrow("non-byte record carrier");
});

test("sync dry-run preserves its plan and empty operation list in both output modes", () => {
  const outcome = {
    operation: "providers.sync",
    json: true,
    result: {
      operation: "sync",
      dryRun: true,
      classification: "Planned",
      selection: {
        repositoryIdentity: clean.repositoryIdentity,
        sourceCommit: clean.sourceCommit,
        sourceTree: clean.sourceTree,
        releaseInputDigest: digest,
        releaseSetDigest: null,
        pluginIds: ["cognition"],
      },
      targets: [
        {
          target: { provider: "codex", home: "/homes/codex" },
          classification: "Planned",
          operations: [],
          plannedSteps: [
            {
              kind: "command",
              action: "plugin-install",
              selector: "cognition@rawr-hq",
              condition: "IfMissing",
            },
          ],
          facts: [],
          issues: [],
        },
      ],
      issues: [],
    },
  } satisfies LifecycleOutcome;
  const projected = { operation: outcome.operation, result: outcome.result };
  expect(exitCode(outcome)).toBe(0);
  expect(formatOutcome(outcome)).toBe(`${JSON.stringify(projected)}\n`);
  expect(formatOutcome({ ...outcome, json: false })).toBe(
    `${JSON.stringify(projected, null, 2)}\n`
  );
});

for (const [classification, code] of [
  ["Converged", 0],
  ["Blocked", 2],
  ["Failed", 1],
] as const) {
  test(`sync dry-run returns exit code ${code} for ${classification}`, () => {
    expect(
      exitCode({
        operation: "providers.sync",
        json: true,
        result: {
          operation: "sync",
          dryRun: true,
          classification,
          selection: null,
          targets: [],
          issues: [],
        },
      })
    ).toBe(code);
  });
}

test("status distinguishes invalid selection authority from an observed native collision", () => {
  const selection = {
    repositoryIdentity: clean.repositoryIdentity,
    sourceCommit: clean.sourceCommit,
    sourceTree: clean.sourceTree,
    releaseInputDigest: digest,
    releaseSetDigest: null,
    pluginIds: ["example"],
  };
  const refused: LifecycleOutcome = {
    operation: "providers.status",
    json: true,
    result: {
      operation: "status",
      classification: "Blocked",
      selection: null,
      targets: [],
      issues: [{ code: "SelectionRejected", detail: "repository authority refused" }],
    },
  };
  const collision: LifecycleOutcome = {
    operation: "providers.status",
    json: true,
    result: {
      operation: "status",
      classification: "Blocked",
      selection,
      targets: [
        {
          target: { provider: "codex", home: "/homes/codex" },
          classification: "Blocked",
          operations: [],
          facts: [],
          issues: [{ code: "MarketplaceCollision", detail: "unmanaged native entry" }],
        },
      ],
      issues: [{ code: "MarketplaceCollision", detail: "unmanaged native entry" }],
    },
  };
  expect(exitCode(refused)).toBe(2);
  expect(exitCode(collision)).toBe(1);
  expect(JSON.parse(String(formatOutcome(collision))).result).toEqual(collision.result);

  const mcpCollisionSync: LifecycleOutcome = {
    operation: "providers.sync",
    json: true,
    result: {
      operation: "sync",
      classification: "Blocked",
      selection,
      targets: [
        {
          target: { provider: "claude", home: "/homes/claude" },
          classification: "Blocked",
          operations: [],
          facts: [],
          issues: [{ code: "McpServerCollision", detail: "unmanaged native MCP entry" }],
        },
      ],
      issues: [{ code: "McpServerCollision", detail: "unmanaged native MCP entry" }],
    },
  };
  expect(exitCode(mcpCollisionSync)).toBe(2);
});

test("omitted Antigravity MCP server facts preserve exit code 0 and format concise operator notices", async () => {
  const selection = {
    repositoryIdentity: clean.repositoryIdentity,
    sourceCommit: clean.sourceCommit,
    sourceTree: clean.sourceTree,
    releaseInputDigest: digest,
    releaseSetDigest: null,
    pluginIds: ["agent-bus"],
  };
  const convergedWithOmittedMcp: LifecycleOutcome = {
    operation: "providers.sync",
    json: false,
    result: {
      operation: "sync",
      classification: "Converged",
      selection,
      targets: [
        {
          target: { provider: "antigravity", home: "/private/tmp/antigravity-home" },
          classification: "Converged",
          operations: [],
          facts: [
            {
              kind: "mcp-omitted",
              pluginId: "agent-bus",
              name: "agent-bus",
              reason: "non-remote-https-url",
              subject: "agent-bus@rawr-hq:agent-bus",
              detail:
                "Omitted MCP server agent-bus from Antigravity projection (non-remote-https-url).",
            },
          ],
          issues: [],
        },
      ],
      issues: [],
    },
  };
  expect(exitCode(convergedWithOmittedMcp)).toBe(0);
  expect(JSON.parse(String(formatOutcome(convergedWithOmittedMcp))).result).toEqual(
    convergedWithOmittedMcp.result
  );
  expect(formatOmittedMcpNotices(convergedWithOmittedMcp)).toBe(
    'note [antigravity="/private/tmp/antigravity-home"]: omitted MCP server "agent-bus" in plugin "agent-bus" (non-remote-https-url)\n'
  );

  const bundleOmittedMcp: LifecycleOutcome = {
    operation: "providers.sync",
    json: false,
    result: {
      operation: "sync",
      classification: "Changed",
      selection,
      targets: [
        {
          target: { provider: "antigravity", home: "/private/tmp/antigravity-home" },
          classification: "Changed",
          operations: [
            { kind: "plugin-installed", selector: "agent-bus@rawr-hq" },
            { kind: "mcp-added", name: "agent-bus", url: "http://127.0.0.1:8096/mcp" },
          ],
          facts: [
            {
              kind: "mcp-configured",
              subject: "agent-bus",
              detail: "http://127.0.0.1:8096/mcp",
            },
            {
              kind: "mcp-omitted",
              pluginId: "agent-bus",
              name: "legacy-sse",
              reason: "unsupported-transport",
              subject: "agent-bus@rawr-hq:legacy-sse",
              detail:
                "Omitted MCP server legacy-sse from Antigravity projection (unsupported-transport).",
            },
          ],
          issues: [],
        },
      ],
      issues: [],
    },
  };
  expect(exitCode(bundleOmittedMcp)).toBe(0);
  expect(formatOmittedMcpNotices(bundleOmittedMcp)).toBe(
    'note [antigravity="/private/tmp/antigravity-home"]: omitted MCP server "legacy-sse" in plugin "agent-bus" (unsupported-transport)\n'
  );
  expect(JSON.parse(String(formatOutcome({ ...bundleOmittedMcp, json: true }))).result).toEqual(
    bundleOmittedMcp.result
  );

  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];
  const originalStdoutWrite = process.stdout.write.bind(process.stdout);
  const originalStderrWrite = process.stderr.write.bind(process.stderr);
  process.stdout.write = ((chunk: unknown, cb?: unknown) => {
    stdoutChunks.push(String(chunk));
    if (typeof cb === "function") cb(null);
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: unknown, cb?: unknown) => {
    stderrChunks.push(String(chunk));
    if (typeof cb === "function") cb(null);
    return true;
  }) as typeof process.stderr.write;
  try {
    let exitedCode: number | null = null;
    const commandStub = {
      exit: (code?: number) => {
        exitedCode = code ?? 0;
      },
    } as never;
    await present(bundleOmittedMcp, commandStub);
    expect(exitedCode).toBeNull();
    expect(stderrChunks.join("")).toBe(
      'note [antigravity="/private/tmp/antigravity-home"]: omitted MCP server "legacy-sse" in plugin "agent-bus" (unsupported-transport)\n'
    );
    expect(JSON.parse(stdoutChunks.join("")).result).toEqual(bundleOmittedMcp.result);

    stdoutChunks.length = 0;
    stderrChunks.length = 0;
    await present({ ...bundleOmittedMcp, json: true }, commandStub);
    expect(exitedCode).toBeNull();
    expect(stderrChunks.join("")).toBe("");
    expect(JSON.parse(stdoutChunks.join("")).result).toEqual(bundleOmittedMcp.result);
  } finally {
    process.stdout.write = originalStdoutWrite;
    process.stderr.write = originalStderrWrite;
  }

  const injectionAttempt: LifecycleOutcome = {
    operation: "providers.status",
    json: false,
    result: {
      operation: "status",
      classification: "Converged",
      selection,
      targets: [
        {
          target: {
            provider: "antigravity",
            home: '/private/tmp/home\u202e\u2028"spoof\ufeff',
          },
          classification: "Converged",
          operations: [],
          facts: [
            {
              kind: "mcp-omitted",
              pluginId: "agent-bus",
              name: '\u001b[31mred\ninjected"quote\u009b[2J\u202e\u2066\u2028\u2029\u200b\ufeff',
              reason: "invalid-config",
              subject: "agent-bus@rawr-hq:escaped",
              detail: "Omitted MCP server from Antigravity projection (invalid-config).",
            },
            {
              kind: "mcp-omitted",
              pluginId: "agent-bus",
              name: "",
              reason: "invalid-config",
              subject: "agent-bus@rawr-hq:",
              detail: 'Omitted MCP server "" from Antigravity projection (invalid-config).',
            },
          ],
          issues: [],
        },
      ],
      issues: [],
    },
  };
  const escapedNotice = formatOmittedMcpNotices(injectionAttempt);
  expect(escapedNotice).not.toContain("\u001b");
  expect(escapedNotice).not.toContain("\u009b");
  expect(escapedNotice).not.toContain("\u202e");
  expect(escapedNotice).not.toContain("\u2066");
  expect(escapedNotice).not.toContain("\u2028");
  expect(escapedNotice).not.toContain("\u2029");
  expect(escapedNotice).not.toContain("\u200b");
  expect(escapedNotice).not.toContain("\ufeff");
  expect(escapedNotice).toBe(
    'note [antigravity="/private/tmp/home\\u202e\\u2028\\"spoof\\ufeff"]: omitted MCP server "\\u001b[31mred\\ninjected\\"quote\\u009b[2J\\u202e\\u2066\\u2028\\u2029\\u200b\\ufeff" in plugin "agent-bus" (invalid-config)\n' +
      'note [antigravity="/private/tmp/home\\u202e\\u2028\\"spoof\\ufeff"]: omitted MCP server "" in plugin "agent-bus" (invalid-config)\n'
  );

  const remoteNotice = formatOmittedMcpNotices({
    operation: "providers.sync",
    json: false,
    result: {
      operation: "sync",
      classification: "Changed",
      selection,
      targets: [
        {
          target: {
            provider: "antigravity",
            home: "/Users/dev/.gemini/antigravity",
            location: {
              kind: "ssh",
              destination: "alice@mac-pro",
              port: 2222,
              contentWorkspace: "/Users/dev/rawr-hq",
            },
          },
          classification: "Changed",
          operations: [{ kind: "plugin-installed", selector: "agent-bus@rawr-hq" }],
          facts: [
            {
              kind: "mcp-omitted",
              pluginId: "agent-bus",
              name: "local-bus",
              reason: "unsupported-transport",
              subject: "agent-bus@rawr-hq:local-bus",
              detail:
                "Omitted MCP server local-bus from Antigravity projection (unsupported-transport).",
            },
          ],
          issues: [],
        },
      ],
      issues: [],
    },
  });
  expect(remoteNotice).toBe(
    'note [antigravity="ssh://alice@mac-pro:2222/Users/dev/.gemini/antigravity"]: omitted MCP server "local-bus" in plugin "agent-bus" (unsupported-transport)\n'
  );
});

const local = {
  operation: "providers.listLocal",
  json: false,
  result: {
    schemaVersion: 1,
    provider: "claude",
    scope: "local",
    remote: "not-checked",
    coverage: "complete",
    marketplaces: ["calendar"],
    registrations: [],
    issues: [],
  },
} satisfies LifecycleOutcome;

test("only complete local coverage establishes an empty home", () => {
  expect(formatOutcome(local)).toBe(
    "claude · local complete · remote not checked\nNo local registrations.\n"
  );
  expect(exitCode(local)).toBe(0);
  for (const coverage of ["partial", "unavailable"] as const) {
    const result = {
      ...local.result,
      coverage,
      issues: [{ code: "CommandTimedOut", marketplace: "calendar", name: null } as const],
    };
    const outcome = { ...local, result };
    expect(formatOutcome(outcome)).toContain("installed set is unknown");
    expect(formatOutcome(outcome)).toContain("note: CommandTimedOut @calendar");
    expect(exitCode(outcome)).toBe(1);
    expect(JSON.parse(String(formatOutcome({ ...outcome, json: true })))).toEqual({
      operation: local.operation,
      result,
    });
  }
});

test("one line per registration preserves false, unknowns and terminal safety", () => {
  const row = {
    name: "calendar\u200b",
    origin: "marketplace",
    marketplace: "daily",
    enabled: false,
    scope: "user",
    version: "1.2.3",
  } as const;
  const result = {
    ...local.result,
    registrations: [row, { ...row, enabled: null, version: null, scope: null }],
  };
  expect(formatOutcome({ ...local, result })).toBe(
    "claude · local complete · remote not checked\n" +
      '"calendar\\u200b"@daily  disabled  scope user  reported 1.2.3\n' +
      '"calendar\\u200b"@daily  enabled unknown  scope unknown  reported unknown\n'
  );
});

test("Codex JSON preserves home preference and plugin source independently of native state", () => {
  const input = {
    ...local,
    result: {
      ...local.result,
      provider: "codex",
      registrations: [
        {
          name: "daily",
          marketplace: "calendar",
          origin: "marketplace",
          enabled: false,
          scope: null,
          version: "local",
          codex: { preference: "unset", pluginSource: "git-subdir" },
        },
      ],
    },
  } satisfies LifecycleOutcome;
  const { outcome, output } = preparePresentation({ ...input, json: true });
  expect(JSON.parse(String(output))).toEqual({ operation: input.operation, result: input.result });
  expect(exitCode(outcome)).toBe(0);
  expect(preparePresentation(input).output).toBe(
    "codex · local complete · remote not checked\n" +
      "daily@calendar  disabled  scope unknown  reported local\n"
  );
});

test("bound the exact UTF-8 presentation and classify that same outcome", () => {
  const registrations = Array.from({ length: 4096 }, (_, index) => ({
    name: `p${index}${"測".repeat(100)}`,
    marketplace: "calendar",
    origin: "marketplace" as const,
    enabled: false,
    scope: null,
    version: null,
  }));
  for (const json of [true, false]) {
    const { outcome, output } = preparePresentation({
      ...local,
      json,
      result: { ...local.result, registrations },
    });
    if (outcome.operation !== "providers.listLocal") throw new Error("Unexpected operation");
    const { result } = outcome;
    expect(Buffer.byteLength(output)).toBeLessThanOrEqual(1024 * 1024);
    expect(String(output).endsWith("\n")).toBe(true);
    expect(result.coverage).toBe("partial");
    expect(exitCode(outcome)).toBe(1);
    expect(result.registrations.length).toBeGreaterThan(0);
    expect(result.registrations.length).toBeLessThan(registrations.length);
    expect(result.registrations).toEqual(registrations.slice(0, result.registrations.length));
    expect(result.issues).toEqual([{ code: "LimitExceeded", marketplace: null, name: null }]);
    if (json) {
      expect(JSON.parse(String(output))).toEqual({ operation: local.operation, result });
    } else {
      expect(String(output).startsWith("claude · local partial · remote not checked")).toBe(true);
      expect(String(output).endsWith("note: LimitExceeded\n")).toBe(true);
    }
  }
});
