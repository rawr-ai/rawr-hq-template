import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { readJson, serializeJson, type Tree } from "@nx/devkit";
import { parse, stringify } from "smol-toml";
import { type QualifiedWrite, stageVerifiedWrites } from "../generators/verified-writes.js";
import { readAdoptedPresetPackage } from "../nx/repository-preset.js";
import { bindInstance, policyFile, readPolicy, reviewCommand } from "../nx/required-policy.js";
import { resolveForWorkspace } from "../nx/workspace.js";
import { habitatConsumerBinding } from "../nx-generators.js";
import { cliPackageRoot, installedGeneratorVersions } from "../product-version.js";

const root = "services/greeting";
const owner = "@example/greeting-service";
const targetVersion = 11;
const manifestPath = `${root}/habitat.toml`;
const topic = "plugins/cli/topics/greeting";
const packages = [
  [root, owner],
  [topic, "@example/greeting-topic"],
  ["resources/words", "@example/words"],
  ["apps/greeting", "@example/greeting-app"],
] as const;

function manual(path: string): never {
  throw new Error(
    `The generated greeting differs at ${path}. Keep your edits. Follow “Migrate a service and its consumers to version ${targetVersion}” in the SDK README, align the example package pins and inspect ${reviewCommand} before rerunning the migration.`
  );
}

function selection(blueprintVersion: number) {
  return { id: owner, ownerProject: owner, blueprint: "service", blueprintVersion };
}

function declaration(version: number) {
  return stringify({
    schemaVersion: 1,
    ...selection(version),
    roots: { project: root },
    selections: {},
  });
}

function source(tree: Tree, path: string) {
  return tree.read(path, "utf8") ?? manual(path);
}

// Compare the released generator's exact bytes before replacing source. In particular,
// a customized router must never acquire a wider managed view during an upgrade.
function qualifySource(tree: Tree, version: number, writes: QualifiedWrite[]) {
  function verify(path: string, sha256: string, template?: string) {
    const before = source(tree, path);
    if (createHash("sha256").update(before.replaceAll("\r\n", "\n")).digest("hex") !== sha256)
      manual(path);
    if (template) {
      const contents = readFileSync(join(cliPackageRoot(), "generators/example", template), "utf8");
      writes.push({ path, before, contents });
    }
  }
  verify(
    `${root}/src/client.ts`,
    version === 5
      ? "991e149ae98ff52e3132128f958795425967961179695d32f47c8cf482fc4d1c"
      : "baa942b738e43a62a8181ab53249638879eb5159ef0501cd534a505f0a62913f",
    "service/src/client.ts.template"
  );
  verify(
    `${root}/src/service/router.ts`,
    "04b1f259f8ddfa225abdfd7869d070ce771c9e71756b490536b5024699efba24"
  );
  verify(
    `${root}/src/service/modules/greeting/router.ts`,
    "7f3c1b6b8b5826b45dba20740b719527a732c53ed854ed4c9cac8d079e033f05"
  );
  verify(
    `${root}/src/service/impl.ts`,
    "8da8813d45d00689fdb1134d71146d42a862fdbdae248cf87e628aa08ad8528f"
  );
  verify(
    `${root}/src/service/base.ts`,
    version === 5
      ? "9941b632421ad2bb764a5d7be718ed91c0a8f20aea58b866f3d1568cf1ade1b7"
      : "6e50811fdc88c37bfbbd38dfe6ab178f177c825770bcc747406f401f0b03f47d",
    version === 5 ? "service/src/service/base.ts.template" : undefined
  );
  verify(
    `${topic}/src/services.ts`,
    version === 5
      ? "a4be1156cd81e9d951c5fbd729b405bcb77d3fd0d0794a2f8f0ddd3b6b6e7a3e"
      : "dc360c032d7574bdfbe5d377601af9468f19ffa7337ee76342b38a24280792e0",
    version === 5 ? `files/${topic}/src/services.ts.template` : undefined
  );
}

function qualifyPackages(tree: Tree, version: number, writes: QualifiedWrite[]) {
  const { cliVersion, service } = installedGeneratorVersions();
  const orpc = service["@orpc/contract"];
  const prior =
    version === 5
      ? /^0\.(?:28\.[012]|29\.[01]|3[0-5]\.0|36\.[012]|37\.[01])$/u
      : version === 8
        ? /^0\.3[89]\.[01]$/u
        : /^0\.(?:40\.[01]|41\.0|42\.[01])$/u;
  for (const [directory, name] of packages) {
    const path = `${directory}/package.json`;
    const before = source(tree, path);
    const pkg = readJson(tree, path);
    const deps = pkg.dependencies;
    if (pkg.name !== name || pkg.private !== true || pkg.type !== "module" || !deps) manual(path);
    for (const pin of name === "@example/greeting-app"
      ? ["@habitat-ai/cli", "@habitat-ai/sdk"]
      : ["@habitat-ai/sdk"]) {
      if (deps[pin] !== cliVersion && !prior.test(deps[pin])) manual(path);
      deps[pin] = cliVersion;
    }
    if (name === owner) {
      if (
        !isDeepStrictEqual(pkg.exports, {
          "./client": { types: "./dist/client.d.ts", default: "./dist/client.js" },
        }) ||
        deps["@example/words"] !== "workspace:*" ||
        deps["@orpc/contract"] !== orpc ||
        deps["@orpc/server"] !== orpc ||
        (deps["@orpc/client"] !== orpc && (version === 9 || deps["@orpc/client"] !== undefined))
      )
        manual(path);
      deps["@orpc/client"] = orpc;
    }
    writes.push({ path, before, contents: serializeJson(pkg) });
  }
}

export default async function migrateGreeting(tree: Tree) {
  const path = `${root}/package.json`;
  if (
    !tree.isFile(path) ||
    readJson(tree, path).name !== owner ||
    !readAdoptedPresetPackage(tree, habitatConsumerBinding)
  )
    return;
  const before = source(tree, manifestPath);
  let version;
  try {
    version = parse(before).blueprintVersion;
  } catch {
    manual(manifestPath);
  }
  // A saved plan may replay after the owner has opted in to service@12.
  if (version === targetVersion || version === 12) return;
  // No released generator selected service@10. Preserve any hand-selected views.
  if (
    (version !== 5 && version !== 8 && version !== 9) ||
    before.replaceAll("\r\n", "\n") !== declaration(version)
  )
    manual(manifestPath);

  const contents = declaration(targetVersion);
  const writes: QualifiedWrite[] = [{ path: manifestPath, before, contents }];
  qualifySource(tree, version, writes);
  qualifyPackages(tree, version, writes);
  if (tree.exists(policyFile)) {
    const policyBefore = source(tree, policyFile);
    const policy = readPolicy(policyBefore);
    const row = policy.owners.find((entry) => entry.owner === owner);
    const catalog = await resolveForWorkspace(tree.root);
    const binding = (v: number, text: string) =>
      bindInstance(catalog, { ...selection(v), manifestPath }, text).instance;
    const next = binding(targetVersion, contents);
    if (
      row?.root !== root ||
      row.instance?.source !== "@habitat-ai/sdk" ||
      !isDeepStrictEqual(row.instance, binding(version, before)) ||
      next?.source !== "@habitat-ai/sdk"
    )
      manual(policyFile);
    row.instance = next;
    writes.push({ path: policyFile, before: policyBefore, contents: serializeJson(policy) });
  }
  stageVerifiedWrites(tree, { root: "" }, writes);
  return ["Run bun install to refresh bun.lock after generated package changes."];
}
