import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import type { ResolvedCatalog } from "../../src/nx/projection.js";
import {
  comparePolicy,
  emptyPolicy,
  orderedPolicy,
  policyFile,
  type RequiredPolicy,
  readPolicy,
  resolvedPolicy,
} from "../../src/nx/required-policy.js";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "required-policy-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const write = (file: string, content: string) => writeFileSync(join(root, file), content);
  write("habitat.toml", 'blueprint = "package"');
  write("structure.toml", "original");
  write("pattern.md", "original");
  write("baseline.json", "[]");
  write("rule.json", "{}");
  const provenance = { kind: "local", authorityRoot: root, relativePath: "rule.json" } as const;
  const asset = (relativePath: string) => ({
    relativePath,
    absolutePath: join(root, relativePath),
    provenance,
  });
  const pack = {
    kind: "policy-pack",
    packageName: "@habitat-ai/sdk",
    packageVersion: "1.0.0",
    packageRoot: root,
    packageRelativePath: "blueprint.toml",
  } as const;
  const definition: ResolvedCatalog["blueprints"][number]["definition"] = {
    schemaVersion: 1,
    id: "package",
    version: 1,
    instance: {
      manifest: "habitat.toml",
      anchorRoot: "project",
      roots: [{ id: "project", required: true, kind: "directory" }],
      selections: [],
    },
    rules: [
      {
        id: "layout",
        lane: "enforced",
        message: "Check layout.",
        remediate: null,
        runner: { name: "habitat", mode: "structure", structure: "structure.toml" },
      },
    ],
  };
  const catalog: ResolvedCatalog = {
    schemaVersion: 3,
    policyPack: {
      name: pack.packageName,
      version: pack.packageVersion,
      protocolVersion: 2,
      blueprints: [],
    },
    blueprints: [{ definition, provenance: pack }],
    instances: [
      {
        id: "lib",
        ownerProject: "lib",
        blueprint: "package",
        blueprintVersion: 1,
        manifestPath: "habitat.toml",
        roots: [{ id: "project", required: true, kind: "directory", path: "." }],
        selections: [],
      },
    ],
    applications: [],
    compatibility: {
      schemaVersion: 2,
      ownerRoots: { app: "apps/app" },
      rules: [
        {
          ruleId: "source",
          ownerProject: "app",
          manifestPath: "rule.json",
          provenance,
          lane: "enforced",
          message: "Check source.",
          remediate: null,
          coveragePatterns: ["apps/app/**/*.ts"],
          baseline: asset("baseline.json"),
          runner: {
            name: "grit",
            pattern: asset("pattern.md"),
            patternName: "source",
            acquisition: { kind: "check", entries: [{ kind: "directory", path: "apps/app" }] },
          },
        },
      ],
    },
  };
  return {
    root,
    catalog,
    write,
    resolve: (previous: RequiredPolicy = emptyPolicy) => resolvedPolicy(root, catalog, previous),
  };
}

it("accepts the same SDK and overlay in another checkout and orders owners independently of discovery", () => {
  const approved = readPolicy(JSON.stringify(fixture().resolve()));
  expect(approved.owners.map((row) => row.owner)).toEqual(["app", "lib"]);
  expect(comparePolicy(approved, fixture().resolve(approved))).toEqual([]);
  expect(comparePolicy(approved, orderedPolicy([...approved.owners].reverse()))).toEqual([]);
});

it.each(["policy-pack", "local"] as const)("binds the %s runner bytes to the selection", (kind) => {
  const { catalog, root, write } = fixture();
  const selected =
    kind === "local"
      ? {
          ...catalog,
          blueprints: catalog.blueprints.map((record) => ({
            ...record,
            provenance: { kind, authorityRoot: root, relativePath: "blueprint.toml" },
          })),
        }
      : catalog;
  const approved = resolvedPolicy(root, selected, emptyPolicy);
  write("structure.toml", "changed");
  expect(comparePolicy(approved, resolvedPolicy(root, selected, approved))[0]).toContain(
    "lib: changed selection"
  );
});

it.each(["rule.json", "pattern.md", "baseline.json"])(
  "requires review after changing overlay %s",
  (file) => {
    const { resolve, write } = fixture();
    const approved = resolve();
    write(file, "changed");
    const withInstance = (requirements: typeof approved) =>
      orderedPolicy(
        requirements.owners.map((row) =>
          row.owner === "app" ? { ...row, instance: requirements.owners[1]?.instance } : row
        )
      );
    expect(comparePolicy(withInstance(approved), withInstance(resolve(approved)))[0]).toContain(
      "app: changed overlay. Check .habitat/index.json"
    );
  }
);

it("reports each lost owner even when discovery returns zero, and flags additions", () => {
  const { catalog, root, resolve } = fixture();
  const approved = resolve();
  const none = resolvedPolicy(
    root,
    { ...catalog, instances: [], compatibility: { schemaVersion: 2, ownerRoots: {}, rules: [] } },
    approved
  );
  expect(comparePolicy(approved, none)).toEqual([
    expect.stringContaining("app: missing owner"),
    expect.stringContaining("lib: missing owner"),
    expect.any(String),
  ]);
  expect(comparePolicy(none, approved)).toContainEqual(expect.stringContaining("lib: unreviewed"));
});

it("treats empty exception lists as no permission", () => {
  const policy = fixture().resolve();
  const owners = policy.owners.map((row) => ({ ...row, allowNoMatch: [] }));
  expect(readPolicy(JSON.stringify({ ...policy, owners }))).toEqual(policy);
});

it("preserves an explicit Grit exception only for the approved owner and rule", () => {
  const { resolve } = fixture();
  const approved = resolve();
  expect(approved.owners[0]).not.toHaveProperty("allowNoMatch");
  const exception = (owner: string, id: string) =>
    orderedPolicy(
      approved.owners.map((row) => (row.owner === owner ? { ...row, allowNoMatch: [id] } : row))
    );
  const valid = exception("app", "source");
  expect(resolve(readPolicy(JSON.stringify(valid)))).toEqual(valid);
  expect(() => resolve(exception("lib", "source"))).toThrow(/lib:.*source/);
  expect(() => resolve(exception("app", "unknown"))).toThrow(/app:.*unknown/);
  const { root, catalog } = fixture();
  const native = {
    ...catalog,
    compatibility: {
      ...catalog.compatibility,
      rules: catalog.compatibility.rules.map((rule) => ({
        ...rule,
        runner: { name: "habitat", mode: "structure", structure: rule.baseline } as const,
      })),
    },
  };
  expect(() => resolvedPolicy(root, native, valid)).toThrow(/app:.*source/);
});

it.each([null, "{", "{}", '{"schemaVersion":1,"owners":[{"owner":"app","root":"."}]}'])(
  "rejects missing or malformed approval %s",
  (contents) => {
    expect(() => readPolicy(contents)).toThrow(policyFile);
  }
);

const native = { project: "tools", target: "check:effect" };
const diagnostics = { project: "@example/jobs", preset: "diagnostics:effect" };

it("accepts explicit tasks independently of owner discovery", () => {
  const policy = {
    ...emptyPolicy,
    requiredTargets: [native, diagnostics, { project: "tools", target: "diagnostics:effect" }],
  };
  expect(readPolicy(JSON.stringify(policy))).toEqual(policy);
});

it.each([
  { requiredTargets: null },
  { requiredTargets: [null] },
  { requiredTargets: [{ project: "tools" }] },
  { requiredTargets: [{ target: "typecheck" }] },
  { requiredTargets: [{ ...native, extra: true }] },
  { requiredTargets: [{ ...diagnostics, target: "typecheck" }] },
  { requiredTargets: [{ ...diagnostics, preset: "custom" }] },
  { requiredTargets: [{ ...native, project: " " }] },
  { requiredTargets: [{ ...native, project: " tools" }] },
  { requiredTargets: [{ ...native, target: "" }] },
  { requiredTargets: [{ ...native, target: "compile " }] },
  { requiredTargets: [{ ...native, target: "check" }] },
  { requiredTargets: [native, native] },
  { requiredTargets: [diagnostics, { project: diagnostics.project, target: diagnostics.preset }] },
])("rejects invalid required tasks %j", (input) => {
  expect(() => readPolicy(JSON.stringify({ ...emptyPolicy, ...input }))).toThrow(policyFile);
});

it("rejects duplicate owner approvals", () => {
  const { owners } = fixture().resolve();
  expect(() =>
    readPolicy(JSON.stringify({ schemaVersion: 1, owners: [...owners, ...owners] }))
  ).toThrow(policyFile);
});
