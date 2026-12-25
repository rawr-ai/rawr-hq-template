import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { isDeepStrictEqual } from "node:util";

import type { Static } from "typebox";
import { Type } from "typebox";
import { Validator } from "typebox/schema";
import type { ResolvedCatalog } from "./projection.js";

export const policyFile = "scripts/habitat/required-policy.json";
export const reviewCommand = "bunx nx generate @habitat-ai/cli:review-policy --dry-run";
const text = Type.String({ minLength: 1 });
const signature = Type.String({ pattern: "^[a-f0-9]{64}$" });
const selection = Type.Object(
  {
    id: text,
    blueprint: text,
    version: Type.Integer({ minimum: 1 }),
    source: text,
    sha256: signature,
  },
  { additionalProperties: false }
);
const requirement = Type.Object(
  {
    owner: text,
    root: text,
    instance: Type.Optional(selection),
    overlay: Type.Optional(signature),
    allowNoMatch: Type.Optional(Type.Array(text, { uniqueItems: true })),
  },
  { additionalProperties: false }
);
const taskName = Type.String({ pattern: "^\\S(?:.*\\S)?$" });
const requiredTarget = Type.Union([
  Type.Object({ project: taskName, target: taskName }, { additionalProperties: false }),
  Type.Object(
    { project: taskName, preset: Type.Literal("diagnostics:effect") },
    { additionalProperties: false }
  ),
]);
const requirements = Type.Object(
  {
    schemaVersion: Type.Literal(1),
    owners: Type.Array(requirement),
    requiredTargets: Type.Optional(Type.Array(requiredTarget)),
  },
  { additionalProperties: false }
);
const validator = new Validator({}, requirements);
export type RequiredOwner = Static<typeof requirement>;
export type RequiredTarget = Static<typeof requiredTarget>;

export function requiredTargetName(row: RequiredTarget): string {
  return "target" in row ? row.target : row.preset;
}

export type RequiredPolicy = Static<typeof requirements>;
export const emptyPolicy: RequiredPolicy = { schemaVersion: 1, owners: [] };

export function readPolicy(contents: string | null): RequiredPolicy {
  if (!contents)
    throw new Error(
      `Restore ${policyFile} from version control or review the initial selection with ${reviewCommand}.`
    );
  let value: unknown;
  try {
    value = JSON.parse(contents);
  } catch {
    throw new Error(`Repair invalid JSON in ${policyFile}.`);
  }
  if (!validator.Check(value))
    throw new Error(
      `Invalid Habitat requirements. Restore ${policyFile} or inspect ${reviewCommand}.`
    );
  const names = new Set<string>();
  for (const row of value.owners) {
    if (names.has(row.owner) || (!row.instance && !row.overlay))
      throw new Error(`Expected one selection for ${row.owner} in ${policyFile}.`);
    if (row.allowNoMatch?.length === 0) delete row.allowNoMatch;
    names.add(row.owner);
  }
  const tasks = new Set<string>();
  for (const row of value.requiredTargets ?? []) {
    const name = requiredTargetName(row);
    const key = JSON.stringify([row.project, name]);
    if (name === "check")
      throw new Error(`${row.project}: check cannot require itself in ${policyFile}.`);
    if (tasks.has(key))
      throw new Error(`${row.project}: keep only one requirement for ${name} in ${policyFile}.`);
    tasks.add(key);
  }
  return value;
}

export function orderedPolicy(
  owners: RequiredOwner[],
  requiredTargets?: RequiredTarget[]
): RequiredPolicy {
  return {
    schemaVersion: 1,
    ...(requiredTargets && { requiredTargets }),
    owners: [...owners].sort((a, b) => (a.owner < b.owner ? -1 : a.owner > b.owner ? 1 : 0)),
  };
}

function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function fileDigest(path: string) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

type Instance = Pick<
  ResolvedCatalog["instances"][number],
  "id" | "ownerProject" | "blueprint" | "blueprintVersion" | "manifestPath"
>;

/** A generated Tree already contains its manifest. Only the selected definition and its
 * admitted runner files come from the installed catalog. Never scan the project for policy. */
export function bindInstance(
  catalog: ResolvedCatalog,
  instance: Instance,
  declaration: string
): RequiredOwner {
  const { ownerProject: owner, manifestPath, id, blueprint, blueprintVersion: version } = instance;
  const source = catalog.blueprints.find(
    (b) => b.definition.id === blueprint && b.definition.version === version
  );
  if (!source || !source.definition.rules.length)
    throw new Error(
      `${owner}: no rules for ${blueprint}@${version}. Restore the selected definition.`
    );
  const { provenance, definition } = source;
  const packed = provenance.kind === "policy-pack";
  const location = packed ? provenance.packageRelativePath : provenance.relativePath;
  const base = packed ? provenance.packageRoot : provenance.authorityRoot;
  const origin = packed ? provenance.packageName : "local";
  const assets = definition.rules.map(({ runner }) => {
    const file = runner.name === "grit" ? runner.pattern : runner.structure;
    return fileDigest(join(base, dirname(location), file));
  });
  const sha256 = digest([
    declaration.replaceAll("\r\n", "\n"),
    origin,
    location,
    definition,
    assets,
  ]);
  return {
    owner,
    root: posix.dirname(manifestPath),
    instance: { id, blueprint, version, source: origin, sha256 },
  };
}

function overlayContent(rule: ResolvedCatalog["compatibility"]["rules"][number]) {
  const { baseline, manifestPath, runner } = rule;
  const asset = runner.name === "grit" ? runner.pattern : runner.structure;
  return [
    manifestPath,
    fileDigest(join(rule.provenance.authorityRoot, manifestPath)),
    asset.relativePath,
    fileDigest(asset.absolutePath),
    baseline.relativePath,
    fileDigest(baseline.absolutePath),
  ];
}

/** Compare membership independently of discovery. A proposal may preserve, but never
 * invent, an owner's exception for a compatibility rule with no matching subjects. */
export function resolvedPolicy(
  root: string,
  catalog: ResolvedCatalog,
  previous: RequiredPolicy
): RequiredPolicy {
  const owners = new Map<string, RequiredOwner>();
  for (const instance of catalog.instances) {
    const { ownerProject: owner, manifestPath } = instance;
    if (owners.has(owner)) throw new Error(`${owner}: expected one manifest per owner.`);
    owners.set(
      owner,
      bindInstance(catalog, instance, readFileSync(join(root, manifestPath), "utf8"))
    );
  }
  for (const [owner, location] of Object.entries(catalog.compatibility.ownerRoots)) {
    const row = owners.get(owner);
    if (row && row.root !== location)
      throw new Error(`${owner}: overlay root ${location} conflicts with ${row.root}.`);
    const rules = catalog.compatibility.rules.filter((r) => r.ownerProject === owner);
    if (!rules.length)
      throw new Error(`${owner}: restore the missing overlay rules for ${location}.`);
    owners.set(owner, {
      ...row,
      owner,
      root: location,
      overlay: digest(rules.map(overlayContent)),
    });
  }
  for (const prior of previous.owners) {
    const row = owners.get(prior.owner);
    if (!row || !prior.allowNoMatch?.length) continue;
    for (const id of prior.allowNoMatch) {
      if (
        !catalog.compatibility.rules.some(
          (r) => r.ownerProject === prior.owner && r.ruleId === id && r.runner.name === "grit"
        )
      )
        throw new Error(
          `${prior.owner}: remove the unknown compatibility exception ${id} from ${policyFile}.`
        );
    }
    row.allowNoMatch = prior.allowNoMatch;
  }
  return orderedPolicy([...owners.values()], previous.requiredTargets);
}

export function comparePolicy(expected: RequiredPolicy, actual: RequiredPolicy): string[] {
  const errors: string[] = [];
  const pending = new Map(actual.owners.map((r) => [r.owner, r]));
  for (const before of expected.owners) {
    const after = pending.get(before.owner);
    pending.delete(before.owner);
    if (isDeepStrictEqual(before, after)) continue;
    const reason = !after
      ? "missing owner"
      : before.root !== after.root
        ? "changed root"
        : !isDeepStrictEqual(before.instance, after.instance)
          ? "changed selection or rule assets"
          : "changed overlay";
    const where =
      before.instance && reason !== "changed overlay"
        ? posix.join(before.root, "habitat.toml")
        : ".habitat/index.json";
    errors.push(`${before.owner}: ${reason}. Check ${where} and any local rule files.`);
  }
  for (const { owner, root } of pending.values())
    errors.push(`${owner}: unreviewed selection at ${root}.`);
  if (errors.length)
    errors.push(
      `Restore the reviewed inputs or inspect the intended change with ${reviewCommand}.`
    );
  return errors;
}
