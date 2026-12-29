import { expect, it } from "vitest";
import { checkOutcome, type OwnerOptions, ownerOptions } from "../../src/nx/owner-check.js";
import type { ResolvedCatalog } from "../../src/nx/projection.js";

type Completed = Extract<Parameters<typeof checkOutcome>[2], { _tag: "Completed" }>;
type Report = Completed["applications"][number];
const project = { id: "project", required: true, kind: "directory" } as const;
const catalog: ResolvedCatalog = {
  schemaVersion: 3,
  policyPack: { name: "@habitat-ai/sdk", version: "1.0.0", protocolVersion: 2, blueprints: [] },
  instances: [
    {
      ownerProject: "app",
      id: "main",
      blueprint: "package",
      blueprintVersion: 1,
      manifestPath: "apps/app/habitat.toml",
      roots: [{ ...project, path: "apps/app" }],
      selections: [],
    },
  ],
  blueprints: [
    {
      provenance: { kind: "local", authorityRoot: "/workspace", relativePath: "blueprint.toml" },
      definition: {
        schemaVersion: 1,
        id: "package",
        version: 1,
        instance: {
          manifest: "habitat.toml",
          anchorRoot: "project",
          roots: [project],
          selections: [],
        },
        rules: [
          {
            id: "layout",
            lane: "advisory",
            message: "Check layout.",
            remediate: null,
            runner: { name: "habitat", mode: "structure", structure: "structure.toml" },
          },
        ],
      },
    },
  ],
  applications: [],
  compatibility: { schemaVersion: 2, ownerRoots: {}, rules: [] },
};
const layout = {
  ownerProject: "app",
  instanceId: "main",
  ruleId: "layout",
  lane: "advisory",
  runner: "habitat",
  locked: false,
  status: "pass",
  message: "Check layout.",
  remediate: null,
  disposition: { kind: "evaluated" },
  findings: [],
} satisfies Report;
const overlay = {
  ...layout,
  instanceId: null,
  runner: "grit",
  locked: true,
  ruleId: "source",
  lane: "enforced",
} satisfies Report;
const finding = {
  code: "root-missing",
  path: "src",
  message: "Missing source.",
  severity: "advisory",
  baselined: false,
} as const;
const failedSource = {
  ...overlay,
  status: "fail",
  findings: [
    {
      path: 'src/a "quote"\nfile.ts',
      start: { line: 1, column: 1, offset: 0 },
      end: { line: 2, column: 1, offset: 12 },
      severity: "error",
      baselined: false,
      message: null,
    },
  ],
} satisfies Report;

const selected = ownerOptions(catalog, "app", []);
const options: OwnerOptions = {
  applications: [
    ...selected.applications,
    { instanceId: null, ruleId: "source", runner: "grit", lane: "enforced" },
  ],
  allowNoMatch: [],
};
function check(applications: Report[], selection = options, ok = true) {
  return checkOutcome("app", selection, { _tag: "Completed", ok, applications });
}

it("requires each selected rule exactly once even when discovery yielded no applications", () => {
  expect(check([overlay, layout])).toEqual([]);
  expect(check([overlay])).toContainEqual(expect.stringContaining("missing result for layout"));
  expect(check([layout, layout])).toEqual([
    expect.stringContaining("duplicate result for layout"),
    expect.stringContaining("missing result for source"),
  ]);
  expect(check([overlay, layout, overlay])).toContainEqual(
    expect.stringContaining("duplicate result for source")
  );
});

it.each([
  { ownerProject: "other" },
  { instanceId: "other" },
  { lane: "enforced" },
  { runner: "grit" },
  { ruleId: "other" },
] as const)("rejects a substituted report %j", (change) => {
  expect(check([{ ...layout, ...change }, overlay])).toContainEqual(
    expect.stringContaining("missing result for layout")
  );
});

it("rejects empty selections, empty results and a failed aggregate", () => {
  expect(check([], ownerOptions(catalog, "other", []))).toContainEqual(
    expect.stringContaining("restore the selected")
  );
  expect(check([])).toHaveLength(2);
  expect(check([layout, overlay], options, false)).toContainEqual(
    expect.stringContaining("check failure")
  );
});

it("accepts evaluated advisory findings only with evidence on an advisory lane", () => {
  const advisory = { ...layout, status: "advisory-findings", findings: [finding] } satisfies Report;
  expect(check([advisory], selected)).toEqual([]);
  expect(check([advisory, failedSource], options, false)).toEqual(
    check([failedSource, layout], options, false)
  );
  expect(check([{ ...advisory, findings: [] }], selected)).toHaveLength(1);
  expect(
    check([{ ...advisory, findings: [{ ...finding, severity: "error" }] }], selected)
  ).toHaveLength(1);
  expect(check([{ ...advisory, status: "pass" }], selected)).toHaveLength(1);
  expect(check([{ ...overlay, status: "advisory-findings" }, layout])).toHaveLength(1);
});

it("excuses only an explicitly selected compatibility Grit no-match", () => {
  const skipped = {
    ...overlay,
    disposition: { kind: "not-applicable", reason: "no-matched-acquisition-roots" },
  } satisfies Report;
  const optional = { ...options, allowNoMatch: ["source"] };
  expect(check([layout, skipped], optional)).toEqual([]);
  expect(check([layout, skipped])).toContainEqual(expect.stringContaining("source did not run"));
  expect(check([layout], optional)).toContainEqual(
    expect.stringContaining("missing result for source")
  );
  expect(check([layout, { ...skipped, status: "error" }], optional)).toHaveLength(1);
});

it("keeps the failed rule and quoted path on one line after a later pass", () => {
  expect(check([failedSource, layout], options, false)).toEqual([
    'app: source failed at "src/a \\"quote\\"\\nfile.ts". See the full task log.',
  ]);
});

it("shows the first failure in report order and counts applications, not individual findings", () => {
  const error = {
    ...overlay,
    status: "error",
    disposition: { kind: "failed", reason: "SetupFailed", detail: "setup details" },
  } satisfies Report;
  const missing = { ...finding, severity: "error" } as const;
  const structure = {
    ...layout,
    lane: "enforced",
    status: "fail",
    findings: [missing, { ...missing, path: "test" }],
  } satisfies Report;
  expect(check([error, structure], options, false)).toEqual([
    "app: source failed (SetupFailed) (+1 more). See the full task log.",
  ]);
  expect(check([structure, error], options, false)).toEqual([
    'app: layout failed at "src" (+1 more). See the full task log.',
  ]);
});
