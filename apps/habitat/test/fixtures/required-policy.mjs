// Consumer CI example. Run with Bun from a clean, locked workspace root.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cli = "./node_modules/.bin/habitat";
const digest = (value) => createHash("sha256").update(value).digest("hex");

function capture() {
  const { NX_TASK_TARGET_PROJECT: owner, POLICY_REPORT_DIR: dir } = process.env;
  assert(owner, "Capture requires an Nx owner task");
  const args = [cli, "check", "--owner", owner];
  if (dir) args.push("--json");
  const run = Bun.spawnSync(args, {
    stdout: "pipe",
    stderr: "inherit",
  });
  process.stdout.write(run.stdout);
  if (run.exitCode !== 0 || run.signalCode) return run.exitCode || 1;
  if (dir) writeFileSync(join(dir, digest(owner)), run.stdout, { flag: "wx" });
  return 0;
}

function output(...cmd) {
  const run = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "inherit" });
  if (run.exitCode !== 0 || run.signalCode)
    throw Error("Failed " + cmd.join(" ") + "\n" + run.stdout.toString());
  return run.stdout.toString().trim();
}

function candidate() {
  assert.equal(
    output("git", "status", "--porcelain", "--untracked-files=all"),
    "",
    "Expected a clean candidate"
  );
  return output("git", "rev-parse", "HEAD");
}

function resolve() {
  const result = JSON.parse(output(cli, "resolve", "--json"));
  assert.equal(result._tag, "Resolved");
  assert.equal(result.catalog.schemaVersion, 3);
  assert.equal(result.catalog.compatibility.schemaVersion, 2);
  return result.catalog;
}

// The reviewed file keeps membership readable. Bind the selected definitions,
// resolved inputs and any local compatibility overlays without copying a rule list.
function requirements({ instances, policyPack, blueprints, applications, compatibility }) {
  const definitions = instances.map(({ id, blueprint, blueprintVersion }) => {
    const matches = blueprints.filter(
      ({ definition: d }) => d.id === blueprint && d.version === blueprintVersion
    );
    assert.equal(matches.length, 1, "Expected one definition for " + id);
    const [source] = matches;
    assert(source.definition.rules.length, "No rules for " + id);
    return source;
  });
  // Hash the actual runner files in place of their machine-specific locations.
  // Project names in ownerRoots are data, even names like "absolutePath".
  const { ownerRoots, ...overlays } = compatibility;
  const bindings = JSON.stringify([definitions, applications, overlays], (key, value) => {
    if (key === "packageRoot" || key === "authorityRoot") return undefined;
    return key === "absolutePath" ? digest(readFileSync(value)) : value;
  });
  const inventory = {
    pack: [policyPack.name, policyPack.version, policyPack.protocolVersion],
    instances,
    ownerRoots,
    bindingSha256: digest(bindings),
  };
  // Check the public resolver projected every selected rule exactly once.
  const keys = applications.map((a) =>
    JSON.stringify([a.ownerProject, a.instanceId, a.ruleId, a.runner.name, a.lane])
  );
  const wanted = instances.flatMap((i, index) =>
    definitions[index].definition.rules.map((r) =>
      JSON.stringify([i.ownerProject, i.id, r.id, r.runner.name, r.lane])
    )
  );
  assert.deepEqual(keys.sort(), wanted.sort());
  return inventory;
}

function verify(catalog, allowNoMatch, dir) {
  const rows = [
    ...catalog.applications,
    ...catalog.compatibility.rules.map((r) => ({ ...r, instanceId: null })),
  ];
  const owners = Map.groupBy(rows, (r) => r.ownerProject);
  const files = new Set(readdirSync(dir));
  const optional = new Set(allowNoMatch.map((pair) => JSON.stringify(pair)));
  assert.equal(optional.size, allowNoMatch.length, "Duplicate no-match exception");
  const key = (r) => JSON.stringify([r.instanceId, r.ruleId]);

  for (const [owner, expected] of owners) {
    assert(files.delete(digest(owner)), "Missing current report for " + owner);
    const report = JSON.parse(readFileSync(join(dir, digest(owner)), "utf8"));
    assert(
      report._tag === "Completed" && report.ok === true && Array.isArray(report.applications),
      "Invalid report for " + owner
    );
    const pending = new Map(expected.map((r) => [key(r), r]));
    assert.equal(pending.size, expected.length, "Duplicate resolved rule for " + owner);
    for (const row of report.applications) {
      const id = owner + " " + key(row);
      const rule = pending.get(key(row));
      assert(rule && pending.delete(key(row)), "Unexpected or duplicate result " + id);
      const locked = rule.instanceId === null;
      assert.deepEqual(
        [row.ownerProject, row.instanceId, row.runner, row.lane, row.locked],
        [owner, rule.instanceId, rule.runner.name, rule.lane, locked]
      );
      const allowed =
        locked && row.runner === "grit" && optional.delete(JSON.stringify([owner, row.ruleId]));
      assert(Array.isArray(row.findings), "Invalid findings for " + id);
      const pass = row.status === "pass" && row.findings.length === 0;
      const advisory =
        row.lane === "advisory" && row.status === "advisory-findings" && row.findings.length > 0;
      const { kind, reason } = row.disposition;
      const skipped =
        allowed && pass && kind === "not-applicable" && reason === "no-matched-acquisition-roots";
      assert(
        (kind === "evaluated" && (pass || advisory)) || skipped,
        "Missing successful evaluation for " + id
      );
    }
    assert(!pending.size, "Missing results for " + owner + " " + [...pending.keys()].join(", "));
  }
  assert.equal(optional.size, 0, "Only known compatibility Grit rules may be optional");
  assert.equal(files.size, 0, "Unexpected owner report");
  return owners.size;
}

function required(file) {
  const revision = candidate();
  const { allowNoMatch, ...approved } = JSON.parse(readFileSync(file, "utf8"));
  const catalog = resolve();
  assert.deepEqual(requirements(catalog), approved);
  const dir = mkdtempSync(join(tmpdir(), "required-policy-"));
  try {
    const run = Bun.spawnSync(
      [
        "./node_modules/.bin/nx",
        "run-many",
        "-t",
        "build,check,test,check:policy",
        "--skipNxCache",
      ],
      { env: { ...process.env, POLICY_REPORT_DIR: dir }, stdout: "inherit", stderr: "inherit" }
    );
    if (run.exitCode !== 0 || run.signalCode) return run.exitCode || 1;
    assert.equal(candidate(), revision);
    const ownerCount = verify(catalog, allowNoMatch, dir);
    console.log("Verified Habitat policy for " + ownerCount + " owners at " + revision);
    return 0;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const [, , mode, file, ...extra] = process.argv;
assert.equal(extra.length, 0);
if (mode === "capture" && !file) process.exitCode = capture();
else if (mode === "require" && file) process.exitCode = required(file);
else if (mode === "propose" && !file) {
  candidate();
  const catalog = resolve();
  const next = requirements(catalog);
  console.log(JSON.stringify({ ...next, allowNoMatch: [] }, null, 2));
} else throw Error("Choose propose, require <approved.json> or capture");
