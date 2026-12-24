// Opt-in CI example. Protect this caller, the approval and the installed package pins independently.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { runWorkspaceCheck } from "@habitat-ai/cli/nx-check";

function candidate() {
  const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
  assert.equal(
    git("status", "--porcelain", "--untracked-files=all"),
    "",
    "Expected a clean candidate"
  );
  return git("rev-parse", "HEAD");
}

const [, , approval, ...extra] = process.argv;
assert(
  approval && extra.length === 0,
  "Supply the approved required-policy.json from a protected source."
);
const revision = candidate();
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
assert.deepEqual(
  read("scripts/habitat/required-policy.json"),
  read(approval),
  "The workspace policy differs from the approved selection."
);
process.exitCode = await runWorkspaceCheck(["--ci", "--skip-nx-cache", "--output-style=static"]);
if (process.exitCode === 0) {
  assert.equal(candidate(), revision);
  console.log("Verified Habitat policy at " + revision);
}
