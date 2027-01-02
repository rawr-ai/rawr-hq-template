import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readWorkspaceReleaseVersion } from "./support/release-candidate.js";

const execFileAsync = promisify(execFile);

const WORKSPACE_ROOT = path.resolve(import.meta.dirname, "../../..");
const RELEASE_SCRIPT = path.join(WORKSPACE_ROOT, "scripts/dev/publish-habitat-release.sh");

const VERSION = readWorkspaceReleaseVersion(WORKSPACE_ROOT);
const OTHER_VERSION = `${VERSION}-other`;
const TAG = `habitat-cli-v${VERSION}`;
const REF = `refs/tags/${TAG}`;
const REPO = "rawr-ai/rawr-hq-template";
const WORKFLOW = ".github/workflows/publish-habitat.yml";
const COMMIT = "2156f141e4ce5978271a19eba3317f3c1b92700a";
const SLSA_PREDICATE = "https://slsa.dev/provenance/v1";
const RELEASE_STAGES = ["submit-sdk", "verify-sdk", "submit-cli", "verify-cli"] as const;
const PUBLIC_REGISTRY = "https://registry.npmjs.org";
const BUN_PACKUMENT_ACCEPT =
  "application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8, */*";

// Scoped limits for shell/stub integration tests; child deadline stays well below test budget so teardown never races.
const INTEGRATION_TEST_TIMEOUT_MS = 15_000;
const CHILD_TIMEOUT_MS = 8_000;
const RETRY_EXHAUSTION_TEST_TIMEOUT_MS = 30_000;
const RETRY_EXHAUSTION_CHILD_TIMEOUT_MS = 20_000;

const sha512Hex = (b: Buffer) => createHash("sha512").update(b).digest("hex");
const sha512Sri = (b: Buffer) => `sha512-${createHash("sha512").update(b).digest("base64")}`;

type Stored = {
  attestations?: { attestations: unknown[] };
  fullPackumentMetadata?: Record<string, unknown>;
  metadata: Record<string, unknown>;
  packumentMetadata?: Record<string, unknown>;
  tarballBytes: Buffer;
};
type StubCall = { args: string[]; hasAuthTokenInNpmrc?: boolean; tool: "gh" | "npm" | "sleep" };

function makeAttestations(
  name: "@habitat-ai/sdk" | "@habitat-ai/cli",
  digestHex: string,
  overrides: Partial<{ commit: string; ref: string; repo: string; subjectName: string }> = {}
) {
  const unscoped = name.slice("@habitat-ai/".length);
  const statement = {
    _type: "https://in-toto.io/Statement/v1",
    predicate: {
      buildDefinition: {
        externalParameters: {
          workflow: {
            path: WORKFLOW,
            ref: overrides.ref ?? REF,
            repository: `https://github.com/${overrides.repo ?? REPO}`,
          },
        },
        resolvedDependencies: [
          {
            digest: { gitCommit: overrides.commit ?? COMMIT },
            uri: `git+https://github.com/${overrides.repo ?? REPO}@${overrides.ref ?? REF}`,
          },
        ],
      },
    },
    predicateType: SLSA_PREDICATE,
    subject: [
      {
        digest: { sha512: digestHex },
        name: overrides.subjectName ?? `pkg:npm/%40habitat-ai/${unscoped}@${VERSION}`,
      },
    ],
  };
  return {
    attestations: [
      {
        bundle: {
          dsseEnvelope: {
            payload: Buffer.from(JSON.stringify(statement), "utf8").toString("base64"),
          },
        },
        predicateType: SLSA_PREDICATE,
      },
    ],
  };
}

async function packFixture(
  root: string,
  pkgJson: Record<string, unknown>,
  extra: Record<string, string> = {}
): Promise<Buffer> {
  const stage = await mkdtemp(path.join(root, "tar-"));
  const pkgDir = path.join(stage, "package");
  await mkdir(pkgDir, { recursive: true });
  await writeFile(path.join(pkgDir, "package.json"), `${JSON.stringify(pkgJson, null, 2)}\n`);
  for (const [rel, content] of Object.entries(extra)) {
    const abs = path.join(pkgDir, rel);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, content, "utf8");
  }
  const tgz = path.join(stage, "out.tgz");
  execFileSync("tar", ["-czf", tgz, "-C", stage, "package"]);
  return readFile(tgz);
}

it("pins the CLI and SDK guide commands to the release pair", async () => {
  const readGuide = (file: string) => readFile(path.join(WORKSPACE_ROOT, file), "utf8");
  const cliGuide = await readGuide("apps/habitat/README.md");
  const adopt = await readGuide("docs/product/cli/adopt-workspace.md");
  const upgrade = await readGuide("docs/product/cli/upgrade-workspace.md");
  const checks = await readGuide("docs/product/cli/require-checks.md");
  const cli = `@habitat-ai/cli@${VERSION}`;
  const sdk = `@habitat-ai/sdk@${VERSION}`;

  const presets = Array.from(cliGuide.matchAll(/^[ \t]*--preset=(\S+)/gmu), ([, pin]) => pin);
  expect(presets).toEqual([cli, cli]);
  expect(adopt.match(/^bunx nx add .*$/gmu)).toEqual([`bunx nx add ${cli} --no-interactive`]);
  expect(upgrade.match(/^NX_USE_LOCAL=true bunx nx migrate @habitat-ai\/cli\S*/gmu)).toEqual([
    `NX_USE_LOCAL=true bunx nx migrate ${cli}`,
  ]);
  expect(upgrade.match(/^bun update --recursive --exact @habitat-ai\/cli.*$/gmu)).toEqual([
    `bun update --recursive --exact ${cli} ${sdk} --lockfile-only`,
  ]);
  expect(checks.match(/^bun add (?:--dev )?--exact @habitat-ai\/.*$/gmu)).toEqual([
    `bun add --dev --exact ${cli}`,
    `bun add --exact ${sdk}`,
  ]);
  for (const file of [
    "packages/core/sdk/README.md",
    "docs/product/sdk/http-services.md",
    "docs/product/sdk/local-triggers.md",
    "docs/product/sdk/mcp.md",
  ]) {
    const guide = await readGuide(file);
    expect(guide.match(/^bun add --exact @habitat-ai\/sdk\S*/gmu), file).toEqual([
      `bun add --exact ${sdk}`,
    ]);
  }
});

it("keeps each accepted upload outside retries of its read-only verifier", async () => {
  const workflow = await readFile(path.join(WORKSPACE_ROOT, WORKFLOW));
  const jobs = JSON.parse(
    execFileSync("bun", ["-p", "JSON.stringify(Bun.YAML.parse(await Bun.stdin.text()).jobs)"], {
      encoding: "utf8",
      input: workflow,
    })
  );
  for (const [index, stage] of RELEASE_STAGES.entries()) {
    const job = jobs[stage];
    expect(job.needs).toEqual(
      index === 0 ? "acceptance" : ["acceptance", RELEASE_STAGES[index - 1]]
    );
    expect(job.permissions).toEqual(
      stage.startsWith("submit-") ? { contents: "read", "id-token": "write" } : { contents: "read" }
    );
    expect(job.if).toBe(
      "github.event_name == 'push' && startsWith(github.ref, 'refs/tags/habitat-cli-v')"
    );
    expect(job.steps).toContainEqual(
      expect.objectContaining({
        with: expect.objectContaining({ name: "${{ needs.acceptance.outputs.artifact_name }}" }),
      })
    );
    expect(job.steps.at(-1)).toMatchObject({
      env: { EXPECTED_MANIFEST_SHA512: "${{ needs.acceptance.outputs.manifest_sha512 }}" },
      run: expect.stringContaining('bash scripts/dev/publish-habitat-release.sh "${GITHUB_JOB}"'),
    });
  }
  const consumer = jobs["registry-acceptance"];
  expect(consumer.needs).toBe("verify-cli");
  expect(consumer.permissions).toEqual({ contents: "read" });
  expect(consumer.if).toContain("needs.verify-cli.result == 'success'");
  expect(consumer.if).toContain("github.event_name == 'workflow_dispatch'");
});

describe("publish-habitat-release.sh no-upload rehearsal", () => {
  let scratch = "";
  let stubBinDir = "";
  let callLog = "";
  let forceGhFailFile = "";
  let disconnectOnce: string | undefined;
  let server: Server | undefined;
  let registryOrigin = "";
  let sdkBytes: Buffer = Buffer.alloc(0);
  let cliBytes: Buffer = Buffer.alloc(0);

  const inFlightCommands = new Set<Promise<unknown>>();

  const packages = new Map<
    string,
    { distTags: Record<string, string>; versions: Map<string, Stored> }
  >();
  let forceVersionStatus: Partial<Record<"@habitat-ai/sdk" | "@habitat-ai/cli", number>> = {};
  let forcePackument: { body: string; status: number } | undefined;
  let packumentRequests: { accept: string; rawPath: string; status: number }[] = [];
  let versionRequests: { accept: string; rawPath: string; status: number }[] = [];
  let servedUploadBytes: Buffer | undefined;
  let skipFirstTarballFor: Partial<Record<"@habitat-ai/sdk" | "@habitat-ai/cli", number>> = {};
  let skipFirstVersionFor: Partial<Record<"@habitat-ai/sdk" | "@habitat-ai/cli", number>> = {};
  let skipFirstInstallV1PackumentFor: Partial<
    Record<"@habitat-ai/sdk" | "@habitat-ai/cli", number>
  > = {};
  let skipFirstFullPackumentFor: Partial<Record<"@habitat-ai/sdk" | "@habitat-ai/cli", number>> =
    {};

  async function readCalls(): Promise<StubCall[]> {
    const raw = await readFile(callLog, "utf8").catch(() => "");
    return raw
      .split("\n")
      .filter((l) => l.trim().length > 0)
      .map((l) => JSON.parse(l) as StubCall);
  }

  function putOnRegistry(
    name: "@habitat-ai/sdk" | "@habitat-ai/cli",
    bytes: Buffer,
    overrides: Partial<{
      attestations: { attestations: unknown[] };
      fullPackumentMetadata: Record<string, unknown>;
      metadata: Record<string, unknown>;
      packumentMetadata: Record<string, unknown>;
      servedBytes: Buffer;
    }> = {}
  ) {
    const unscoped = name.slice("@habitat-ai/".length);
    const encoded = encodeURIComponent(name);
    const baseMeta: Record<string, unknown> = {
      ...(name === "@habitat-ai/cli"
        ? { bin: { habitat: "bin/run.js" }, dependencies: { "@habitat-ai/sdk": VERSION } }
        : {}),
      dist: {
        attestations: { url: `${PUBLIC_REGISTRY}/-/npm/v1/attestations/${encoded}@${VERSION}` },
        integrity: sha512Sri(bytes),
        tarball: `${PUBLIC_REGISTRY}/${encoded}/-/${unscoped}-${VERSION}.tgz`,
      },
      name,
      version: VERSION,
      ...overrides.metadata,
    };
    const entry = packages.get(name) ?? { distTags: { latest: VERSION }, versions: new Map() };
    entry.versions.set(VERSION, {
      attestations: overrides.attestations ?? makeAttestations(name, sha512Hex(bytes)),
      fullPackumentMetadata: overrides.fullPackumentMetadata
        ? { ...baseMeta, ...overrides.fullPackumentMetadata }
        : undefined,
      metadata: baseMeta,
      packumentMetadata: overrides.packumentMetadata
        ? { ...baseMeta, ...overrides.packumentMetadata }
        : undefined,
      tarballBytes: overrides.servedBytes ?? bytes,
    });
    packages.set(name, entry);
  }

  async function writeHandoff(
    sdk = sdkBytes,
    cli = cliBytes,
    commit = COMMIT
  ): Promise<{ dir: string; manifestSha: string }> {
    const dir = await mkdtemp(path.join(scratch, "handoff-"));
    const sdkFile = `habitat-ai-sdk-${VERSION}.tgz`;
    const cliFile = `habitat-ai-cli-${VERSION}.tgz`;
    await writeFile(path.join(dir, sdkFile), sdk);
    await writeFile(path.join(dir, cliFile), cli);
    const manifest = {
      commit,
      packages: [
        {
          filename: sdkFile,
          integrity: sha512Sri(sdk),
          name: "@habitat-ai/sdk",
          sha512Hex: sha512Hex(sdk),
          size: sdk.length,
          version: VERSION,
        },
        {
          filename: cliFile,
          integrity: sha512Sri(cli),
          name: "@habitat-ai/cli",
          sha512Hex: sha512Hex(cli),
          size: cli.length,
          version: VERSION,
        },
      ],
      schemaVersion: 1,
      version: VERSION,
    };
    const bytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    await writeFile(path.join(dir, "release-manifest.json"), bytes);
    return { dir, manifestSha: sha512Hex(bytes) };
  }

  async function runScript(
    args: string[],
    options: Readonly<{
      extraEnv?: Record<string, string | undefined>;
      signal?: AbortSignal;
      timeoutMs?: number;
    }> = {}
  ): Promise<{ status: number; stderr: string; stdout: string }> {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      BASH_ENV: path.join(stubBinDir, "clock.bash"),
      GITHUB_REF: REF,
      GITHUB_REF_NAME: TAG,
      GITHUB_REPOSITORY: REPO,
      GITHUB_SHA: COMMIT,
      PATH: `${stubBinDir}:${process.env.PATH ?? ""}`,
      ...options.extraEnv,
    };
    const execution = execFileAsync("bash", [RELEASE_SCRIPT, ...args], {
      cwd: WORKSPACE_ROOT,
      encoding: "utf8",
      env,
      killSignal: "SIGKILL",
      signal: options.signal,
      timeout: options.timeoutMs ?? CHILD_TIMEOUT_MS,
    });
    const tracked = execution.then(
      () => undefined,
      () => undefined
    );
    inFlightCommands.add(tracked);
    try {
      const res = await execution;
      return { status: 0, stderr: res.stderr, stdout: res.stdout };
    } catch (error) {
      const failed = error as {
        code?: number | string;
        killed?: boolean;
        message?: string;
        signal?: NodeJS.Signals | null;
        stderr?: string;
        stdout?: string;
      };
      if (failed.killed || failed.signal || typeof failed.code !== "number") {
        throw new Error(
          `Fixture runScript(${args.join(" ")}) failed abnormally (code=${String(failed.code)}, signal=${String(failed.signal)}, killed=${String(failed.killed)}): ${failed.message ?? String(error)}\nstdout:\n${failed.stdout ?? ""}\nstderr:\n${failed.stderr ?? ""}`
        );
      }
      return {
        status: failed.code,
        stderr: failed.stderr ?? "",
        stdout: failed.stdout ?? "",
      };
    } finally {
      inFlightCommands.delete(tracked);
    }
  }

  async function runRelease(
    dir: string,
    manifestSha: string,
    options: Parameters<typeof runScript>[1],
    startAt: (typeof RELEASE_STAGES)[number] = "submit-sdk"
  ) {
    let stdout = "";
    let stderr = "";
    for (const stage of RELEASE_STAGES.slice(RELEASE_STAGES.indexOf(startAt))) {
      const result = await runScript([stage, dir, manifestSha], options);
      stdout += result.stdout;
      stderr += result.stderr;
      if (result.status !== 0) return { failedStage: stage, status: result.status, stderr, stdout };
    }
    return { status: 0, stderr, stdout };
  }

  beforeAll(async () => {
    scratch = await mkdtemp(path.join(tmpdir(), "habitat-release-sh-"));
    stubBinDir = path.join(scratch, "bin");
    callLog = path.join(scratch, "calls.jsonl");
    forceGhFailFile = path.join(scratch, "force-gh-fail");
    await mkdir(stubBinDir, { recursive: true });

    sdkBytes = await packFixture(scratch, {
      name: "@habitat-ai/sdk",
      private: false,
      publishConfig: { access: "public" },
      version: VERSION,
    });
    cliBytes = await packFixture(
      scratch,
      {
        bin: { habitat: "./bin/run.js" },
        dependencies: { "@habitat-ai/sdk": VERSION },
        name: "@habitat-ai/cli",
        private: false,
        publishConfig: { access: "public" },
        version: VERSION,
      },
      { "bin/run.js": "#!/usr/bin/env node\n" }
    );

    server = createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      if (req.method === "GET" && disconnectOnce && u.pathname.startsWith(disconnectOnce)) {
        disconnectOnce = undefined;
        res.destroy();
        return;
      }
      if (req.method === "POST" && u.pathname === "/__stub/publish") {
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          const { name, b64 } = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
            b64: string;
            name: "@habitat-ai/sdk" | "@habitat-ai/cli";
          };
          putOnRegistry(
            name,
            Buffer.from(b64, "base64"),
            servedUploadBytes ? { servedBytes: servedUploadBytes } : {}
          );
          res.writeHead(200, { "content-type": "application/json" });
          res.end("{}");
        });
        return;
      }
      if (u.pathname.startsWith("/-/npm/v1/attestations/")) {
        const spec = decodeURIComponent(u.pathname.slice("/-/npm/v1/attestations/".length));
        const stored = packages.get(spec.slice(0, spec.lastIndexOf("@")))?.versions.get(VERSION);
        res.writeHead(stored?.attestations ? 200 : 404, { "content-type": "application/json" });
        res.end(JSON.stringify(stored?.attestations ?? { error: "Not found" }));
        return;
      }
      const tm = /^\/([^/]+)\/-\/[^/]+\.tgz$/u.exec(u.pathname);
      if (tm) {
        const name = decodeURIComponent(tm[1]!) as "@habitat-ai/sdk" | "@habitat-ai/cli";
        const stored = packages.get(name)?.versions.get(VERSION);
        const remaining = skipFirstTarballFor[name] ?? 0;
        if (stored && remaining > 0) {
          skipFirstTarballFor[name] = remaining - 1;
          res.writeHead(404);
          res.end();
          return;
        }
        res.writeHead(stored ? 200 : 404);
        res.end(stored ? stored.tarballBytes : "");
        return;
      }
      const parts = u.pathname.slice(1).split("/").filter(Boolean);
      const pkgName = decodeURIComponent(parts[0] ?? "");
      if (parts.length === 2) {
        const accept = String(req.headers.accept ?? "");
        const rawPath = req.url ?? "";
        const forced = forceVersionStatus[pkgName as "@habitat-ai/sdk" | "@habitat-ai/cli"];
        if (forced !== undefined) {
          versionRequests.push({ accept, rawPath, status: forced });
          res.writeHead(forced, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: `forced ${forced}` }));
          return;
        }
        const stored = packages.get(pkgName)?.versions.get(decodeURIComponent(parts[1]!));
        const remainingVersionLag =
          skipFirstVersionFor[pkgName as "@habitat-ai/sdk" | "@habitat-ai/cli"] ?? 0;
        if (stored && remainingVersionLag > 0) {
          skipFirstVersionFor[pkgName as "@habitat-ai/sdk" | "@habitat-ai/cli"] =
            remainingVersionLag - 1;
          versionRequests.push({ accept, rawPath, status: 404 });
          res.writeHead(404, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "version not found" }));
          return;
        }
        const status = stored ? 200 : 404;
        versionRequests.push({ accept, rawPath, status });
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(stored ? stored.metadata : { error: "version not found" }));
        return;
      }
      if (parts.length === 1) {
        const accept = String(req.headers.accept ?? "");
        const rawPath = req.url ?? "";
        if (forcePackument) {
          packumentRequests.push({ accept, rawPath, status: forcePackument.status });
          res.writeHead(forcePackument.status, { "content-type": "text/html" });
          res.end(forcePackument.body);
          return;
        }
        const entry = packages.get(pkgName);
        if (!entry) {
          packumentRequests.push({ accept, rawPath, status: 404 });
          res.writeHead(404, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "Not found" }));
          return;
        }
        const isInstallV1 = accept.includes("application/vnd.npm.install-v1+json");
        const remainingInstallV1Lag =
          skipFirstInstallV1PackumentFor[pkgName as "@habitat-ai/sdk" | "@habitat-ai/cli"] ?? 0;
        const remainingFullLag =
          skipFirstFullPackumentFor[pkgName as "@habitat-ai/sdk" | "@habitat-ai/cli"] ?? 0;
        const versions: Record<string, unknown> = {};
        if (isInstallV1 && remainingInstallV1Lag > 0) {
          skipFirstInstallV1PackumentFor[pkgName as "@habitat-ai/sdk" | "@habitat-ai/cli"] =
            remainingInstallV1Lag - 1;
        } else if (!isInstallV1 && remainingFullLag > 0) {
          skipFirstFullPackumentFor[pkgName as "@habitat-ai/sdk" | "@habitat-ai/cli"] =
            remainingFullLag - 1;
        } else {
          for (const [ver, data] of entry.versions) {
            if (isInstallV1) {
              const source = data.packumentMetadata ?? data.metadata;
              const dist = source.dist as Record<string, unknown>;
              // Abbreviated install-v1 (corgi) keeps name/version/bin/dependencies/dist.{integrity,tarball} and omits dist.attestations.
              versions[ver] = {
                ...(source.bin !== undefined ? { bin: source.bin } : {}),
                ...(source.dependencies !== undefined ? { dependencies: source.dependencies } : {}),
                dist: { integrity: dist.integrity, tarball: dist.tarball },
                name: source.name,
                version: source.version,
              };
            } else {
              versions[ver] = data.fullPackumentMetadata ?? data.packumentMetadata ?? data.metadata;
            }
          }
        }
        packumentRequests.push({ accept, rawPath, status: 200 });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ "dist-tags": entry.distTags, name: pkgName, versions }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", () => resolve()));
    registryOrigin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const realCurl = execFileSync("which", ["curl"], { encoding: "utf8" }).trim();
    // Use curl directly against the loopback registry. A new Node process per
    // read can exhaust the test deadline before the simulated lag clears.
    await writeFile(
      path.join(stubBinDir, "curl"),
      `#!/usr/bin/env bash
args=()
for arg in "$@"; do
  case "$arg" in
    ${PUBLIC_REGISTRY}/*) arg="${registryOrigin}\${arg#${PUBLIC_REGISTRY}}" ;;
    *://*) echo "Blocked non-registry URL: $arg" >&2; exit 99 ;;
  esac
  args+=("$arg")
done
exec ${JSON.stringify(realCurl)} -q --noproxy "*" --proto "=http" "\${args[@]}"
`
    );
    await writeFile(
      // Advance the verifier's clock in that shell. Child stubs keep real time.
      path.join(stubBinDir, "clock.bash"),
      `unset BASH_ENV SECONDS
sleep() {
  printf '{"tool":"sleep","args":["%s"]}\\n' "$1" >> ${JSON.stringify(callLog)}
  SECONDS=$((SECONDS + $1 + \${TEST_OVERSLEEP_SECONDS:-0}))
}
`
    );
    await writeFile(
      path.join(stubBinDir, "npm"),
      `#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
const args = process.argv.slice(2);
const npmrc = process.env.NPM_CONFIG_USERCONFIG ? readFileSync(process.env.NPM_CONFIG_USERCONFIG, "utf8") : "";
appendFileSync(${JSON.stringify(callLog)}, JSON.stringify({ tool: "npm", args, hasAuthTokenInNpmrc: /_authToken/i.test(npmrc) }) + "\\n");
if (args[0] !== "publish") process.exit(2);
const pkg = JSON.parse(execFileSync("tar", ["-xOzf", args[1], "package/package.json"], { encoding: "utf8" }));
const res = await fetch(${JSON.stringify(`${registryOrigin}/__stub/publish`)}, {
  method: "POST",
  body: JSON.stringify({ name: pkg.name, b64: readFileSync(args[1]).toString("base64") }),
});
if (!res.ok) process.exit(1);
`
    );
    await writeFile(
      path.join(stubBinDir, "gh"),
      `#!/usr/bin/env node
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(callLog)}, JSON.stringify({ tool: "gh", args }) + "\\n");
if (existsSync(${JSON.stringify(forceGhFailFile)})) {
  process.stderr.write("forced gh verification failure\\n");
  process.exit(1);
}
const flag = (k) => args[args.indexOf(k) + 1];
const bundle = JSON.parse(readFileSync(flag("--bundle"), "utf8"));
const stmt = JSON.parse(Buffer.from(bundle.dsseEnvelope.payload, "base64").toString("utf8"));
const wf = stmt.predicate.buildDefinition.externalParameters.workflow;
const dep = stmt.predicate.buildDefinition.resolvedDependencies[0];
const ok =
  args[0] === "attestation" && args[1] === "verify" &&
  flag("--digest-alg") === "sha512" &&
  stmt.subject[0].digest.sha512 === createHash("sha512").update(readFileSync(args[2])).digest("hex") &&
  wf.repository === "https://github.com/" + flag("--repo") &&
  flag("--repo") + "/" + wf.path === flag("--signer-workflow") &&
  wf.ref === flag("--source-ref") &&
  dep.digest.gitCommit === flag("--source-digest");
if (!ok) process.exit(1);
`
    );
    for (const bin of ["curl", "npm", "gh"]) {
      await chmod(path.join(stubBinDir, bin), 0o755);
    }
  }, INTEGRATION_TEST_TIMEOUT_MS);

  afterAll(async () => {
    try {
      await Promise.all([...inFlightCommands]);
      if (server) {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server!.close(() => resolve()));
        server = undefined;
      }
    } finally {
      if (scratch) {
        await rm(scratch, { force: true, recursive: true });
      }
    }
  }, INTEGRATION_TEST_TIMEOUT_MS);

  beforeEach(async () => {
    packages.clear();
    forceVersionStatus = {};
    forcePackument = undefined;
    packumentRequests = [];
    versionRequests = [];
    servedUploadBytes = undefined;
    skipFirstTarballFor = {};
    skipFirstVersionFor = {};
    skipFirstInstallV1PackumentFor = {};
    skipFirstFullPackumentFor = {};
    await rm(callLog, { force: true });
    await rm(forceGhFailFile, { force: true });
    disconnectOnce = undefined;
  });

  it(
    "verifies handoff, publishes SDK then CLI with install-v1/full-packument lag and 000 retry, and skips identical rerun with moved latest",
    async ({ signal }) => {
      const { dir, manifestSha } = await writeHandoff();
      const ghOut = path.join(scratch, "gh-out.txt");
      const v = await runScript(["verify-handoff", dir], {
        extraEnv: { GITHUB_OUTPUT: ghOut },
        signal,
      });
      expect(v.status, v.stderr).toBe(0);
      expect(await readFile(ghOut, "utf8")).toContain(`manifest_sha512=${manifestSha}`);

      // Simulate abbreviated install-v1 lag on SDK, stale full application/json packument on CLI
      // while its version doc and abbreviated metadata are current, and a curl 000 gap on attestations.
      // Visibility polling must retry without re-uploading either package.
      skipFirstInstallV1PackumentFor = { "@habitat-ai/sdk": 1 };
      skipFirstFullPackumentFor = { "@habitat-ai/cli": 1 };
      disconnectOnce = "/-/npm/v1/attestations/";
      const first = await runRelease(dir, manifestSha, { signal });
      expect(first.status, first.stderr).toBe(0);
      expect(first.stderr).toContain("attestations endpoint returned HTTP 000.");
      expect(first.stdout).toContain(`@habitat-ai/sdk@${VERSION}: verified`);
      expect(first.stdout).toContain(`@habitat-ai/cli@${VERSION}: verified`);
      expect(
        packumentRequests.every(
          (r) => r.rawPath === "/@habitat-ai%2fsdk" || r.rawPath === "/@habitat-ai%2fcli"
        )
      ).toBe(true);
      expect(packumentRequests.filter((r) => r.status === 404)).toEqual(
        expect.arrayContaining([
          { accept: "application/json", rawPath: "/@habitat-ai%2fsdk", status: 404 },
          { accept: BUN_PACKUMENT_ACCEPT, rawPath: "/@habitat-ai%2fsdk", status: 404 },
          { accept: "application/json", rawPath: "/@habitat-ai%2fcli", status: 404 },
          { accept: BUN_PACKUMENT_ACCEPT, rawPath: "/@habitat-ai%2fcli", status: 404 },
        ])
      );
      const installV1Reqs = packumentRequests.filter(
        (r) => r.accept === BUN_PACKUMENT_ACCEPT && r.status === 200
      );
      expect(installV1Reqs.length).toBeGreaterThanOrEqual(4);
      expect(installV1Reqs.map((r) => r.rawPath)).toEqual(
        expect.arrayContaining(["/@habitat-ai%2fsdk", "/@habitat-ai%2fcli"])
      );
      expect(
        installV1Reqs.every(
          (r) => r.rawPath === "/@habitat-ai%2fsdk" || r.rawPath === "/@habitat-ai%2fcli"
        )
      ).toBe(true);
      const fullPackReqs = packumentRequests.filter(
        (r) => r.accept === "application/json" && r.status === 200
      );
      expect(fullPackReqs.length).toBeGreaterThanOrEqual(3);
      expect(fullPackReqs.map((r) => r.rawPath)).toEqual(
        expect.arrayContaining(["/@habitat-ai%2fsdk", "/@habitat-ai%2fcli"])
      );
      expect(
        fullPackReqs.every(
          (r) => r.rawPath === "/@habitat-ai%2fsdk" || r.rawPath === "/@habitat-ai%2fcli"
        )
      ).toBe(true);

      const npmCalls = (await readCalls()).filter((c) => c.tool === "npm");
      expect(npmCalls).toHaveLength(2);
      expect(npmCalls.map((c) => path.basename(c.args[1]!))).toEqual([
        `habitat-ai-sdk-${VERSION}.tgz`,
        `habitat-ai-cli-${VERSION}.tgz`,
      ]);
      for (const c of npmCalls) {
        expect(c.args).toEqual(
          expect.arrayContaining([
            "publish",
            "--provenance",
            "--access",
            "public",
            "--ignore-scripts",
            `--registry=${PUBLIC_REGISTRY}`,
          ])
        );
        expect(c.hasAuthTokenInNpmrc).toBe(false);
      }

      // Move unrelated dist-tags.latest; identical rerun must record 0 npm publishes.
      packages.get("@habitat-ai/sdk")!.distTags.latest = OTHER_VERSION;
      packages.get("@habitat-ai/cli")!.distTags.latest = OTHER_VERSION;
      await rm(callLog, { force: true });

      const rerun = await runRelease(dir, manifestSha, { signal });
      expect(rerun.status, rerun.stderr).toBe(0);
      expect(rerun.stdout).toContain(`@habitat-ai/sdk@${VERSION}: already present`);
      expect(rerun.stdout).toContain(`@habitat-ai/cli@${VERSION}: already present`);
      expect((await readCalls()).filter((c) => c.tool === "npm")).toHaveLength(0);
    },
    INTEGRATION_TEST_TIMEOUT_MS
  );

  it(
    "reuses verified prior SDK and publishes only absent CLI on partial retry",
    async ({ signal }) => {
      const { dir, manifestSha } = await writeHandoff();
      putOnRegistry("@habitat-ai/sdk", sdkBytes);

      const partial = await runRelease(dir, manifestSha, { signal });
      expect(partial.status, partial.stderr).toBe(0);
      expect(partial.stdout).toContain(`@habitat-ai/sdk@${VERSION}: already present`);
      expect(partial.stdout).toContain(`@habitat-ai/cli@${VERSION}: verified`);

      const partialNpm = (await readCalls()).filter((c) => c.tool === "npm");
      expect(partialNpm).toHaveLength(1);
      expect(path.basename(partialNpm[0]!.args[1]!)).toBe(`habitat-ai-cli-${VERSION}.tgz`);

      expect(
        packumentRequests.every(
          (r) => r.rawPath === "/@habitat-ai%2fsdk" || r.rawPath === "/@habitat-ai%2fcli"
        )
      ).toBe(true);
      const installV1Reqs = packumentRequests.filter(
        (r) => r.accept === BUN_PACKUMENT_ACCEPT && r.status === 200
      );
      expect(installV1Reqs.map((r) => r.rawPath)).toEqual(
        expect.arrayContaining(["/@habitat-ai%2fsdk", "/@habitat-ai%2fcli"])
      );
      expect(
        installV1Reqs.every(
          (r) => r.rawPath === "/@habitat-ai%2fsdk" || r.rawPath === "/@habitat-ai%2fcli"
        )
      ).toBe(true);
      const fullPackReqs = packumentRequests.filter(
        (r) => r.accept === "application/json" && r.status === 200
      );
      expect(fullPackReqs.map((r) => r.rawPath)).toEqual(
        expect.arrayContaining(["/@habitat-ai%2fsdk", "/@habitat-ai%2fcli"])
      );
      expect(
        fullPackReqs.every(
          (r) => r.rawPath === "/@habitat-ai%2fsdk" || r.rawPath === "/@habitat-ai%2fcli"
        )
      ).toBe(true);
    },
    INTEGRATION_TEST_TIMEOUT_MS
  );

  it(
    "retries post-upload version-document lag without repeating upload",
    async ({ signal }) => {
      const { dir, manifestSha } = await writeHandoff();
      skipFirstVersionFor = { "@habitat-ai/sdk": 2, "@habitat-ai/cli": 1 };

      const res = await runRelease(dir, manifestSha, { signal });
      expect(res.status, res.stderr).toBe(0);
      expect(res.stdout).toContain(`@habitat-ai/sdk@${VERSION}: verified`);
      expect(res.stdout).toContain(`@habitat-ai/cli@${VERSION}: verified`);

      const npmCalls = (await readCalls()).filter((c) => c.tool === "npm");
      expect(npmCalls).toHaveLength(2);
      expect(npmCalls.map((c) => path.basename(c.args[1]!))).toEqual([
        `habitat-ai-sdk-${VERSION}.tgz`,
        `habitat-ai-cli-${VERSION}.tgz`,
      ]);
      expect(
        versionRequests.filter(
          (r) => r.rawPath === `/%40habitat-ai%2Fsdk/${VERSION}` && r.status === 404
        )
      ).toHaveLength(3);
      expect(
        versionRequests.filter(
          (r) => r.rawPath === `/%40habitat-ai%2Fcli/${VERSION}` && r.status === 404
        )
      ).toHaveLength(3); // Initial probe, refresh after SDK verification, then visibility lag.
      expect(
        packumentRequests.some(
          (r) =>
            r.accept === "application/json" &&
            r.rawPath === "/@habitat-ai%2fsdk" &&
            r.status === 200
        )
      ).toBe(true);
      expect(
        packumentRequests.some(
          (r) =>
            r.accept === "application/json" &&
            r.rawPath === "/@habitat-ai%2fcli" &&
            r.status === 200
        )
      ).toBe(true);
    },
    INTEGRATION_TEST_TIMEOUT_MS
  );

  it(
    "waits through version and tarball lag on each package and verifies the SDK before CLI upload",
    async ({ signal }) => {
      const { dir, manifestSha } = await writeHandoff();
      // 0.49.0 still returned 404 on read 25. Exercise that delay independently on both packages.
      const versionMisses = 25;
      const tarballMisses = 1;
      const waitsPerPackage = versionMisses + tarballMisses;
      skipFirstVersionFor = { "@habitat-ai/sdk": versionMisses, "@habitat-ai/cli": versionMisses };
      skipFirstTarballFor = { "@habitat-ai/sdk": tarballMisses, "@habitat-ai/cli": tarballMisses };
      const result = await runRelease(dir, manifestSha, {
        signal,
        timeoutMs: RETRY_EXHAUSTION_CHILD_TIMEOUT_MS,
      });
      expect(result.status, result.stderr).toBe(0);

      const calls = await readCalls();
      const waits = Array<string>(waitsPerPackage).fill("sleep");
      expect(calls.map((call) => call.tool)).toEqual([
        "npm",
        ...waits,
        "gh",
        "npm",
        ...waits,
        "gh",
      ]);
      expect(calls.filter((c) => c.tool === "sleep").map((c) => c.args[0])).toEqual(
        Array<string>(2 * waitsPerPackage).fill("30")
      );
      expect(calls.filter((c) => c.tool === "npm").map((c) => path.basename(c.args[1]!))).toEqual([
        `habitat-ai-sdk-${VERSION}.tgz`,
        `habitat-ai-cli-${VERSION}.tgz`,
      ]);
      for (const name of ["sdk", "cli"]) {
        const id = `@habitat-ai/${name}@${VERSION}`;
        expect(result.stderr).toContain(
          [
            `${id}: version endpoint returned HTTP 404.`,
            "720s waiting for verification.",
            `${id}: tarball returned HTTP 404.`,
            "750s waiting for verification.",
          ].join("\n")
        );
        expect(result.stdout).toContain(`${id}: verified`);
      }
    },
    RETRY_EXHAUSTION_TEST_TIMEOUT_MS
  );

  it(
    "verifies and reuses a CLI that becomes visible while waiting for the SDK",
    async ({ signal }) => {
      const { dir, manifestSha } = await writeHandoff();
      putOnRegistry("@habitat-ai/cli", cliBytes);
      skipFirstVersionFor = { "@habitat-ai/cli": 1, "@habitat-ai/sdk": 1 };
      skipFirstFullPackumentFor = { "@habitat-ai/cli": 1 };
      skipFirstInstallV1PackumentFor = { "@habitat-ai/cli": 1 };

      const result = await runRelease(dir, manifestSha, { signal });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain(`@habitat-ai/cli@${VERSION}: already present`);
      expect((await readCalls()).map((call) => call.tool)).toEqual(["npm", "sleep", "gh", "gh"]);
    },
    INTEGRATION_TEST_TIMEOUT_MS
  );

  it.for(["sdk", "cli"] as const)(
    "resumes %s verification while the registry still reports complete absence",
    { timeout: INTEGRATION_TEST_TIMEOUT_MS },
    async (member, { signal }) => {
      const { dir, manifestSha } = await writeHandoff();
      const name = `@habitat-ai/${member}` as const;
      const stage = `verify-${member}` as const;
      // Both reads wake beyond the deadline. Even a fresh probe would see three absences.
      skipFirstVersionFor[name] = Number.POSITIVE_INFINITY;
      skipFirstFullPackumentFor[name] = Number.POSITIVE_INFINITY;
      skipFirstInstallV1PackumentFor[name] = Number.POSITIVE_INFINITY;
      const options = { extraEnv: { TEST_OVERSLEEP_SECONDS: "1620" }, signal };
      const first = await runRelease(dir, manifestSha, options);
      expect(first.failedStage, first.stderr).toBe(stage);
      expect(first.stdout).toContain(`${name}@${VERSION}: upload acknowledged`);
      expect(first.stdout).not.toContain(`${name}@${VERSION}: verified`);
      const retry = await runRelease(dir, manifestSha, options, stage);
      expect(retry.failedStage, retry.stderr).toBe(stage);
      expect(retry.stderr).toContain(`Timed out verifying ${name}@${VERSION}.`);
      const prior = member === "sdk" ? [] : ["npm", "gh"];
      expect((await readCalls()).map((c) => c.tool)).toEqual([...prior, "npm", "sleep", "sleep"]);

      skipFirstVersionFor = {};
      skipFirstFullPackumentFor = {};
      skipFirstInstallV1PackumentFor = {};
      const resumed = await runRelease(dir, manifestSha, { signal }, stage);
      expect(resumed.status, resumed.stderr).toBe(0);
      expect(resumed.stdout).toContain(`${name}@${VERSION}: verified`);
      const calls = await readCalls();
      expect(calls.filter((c) => c.tool !== "sleep").map((c) => c.tool)).toEqual([
        "npm",
        "gh",
        "npm",
        "gh",
      ]);
      expect(calls.filter((c) => c.tool === "npm").map((c) => path.basename(c.args[1]!))).toEqual([
        `habitat-ai-sdk-${VERSION}.tgz`,
        `habitat-ai-cli-${VERSION}.tgz`,
      ]);
    }
  );

  it(
    "stops immediately when a delayed SDK tarball serves different bytes",
    async ({ signal }) => {
      const { dir, manifestSha } = await writeHandoff();
      skipFirstTarballFor = { "@habitat-ai/sdk": 1 };
      servedUploadBytes = Buffer.from("different archive");
      const result = await runRelease(dir, manifestSha, { signal });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("served tarball bytes diverged from accepted archive");
      expect(result.stdout).not.toContain(": verified");
      expect((await readCalls()).map((c) => c.tool)).toEqual(["npm", "sleep"]);
    },
    INTEGRATION_TEST_TIMEOUT_MS
  );

  it(
    "fails without published receipt or repeated upload when visibility retries exhaust",
    async ({ signal }) => {
      const { dir, manifestSha } = await writeHandoff();
      // Keep version doc and abbreviated install-v1 current while full application/json packument stays stale.
      skipFirstFullPackumentFor = { "@habitat-ai/sdk": Number.POSITIVE_INFINITY };

      const res = await runRelease(dir, manifestSha, {
        extraEnv: { TEST_OVERSLEEP_SECONDS: "1620" },
        signal,
        timeoutMs: RETRY_EXHAUSTION_CHILD_TIMEOUT_MS,
      });
      expect(res.status).not.toBe(0);
      expect(res.stdout).not.toContain(": verified");
      expect(res.stderr).toContain(`Timed out verifying @habitat-ai/sdk@${VERSION}.`);
      expect(res.stderr).toContain("Re-run failed jobs");

      const npmCalls = (await readCalls()).filter((c) => c.tool === "npm");
      expect(npmCalls).toHaveLength(1);
      expect(path.basename(npmCalls[0]!.args[1]!)).toBe(`habitat-ai-sdk-${VERSION}.tgz`);
      expect(
        packumentRequests.filter(
          (r) =>
            r.accept === "application/json" &&
            r.rawPath === "/@habitat-ai%2fsdk" &&
            r.status === 200
        )
      ).toHaveLength(1);
      expect(res.stderr).toContain("version absent from full packument");
      expect((await readCalls()).filter((c) => c.tool === "sleep")).toHaveLength(1);

      // Once the signed SDK becomes visible, the same handoff verifies and reuses it.
      skipFirstFullPackumentFor = {};
      await rm(callLog, { force: true });
      const resumed = await runRelease(dir, manifestSha, { signal });
      expect(resumed.status, resumed.stderr).toBe(0);
      expect(resumed.stdout).toContain(`@habitat-ai/sdk@${VERSION}: already present`);
      const calls = await readCalls();
      expect(calls.map((c) => c.tool)).toEqual(["gh", "npm", "gh"]);
      expect(path.basename(calls[1]!.args[1]!)).toBe(`habitat-ai-cli-${VERSION}.tgz`);
    },
    RETRY_EXHAUSTION_TEST_TIMEOUT_MS
  );

  it(
    "refuses before any stub publish when registry holds authentic bytes and attestations A against different accepted handoff B",
    async ({ signal }) => {
      const sdkBytesB = await packFixture(
        scratch,
        {
          name: "@habitat-ai/sdk",
          private: false,
          publishConfig: { access: "public" },
          version: VERSION,
        },
        { "dist/index.js": "export const variant = 'B';\n" }
      );
      const cliBytesB = await packFixture(
        scratch,
        {
          bin: { habitat: "./bin/run.js" },
          dependencies: { "@habitat-ai/sdk": VERSION },
          name: "@habitat-ai/cli",
          private: false,
          publishConfig: { access: "public" },
          version: VERSION,
        },
        { "bin/run.js": "#!/usr/bin/env node\n// variant B\n" }
      );

      const handoffSdkB = await writeHandoff(sdkBytesB, cliBytes);
      expect((await runScript(["verify-handoff", handoffSdkB.dir], { signal })).status).toBe(0);
      const handoffCliB = await writeHandoff(sdkBytes, cliBytesB);
      expect((await runScript(["verify-handoff", handoffCliB.dir], { signal })).status).toBe(0);

      putOnRegistry("@habitat-ai/sdk", sdkBytes);
      putOnRegistry("@habitat-ai/cli", cliBytes);

      const sdkMismatch = await runRelease(handoffSdkB.dir, handoffSdkB.manifestSha, {
        signal,
      });
      expect(sdkMismatch.status).not.toBe(0);
      expect(sdkMismatch.stderr).toContain("dist.integrity mismatch");

      const cliMismatch = await runRelease(handoffCliB.dir, handoffCliB.manifestSha, {
        signal,
      });
      expect(cliMismatch.status).not.toBe(0);
      expect(cliMismatch.stderr).toContain("dist.integrity mismatch");

      expect((await readCalls()).filter((c) => c.tool === "npm")).toHaveLength(0);
    },
    INTEGRATION_TEST_TIMEOUT_MS
  );

  it("fails before any stub publish on stale, swapped, damaged, extra, missing, symlink, or auth shortcuts", async ({
    signal,
  }) => {
    const badDigest = await writeHandoff();
    expect((await runRelease(badDigest.dir, "0".repeat(128), { signal })).status).not.toBe(0);

    const staleCommit = await writeHandoff(sdkBytes, cliBytes, "a".repeat(40));
    expect(
      (await runRelease(staleCommit.dir, staleCommit.manifestSha, { signal })).status
    ).not.toBe(0);

    const badTag = await writeHandoff();
    expect(
      (
        await runRelease(badTag.dir, badTag.manifestSha, {
          extraEnv: { GITHUB_REF_NAME: `habitat-cli-v${OTHER_VERSION}` },
          signal,
        })
      ).status
    ).not.toBe(0);

    const extra = await writeHandoff();
    await writeFile(path.join(extra.dir, "extra.txt"), "x");
    expect((await runRelease(extra.dir, extra.manifestSha, { signal })).status).not.toBe(0);

    const missing = await writeHandoff();
    await rm(path.join(missing.dir, `habitat-ai-cli-${VERSION}.tgz`));
    expect((await runRelease(missing.dir, missing.manifestSha, { signal })).status).not.toBe(0);

    const linked = await writeHandoff();
    const ext = path.join(scratch, "ext.tgz");
    await writeFile(ext, cliBytes);
    await rm(path.join(linked.dir, `habitat-ai-cli-${VERSION}.tgz`));
    await symlink(ext, path.join(linked.dir, `habitat-ai-cli-${VERSION}.tgz`));
    expect((await runRelease(linked.dir, linked.manifestSha, { signal })).status).not.toBe(0);

    const damaged = await writeHandoff();
    const corrupt = Buffer.from(sdkBytes);
    corrupt[corrupt.length - 1]! ^= 0xff;
    await writeFile(path.join(damaged.dir, `habitat-ai-sdk-${VERSION}.tgz`), corrupt);
    expect((await runRelease(damaged.dir, damaged.manifestSha, { signal })).status).not.toBe(0);

    const swapped = await writeHandoff(cliBytes, sdkBytes);
    expect((await runRelease(swapped.dir, swapped.manifestSha, { signal })).status).not.toBe(0);

    const withAuth = await writeHandoff();
    expect(
      (
        await runRelease(withAuth.dir, withAuth.manifestSha, {
          extraEnv: { NODE_AUTH_TOKEN: "secret" },
          signal,
        })
      ).status
    ).not.toBe(0);

    expect((await readCalls()).filter((c) => c.tool === "npm")).toHaveLength(0);
  });

  it(
    "refuses before any stub publish on preflight transport failure (HTTP 000), HTTP 500, and non-JSON HTML 404",
    async ({ signal }) => {
      const { dir, manifestSha } = await writeHandoff();

      // Preflight curl transport failure (000 sentinel) MUST fail closed with 0 stub publishes.
      disconnectOnce = "/";
      const netFail = await runRelease(dir, manifestSha, { signal });
      expect(netFail.status).not.toBe(0);
      expect(netFail.stderr).toContain("HTTP 000");

      forceVersionStatus = { "@habitat-ai/sdk": 500 };
      expect((await runRelease(dir, manifestSha, { signal })).status).not.toBe(0);
      forceVersionStatus = {};

      forcePackument = { body: "<html>404</html>", status: 404 };
      expect((await runRelease(dir, manifestSha, { signal })).status).not.toBe(0);

      expect((await readCalls()).filter((c) => c.tool === "npm")).toHaveLength(0);
    },
    INTEGRATION_TEST_TIMEOUT_MS
  );

  it(
    "refuses before any stub publish when preflight version returns 404 and full packument is stale while abbreviated packument lists the version",
    async ({ signal }) => {
      const { dir, manifestSha } = await writeHandoff();
      putOnRegistry("@habitat-ai/sdk", sdkBytes);
      // Exact version doc returns 404 and full packument is stale, while abbreviated packument already lists VERSION.
      skipFirstVersionFor = { "@habitat-ai/sdk": 1 };
      skipFirstFullPackumentFor = { "@habitat-ai/sdk": 1 };

      const res = await runRelease(dir, manifestSha, { signal });
      expect(res.status).not.toBe(0);
      expect(res.stderr).toContain("ambiguous registry absence (abbreviated packument HTTP 200)");
      expect(versionRequests).toContainEqual({
        accept: "application/json",
        rawPath: `/%40habitat-ai%2Fsdk/${VERSION}`,
        status: 404,
      });
      expect(packumentRequests).toEqual([
        { accept: "application/json", rawPath: "/@habitat-ai%2fsdk", status: 200 },
        { accept: BUN_PACKUMENT_ACCEPT, rawPath: "/@habitat-ai%2fsdk", status: 200 },
      ]);
      expect((await readCalls()).filter((c) => c.tool === "npm")).toHaveLength(0);
    },
    INTEGRATION_TEST_TIMEOUT_MS
  );

  it(
    "refuses before any stub publish on inverted CLI-present/SDK-absent state, divergent served bytes, and CLI bin mismatch",
    async ({ signal }) => {
      const { dir, manifestSha } = await writeHandoff();

      putOnRegistry("@habitat-ai/cli", cliBytes);
      expect((await runRelease(dir, manifestSha, { signal })).status).not.toBe(0);
      packages.clear();

      const badBytes = Buffer.from(sdkBytes);
      badBytes[0]! ^= 0x01;
      putOnRegistry("@habitat-ai/sdk", sdkBytes, { servedBytes: badBytes });
      expect((await runRelease(dir, manifestSha, { signal })).status).not.toBe(0);
      packages.clear();

      putOnRegistry("@habitat-ai/sdk", sdkBytes);
      putOnRegistry("@habitat-ai/cli", cliBytes, {
        metadata: { bin: { habitat: "bin/wrong.js" } },
      });
      expect((await runRelease(dir, manifestSha, { signal })).status).not.toBe(0);

      expect((await readCalls()).filter((c) => c.tool === "npm")).toHaveLength(0);
    },
    INTEGRATION_TEST_TIMEOUT_MS
  );

  it(
    "refuses before any stub publish when gh attestation verify fails (including well-formed subject) or provenance claims disagree",
    async ({ signal }) => {
      const { dir, manifestSha } = await writeHandoff();

      // Well-formed matching subject + gh attestation verify exiting 1 MUST fail closed (errexit regression check).
      putOnRegistry("@habitat-ai/sdk", sdkBytes);
      await writeFile(forceGhFailFile, "1");
      expect((await runRelease(dir, manifestSha, { signal })).status).not.toBe(0);
      await rm(forceGhFailFile, { force: true });
      packages.clear();

      putOnRegistry("@habitat-ai/sdk", sdkBytes, {
        attestations: makeAttestations("@habitat-ai/sdk", sha512Hex(sdkBytes), {
          commit: "f".repeat(40),
        }),
      });
      expect((await runRelease(dir, manifestSha, { signal })).status).not.toBe(0);
      packages.clear();

      putOnRegistry("@habitat-ai/sdk", sdkBytes);
      putOnRegistry("@habitat-ai/cli", cliBytes, {
        attestations: makeAttestations("@habitat-ai/cli", sha512Hex(cliBytes), {
          subjectName: `pkg:npm/%40habitat-ai/sdk@${VERSION}`,
        }),
      });
      expect((await runRelease(dir, manifestSha, { signal })).status).not.toBe(0);

      expect((await readCalls()).filter((c) => c.tool === "npm")).toHaveLength(0);
    },
    INTEGRATION_TEST_TIMEOUT_MS
  );

  it(
    "refuses before any stub publish when abbreviated or full packument dist.tarball origin diverges despite matching SRI",
    async ({ signal }) => {
      const { dir, manifestSha } = await writeHandoff();

      putOnRegistry("@habitat-ai/sdk", sdkBytes, {
        packumentMetadata: {
          dist: {
            attestations: {
              url: `${PUBLIC_REGISTRY}/-/npm/v1/attestations/%40habitat-ai%2Fsdk@${VERSION}`,
            },
            integrity: sha512Sri(sdkBytes),
            tarball: `https://evil.example/%40habitat-ai%2Fsdk/-/sdk-${VERSION}.tgz`,
          },
        },
      });
      const abbrFail = await runRelease(dir, manifestSha, { signal });
      expect(abbrFail.status).not.toBe(0);
      expect(abbrFail.stderr).toContain("abbreviated packument dist.integrity or dist.tarball");
      expect(
        packumentRequests.some(
          (r) =>
            r.accept === BUN_PACKUMENT_ACCEPT &&
            r.rawPath === "/@habitat-ai%2fsdk" &&
            r.status === 200
        )
      ).toBe(true);

      packages.clear();
      packumentRequests = [];
      putOnRegistry("@habitat-ai/sdk", sdkBytes, {
        fullPackumentMetadata: {
          dist: {
            attestations: {
              url: `${PUBLIC_REGISTRY}/-/npm/v1/attestations/%40habitat-ai%2Fsdk@${VERSION}`,
            },
            integrity: sha512Sri(sdkBytes),
            tarball: `https://evil.example/%40habitat-ai%2Fsdk/-/sdk-${VERSION}.tgz`,
          },
        },
      });
      const fullFail = await runRelease(dir, manifestSha, { signal });
      expect(fullFail.status).not.toBe(0);
      expect(fullFail.stderr).toContain("full packument dist.integrity or dist.tarball");
      expect(
        packumentRequests.some(
          (r) =>
            r.accept === "application/json" &&
            r.rawPath === "/@habitat-ai%2fsdk" &&
            r.status === 200
        )
      ).toBe(true);
      expect((await readCalls()).filter((c) => c.tool === "npm")).toHaveLength(0);
    },
    INTEGRATION_TEST_TIMEOUT_MS
  );

  it(
    "accepts >100KB valid CLI archive listing without SIGPIPE false reject",
    async ({ signal }) => {
      const largeCliExtra: Record<string, string> = { "bin/run.js": "#!/usr/bin/env node\n" };
      for (let i = 0; i < 1600; i += 1) {
        largeCliExtra[`dist/chunk-${String(i).padStart(4, "0")}-${"x".repeat(55)}.js`] =
          "export {};\n";
      }
      const largeCliBytes = await packFixture(
        scratch,
        {
          bin: { habitat: "./bin/run.js" },
          dependencies: { "@habitat-ai/sdk": VERSION },
          name: "@habitat-ai/cli",
          private: false,
          publishConfig: { access: "public" },
          version: VERSION,
        },
        largeCliExtra
      );
      const validLarge = await writeHandoff(sdkBytes, largeCliBytes);
      const okRes = await runScript(["verify-handoff", validLarge.dir], { signal });
      expect(okRes.status, okRes.stderr).toBe(0);
    },
    INTEGRATION_TEST_TIMEOUT_MS
  );

  it(
    "rejects >100KB archive listing with an early disallowed entry without SIGPIPE false accept",
    async ({ signal }) => {
      const evilStage = await mkdtemp(path.join(scratch, "evil-tar-"));
      await mkdir(path.join(evilStage, "evil"), { recursive: true });
      await mkdir(path.join(evilStage, "package/dist"), { recursive: true });
      await writeFile(path.join(evilStage, "evil/early.txt"), "bad\n");
      await writeFile(
        path.join(evilStage, "package/package.json"),
        `${JSON.stringify({ name: "@habitat-ai/sdk", private: false, publishConfig: { access: "public" }, version: VERSION })}\n`
      );
      for (let i = 0; i < 1600; i += 1) {
        await writeFile(
          path.join(
            evilStage,
            `package/dist/file-${String(i).padStart(4, "0")}-${"y".repeat(55)}.js`
          ),
          "export {};\n"
        );
      }
      const evilTgz = path.join(evilStage, "evil.tgz");
      execFileSync("tar", ["-czf", evilTgz, "-C", evilStage, "evil", "package"]);
      const evilSdkBytes = await readFile(evilTgz);
      const evilHandoff = await writeHandoff(evilSdkBytes, cliBytes);
      const badRes = await runScript(["verify-handoff", evilHandoff.dir], { signal });
      expect(badRes.status).not.toBe(0);
      expect(badRes.stderr).toContain("Disallowed archive entry path");
    },
    INTEGRATION_TEST_TIMEOUT_MS
  );
});
