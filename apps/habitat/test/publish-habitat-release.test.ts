import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);

const WORKSPACE_ROOT = path.resolve(import.meta.dirname, "../../..");
const RELEASE_SCRIPT = path.join(WORKSPACE_ROOT, "scripts/dev/publish-habitat-release.sh");
const VERSION = "0.9.0";
const TAG = `habitat-cli-v${VERSION}`;
const REF = `refs/tags/${TAG}`;
const REPO = "rawr-ai/rawr-hq-template";
const WORKFLOW = ".github/workflows/publish-habitat.yml";
const COMMIT = "2156f141e4ce5978271a19eba3317f3c1b92700a";
const SLSA_PREDICATE = "https://slsa.dev/provenance/v1";
const PUBLIC_REGISTRY = "https://registry.npmjs.org";
const BUN_PACKUMENT_ACCEPT =
  "application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8, */*";

const sha512Hex = (b: Buffer) => createHash("sha512").update(b).digest("hex");
const sha512Sri = (b: Buffer) => `sha512-${createHash("sha512").update(b).digest("base64")}`;

type Stored = {
  attestations?: { attestations: unknown[] };
  metadata: Record<string, unknown>;
  packumentMetadata?: Record<string, unknown>;
  tarballBytes: Buffer;
};
type StubCall = { args: string[]; hasAuthTokenInNpmrc?: boolean; tool: "gh" | "npm" };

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

describe("publish-habitat-release.sh no-upload rehearsal", () => {
  let scratch = "";
  let stubBinDir = "";
  let callLog = "";
  let forceGhFailFile = "";
  let forceCurlFailFile = "";
  let server: Server;
  let registryOrigin = "";
  let sdkBytes: Buffer = Buffer.alloc(0);
  let cliBytes: Buffer = Buffer.alloc(0);

  const packages = new Map<
    string,
    { distTags: Record<string, string>; versions: Map<string, Stored> }
  >();
  let forceVersionStatus: Partial<Record<"@habitat-ai/sdk" | "@habitat-ai/cli", number>> = {};
  let forcePackument: { body: string; status: number } | undefined;
  let packumentRequests: { accept: string; rawPath: string }[] = [];
  let skipFirstInstallV1PackumentFor: Partial<
    Record<"@habitat-ai/sdk" | "@habitat-ai/cli", number>
  > = {};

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
    extraEnv: Record<string, string | undefined> = {}
  ): Promise<{ status: number; stderr: string; stdout: string }> {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      GITHUB_REF: REF,
      GITHUB_REF_NAME: TAG,
      GITHUB_REPOSITORY: REPO,
      GITHUB_SHA: COMMIT,
      PATH: `${stubBinDir}:${process.env.PATH ?? ""}`,
      ...extraEnv,
    };
    try {
      const res = await execFileAsync("bash", [RELEASE_SCRIPT, ...args], {
        cwd: WORKSPACE_ROOT,
        encoding: "utf8",
        env,
        timeout: 30_000,
      });
      return { status: 0, stderr: res.stderr, stdout: res.stdout };
    } catch (error) {
      const failed = error as { code?: number; stderr?: string; stdout?: string };
      return {
        status: typeof failed.code === "number" ? failed.code : 1,
        stderr: failed.stderr ?? "",
        stdout: failed.stdout ?? "",
      };
    }
  }

  beforeAll(async () => {
    scratch = await mkdtemp(path.join(tmpdir(), "habitat-release-sh-"));
    stubBinDir = path.join(scratch, "bin");
    callLog = path.join(scratch, "calls.jsonl");
    forceGhFailFile = path.join(scratch, "force-gh-fail");
    forceCurlFailFile = path.join(scratch, "force-curl-fail");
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
      if (req.method === "POST" && u.pathname === "/__stub/publish") {
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          const { name, b64 } = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
            b64: string;
            name: "@habitat-ai/sdk" | "@habitat-ai/cli";
          };
          putOnRegistry(name, Buffer.from(b64, "base64"));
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
        const stored = packages.get(decodeURIComponent(tm[1]!))?.versions.get(VERSION);
        res.writeHead(stored ? 200 : 404);
        res.end(stored ? stored.tarballBytes : "");
        return;
      }
      const parts = u.pathname.slice(1).split("/").filter(Boolean);
      const pkgName = decodeURIComponent(parts[0] ?? "");
      if (parts.length === 2) {
        const forced = forceVersionStatus[pkgName as "@habitat-ai/sdk" | "@habitat-ai/cli"];
        if (forced !== undefined) {
          res.writeHead(forced, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: `forced ${forced}` }));
          return;
        }
        const stored = packages.get(pkgName)?.versions.get(decodeURIComponent(parts[1]!));
        res.writeHead(stored ? 200 : 404, { "content-type": "application/json" });
        res.end(JSON.stringify(stored ? stored.metadata : { error: "version not found" }));
        return;
      }
      if (parts.length === 1) {
        const accept = String(req.headers.accept ?? "");
        packumentRequests.push({ accept, rawPath: req.url ?? "" });
        if (forcePackument) {
          res.writeHead(forcePackument.status, { "content-type": "text/html" });
          res.end(forcePackument.body);
          return;
        }
        const entry = packages.get(pkgName);
        if (!entry) {
          res.writeHead(404, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "Not found" }));
          return;
        }
        const isInstallV1 = accept.includes("application/vnd.npm.install-v1+json");
        const remainingLag =
          skipFirstInstallV1PackumentFor[pkgName as "@habitat-ai/sdk" | "@habitat-ai/cli"] ?? 0;
        const versions: Record<string, unknown> = {};
        if (isInstallV1 && remainingLag > 0) {
          skipFirstInstallV1PackumentFor[pkgName as "@habitat-ai/sdk" | "@habitat-ai/cli"] =
            remainingLag - 1;
        } else {
          for (const [ver, data] of entry.versions) {
            const source = data.packumentMetadata ?? data.metadata;
            if (isInstallV1) {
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
              versions[ver] = source;
            }
          }
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ "dist-tags": entry.distTags, name: pkgName, versions }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    registryOrigin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const realCurl = execFileSync("which", ["curl"], { encoding: "utf8" }).trim();
    // PATH-only curl stub redirects only https://registry.npmjs.org/* to loopback; rejects any other host.
    // Supports a counter file to simulate real curl transport failure (prints "000" and exits 28).
    await writeFile(
      path.join(stubBinDir, "curl"),
      `#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
const failFile = ${JSON.stringify(forceCurlFailFile)};
const urlArg = process.argv.slice(2).find((a) => /^https?:\\/\\//i.test(a)) ?? "";
if (existsSync(failFile)) {
  const spec = JSON.parse(readFileSync(failFile, "utf8"));
  if (!spec.match || urlArg.includes(spec.match)) {
    if (spec.remaining > 1) {
      writeFileSync(failFile, JSON.stringify({ ...spec, remaining: spec.remaining - 1 }));
    } else {
      rmSync(failFile, { force: true });
    }
    process.stdout.write("000");
    process.stderr.write("curl: (28) simulated transport timeout\\n");
    process.exit(28);
  }
}
const args = process.argv.slice(2).map((a) => {
  if (/^https?:\\/\\//i.test(a)) {
    if (!a.startsWith(${JSON.stringify(`${PUBLIC_REGISTRY}/`)})) {
      process.stderr.write("Blocked non-registry URL: " + a + "\\n");
      process.exit(99);
    }
    return ${JSON.stringify(registryOrigin)} + a.slice(${PUBLIC_REGISTRY.length});
  }
  return a;
});
const res = spawnSync(${JSON.stringify(realCurl)}, args, { stdio: "inherit" });
process.exit(res.status ?? 1);
`
    );
    await writeFile(path.join(stubBinDir, "sleep"), "#!/bin/sh\nexit 0\n");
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
    for (const bin of ["curl", "sleep", "npm", "gh"]) {
      await chmod(path.join(stubBinDir, bin), 0o755);
    }
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(scratch, { force: true, recursive: true });
  });

  beforeEach(async () => {
    packages.clear();
    forceVersionStatus = {};
    forcePackument = undefined;
    packumentRequests = [];
    skipFirstInstallV1PackumentFor = {};
    await rm(callLog, { force: true });
    await rm(forceGhFailFile, { force: true });
    await rm(forceCurlFailFile, { force: true });
  });

  it("verifies handoff, publishes SDK then CLI, skips identical rerun with moved latest, and retries partial publish", async () => {
    const { dir, manifestSha } = await writeHandoff();
    const ghOut = path.join(scratch, "gh-out.txt");
    const v = await runScript(["verify-handoff", dir], { GITHUB_OUTPUT: ghOut });
    expect(v.status, v.stderr).toBe(0);
    expect(await readFile(ghOut, "utf8")).toContain(`manifest_sha512=${manifestSha}`);

    // Simulate abbreviated install-v1 packument cache lag AND a post-upload curl transport timeout (000) on attestations.
    // Visibility polling must retry without re-uploading either package.
    skipFirstInstallV1PackumentFor = { "@habitat-ai/sdk": 1 };
    await writeFile(
      forceCurlFailFile,
      JSON.stringify({ match: "/-/npm/v1/attestations/", remaining: 1 })
    );
    const first = await runScript(["publish", dir, manifestSha]);
    expect(first.status, first.stderr).toBe(0);
    expect(first.stdout).toContain("@habitat-ai/sdk@0.9.0: published");
    expect(first.stdout).toContain("@habitat-ai/cli@0.9.0: published");
    const installV1Reqs = packumentRequests.filter((r) => r.accept === BUN_PACKUMENT_ACCEPT);
    expect(installV1Reqs.length).toBeGreaterThanOrEqual(3);
    expect(installV1Reqs.map((r) => r.rawPath)).toEqual(
      expect.arrayContaining(["/@habitat-ai%2fsdk", "/@habitat-ai%2fcli"])
    );
    expect(
      installV1Reqs.every(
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
    packages.get("@habitat-ai/sdk")!.distTags.latest = "0.9.1";
    packages.get("@habitat-ai/cli")!.distTags.latest = "0.9.1";
    await rm(callLog, { force: true });

    const rerun = await runScript(["publish", dir, manifestSha]);
    expect(rerun.status, rerun.stderr).toBe(0);
    expect(rerun.stdout).toContain("@habitat-ai/sdk@0.9.0: reused");
    expect(rerun.stdout).toContain("@habitat-ai/cli@0.9.0: reused");
    expect((await readCalls()).filter((c) => c.tool === "npm")).toHaveLength(0);

    // Partial retry: only SDK exists -> publish only CLI.
    packages.delete("@habitat-ai/cli");
    await rm(callLog, { force: true });
    const partial = await runScript(["publish", dir, manifestSha]);
    expect(partial.status, partial.stderr).toBe(0);
    const partialNpm = (await readCalls()).filter((c) => c.tool === "npm");
    expect(partialNpm).toHaveLength(1);
    expect(path.basename(partialNpm[0]!.args[1]!)).toBe(`habitat-ai-cli-${VERSION}.tgz`);
  });

  it("fails before any stub publish on stale, swapped, damaged, extra, missing, symlink, or auth shortcuts", async () => {
    const badDigest = await writeHandoff();
    expect((await runScript(["publish", badDigest.dir, "0".repeat(128)])).status).not.toBe(0);

    const staleCommit = await writeHandoff(sdkBytes, cliBytes, "a".repeat(40));
    expect(
      (await runScript(["publish", staleCommit.dir, staleCommit.manifestSha])).status
    ).not.toBe(0);

    const badTag = await writeHandoff();
    expect(
      (
        await runScript(["publish", badTag.dir, badTag.manifestSha], {
          GITHUB_REF_NAME: "habitat-cli-v0.8.1",
        })
      ).status
    ).not.toBe(0);

    const extra = await writeHandoff();
    await writeFile(path.join(extra.dir, "extra.txt"), "x");
    expect((await runScript(["publish", extra.dir, extra.manifestSha])).status).not.toBe(0);

    const missing = await writeHandoff();
    await rm(path.join(missing.dir, `habitat-ai-cli-${VERSION}.tgz`));
    expect((await runScript(["publish", missing.dir, missing.manifestSha])).status).not.toBe(0);

    const linked = await writeHandoff();
    const ext = path.join(scratch, "ext.tgz");
    await writeFile(ext, cliBytes);
    await rm(path.join(linked.dir, `habitat-ai-cli-${VERSION}.tgz`));
    await symlink(ext, path.join(linked.dir, `habitat-ai-cli-${VERSION}.tgz`));
    expect((await runScript(["publish", linked.dir, linked.manifestSha])).status).not.toBe(0);

    const damaged = await writeHandoff();
    const corrupt = Buffer.from(sdkBytes);
    corrupt[corrupt.length - 1]! ^= 0xff;
    await writeFile(path.join(damaged.dir, `habitat-ai-sdk-${VERSION}.tgz`), corrupt);
    expect((await runScript(["publish", damaged.dir, damaged.manifestSha])).status).not.toBe(0);

    const swapped = await writeHandoff(cliBytes, sdkBytes);
    expect((await runScript(["publish", swapped.dir, swapped.manifestSha])).status).not.toBe(0);

    const withAuth = await writeHandoff();
    expect(
      (
        await runScript(["publish", withAuth.dir, withAuth.manifestSha], {
          NODE_AUTH_TOKEN: "secret",
        })
      ).status
    ).not.toBe(0);

    expect((await readCalls()).filter((c) => c.tool === "npm")).toHaveLength(0);
  });

  it("fails before any stub publish on unsafe or ambiguous registry states, including gh exit 1 with a well-formed subject", async () => {
    const { dir, manifestSha } = await writeHandoff();

    // Preflight curl transport failure (000 sentinel) MUST fail closed with 0 stub publishes.
    await writeFile(forceCurlFailFile, JSON.stringify({ remaining: 1 }));
    const netFail = await runScript(["publish", dir, manifestSha]);
    expect(netFail.status).not.toBe(0);
    expect(netFail.stderr).toContain("HTTP 000");
    await rm(forceCurlFailFile, { force: true });

    forceVersionStatus = { "@habitat-ai/sdk": 500 };
    expect((await runScript(["publish", dir, manifestSha])).status).not.toBe(0);
    forceVersionStatus = {};

    forcePackument = { body: "<html>404</html>", status: 404 };
    expect((await runScript(["publish", dir, manifestSha])).status).not.toBe(0);
    forcePackument = undefined;

    putOnRegistry("@habitat-ai/cli", cliBytes);
    expect((await runScript(["publish", dir, manifestSha])).status).not.toBe(0);
    packages.clear();

    const badBytes = Buffer.from(sdkBytes);
    badBytes[0]! ^= 0x01;
    putOnRegistry("@habitat-ai/sdk", sdkBytes, { servedBytes: badBytes });
    expect((await runScript(["publish", dir, manifestSha])).status).not.toBe(0);
    packages.clear();

    putOnRegistry("@habitat-ai/sdk", sdkBytes);
    putOnRegistry("@habitat-ai/cli", cliBytes, { metadata: { bin: { habitat: "bin/wrong.js" } } });
    expect((await runScript(["publish", dir, manifestSha])).status).not.toBe(0);
    packages.clear();

    // Well-formed matching subject + gh attestation verify exiting 1 MUST fail closed (errexit regression check).
    putOnRegistry("@habitat-ai/sdk", sdkBytes);
    await writeFile(forceGhFailFile, "1");
    expect((await runScript(["publish", dir, manifestSha])).status).not.toBe(0);
    await rm(forceGhFailFile, { force: true });
    packages.clear();

    putOnRegistry("@habitat-ai/sdk", sdkBytes, {
      attestations: makeAttestations("@habitat-ai/sdk", sha512Hex(sdkBytes), {
        commit: "f".repeat(40),
      }),
    });
    expect((await runScript(["publish", dir, manifestSha])).status).not.toBe(0);
    packages.clear();

    putOnRegistry("@habitat-ai/sdk", sdkBytes);
    putOnRegistry("@habitat-ai/cli", cliBytes, {
      attestations: makeAttestations("@habitat-ai/cli", sha512Hex(cliBytes), {
        subjectName: `pkg:npm/%40habitat-ai/sdk@${VERSION}`,
      }),
    });
    expect((await runScript(["publish", dir, manifestSha])).status).not.toBe(0);
    packages.clear();

    // Same SRI in packument but different dist.tarball origin MUST fail closed.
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
    expect((await runScript(["publish", dir, manifestSha])).status).not.toBe(0);

    expect((await readCalls()).filter((c) => c.tool === "npm")).toHaveLength(0);
  });

  it("handles >100KB archive entry listings without SIGPIPE false accepts or false rejects", async () => {
    // 1. Valid large CLI archive where package/bin/run.js appears early -> must pass verify-handoff.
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
    const okRes = await runScript(["verify-handoff", validLarge.dir]);
    expect(okRes.status, okRes.stderr).toBe(0);

    // 2. Large archive with an early disallowed non-package/ entry -> must fail verify-handoff.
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
    const badRes = await runScript(["verify-handoff", evilHandoff.dir]);
    expect(badRes.status).not.toBe(0);
    expect(badRes.stderr).toContain("Disallowed archive entry path");
  });
});
