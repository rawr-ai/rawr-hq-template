import { execFileSync } from "node:child_process";
import { mkdir, readFile, symlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "vitest";
import { createAgentPluginNativeFixture } from "./agent-plugin-native-fixture.js";
import { runAgentPluginCommand } from "./agent-plugin-telemetry-matrix.js";

/** Exercise the installed CLI, selected local profile, real provider and ledgers, not a source import. */
export async function verifyInstalledAntigravity(input: {
  cliRoot: string;
  root: string;
  signal: AbortSignal;
}) {
  const git = process.env.HABITAT_ACCEPTANCE_GIT_BIN ?? "/usr/bin/git";
  const agy = process.env.HABITAT_ACCEPTANCE_AGY_BIN;
  const fixture = await createAgentPluginNativeFixture(
    input.root,
    { git, ...(agy && { agy }) },
    input.signal
  );
  const home = join(fixture.disposableRoot, "antigravity");
  const config = join(home, ".gemini/config");
  await mkdir(config, { recursive: true });
  if (!agy) {
    // The offline double only implements the native wire boundary; the CLI stages the actual bundle.
    const double = await readFile(new URL("./installed-agy-double.mjs", import.meta.url), "utf8");
    await writeFile(join(fixture.root, "bin/agy"), `#!${process.execPath}\n${double}`, {
      mode: 0o700,
    });
  }
  const run = async (args: string[], stdin?: string) => {
    const result = await runAgentPluginCommand({
      cliRoot: input.cliRoot,
      cwd: fixture.workspaceRoot,
      env: fixture.env,
      args: ["agent", "plugins", ...args],
      signal: input.signal,
      timeoutMs: 90_000,
      ...(stdin === undefined ? {} : { stdin: new TextEncoder().encode(stdin) }),
    });
    expect(result.code, result.stderr || result.stdout).toBe(0);
    return result.stdout;
  };
  const ownedGit = (...args: string[]) =>
    execFileSync(git, args, {
      cwd: fixture.workspaceRoot,
      env: fixture.env,
      encoding: "utf8",
      timeout: 10_000,
    }).trim();
  const server = "release-smoke";
  const url = "http://127.0.0.1:18096/mcp";
  const member = join(fixture.workspaceRoot, fixture.pluginRoot, fixture.pluginName);
  await writeFile(
    join(member, "package.json"),
    JSON.stringify({
      name: fixture.pluginName,
      version: "0.0.1",
      rawr: { pluginContent: { hostMcpServers: { [server]: { type: "http", url } } } },
    })
  );
  const record = await run(
    ["check", "--mode", "release-input-record"],
    JSON.stringify({
      schemaVersion: 1,
      contentAuthority: fixture.contentAuthority,
      members: [{ kind: "agent-plugin", pluginId: fixture.pluginName, vendor: [], curation: [] }],
      ownershipClaims: [{ kind: "skill", identity: "fixture", ownerPluginId: fixture.pluginName }],
      locks: [],
      qualityPolicies: [],
    })
  );
  await writeFile(join(fixture.workspaceRoot, fixture.releaseInputPath), record);
  ownedGit("add", "--all");
  ownedGit("commit", "-m", "Select the disposable host MCP fixture");
  const flags = [
    "test",
    "--complete-set",
    "--content-workspace",
    fixture.workspaceRoot,
    "--repository-identity",
    fixture.expectedRepositoryIdentity,
    "--content-authority",
    fixture.contentAuthority,
    "--remote-name",
    fixture.remoteName,
    "--remote-url",
    fixture.remoteUrl,
    "--ref",
    fixture.refName,
    "--release-input",
    fixture.releaseInputPath,
    "--plugin-root",
    fixture.pluginRoot,
    "--source-commit",
    ownedGit("rev-parse", "HEAD"),
    "--source-tree",
    ownedGit("rev-parse", "HEAD^{tree}"),
    "--disposable-root",
    fixture.disposableRoot,
    "--target",
    `antigravity=${home}`,
    "--json",
  ];
  const ledger = join(config, ".habitat-host-mcp-ledger.json");
  const stale = `${ledger}.tmp-stale`,
    pending = `${ledger}.tmp-keep`;
  await writeFile(stale, "from prior run");
  await utimes(stale, new Date(0), new Date(0));
  await writeFile(pending, "in flight");
  // A foreign directory and link in the reserved temp namespace must not block or be removed.
  await mkdir(`${ledger}.tmp-dir`);
  await writeFile(`${ledger}.tmp-dir/foreign`, "untouched");
  await symlink(pending, `${ledger}.tmp-link`);
  const foreign = { disabled: true, serverUrl: "http://127.0.0.1:18097/mcp" };
  const nativeConfig = join(config, "mcp_config.json");
  await writeFile(nativeConfig, JSON.stringify({ mcpServers: { unrelated: foreign } }));
  const first = JSON.parse(await run(flags)).result;
  expect(first, JSON.stringify(first)).toMatchObject({
    classification: "Changed",
    targets: [
      {
        target: { provider: "antigravity", home },
        operations: [
          { kind: "marketplace-added", identity: fixture.marketplaceIdentity },
          { kind: "plugin-installed", selector: fixture.selector },
          { kind: "mcp-added", name: server, url },
        ],
        facts: expect.arrayContaining([{ kind: "mcp-configured", subject: server, detail: url }]),
      },
    ],
  });
  expect(JSON.parse(await readFile(ledger, "utf8"))).toEqual({
    schemaVersion: 1,
    servers: [{ name: server, url, ownerPluginId: fixture.pluginName }],
  });
  expect(JSON.parse(await readFile(nativeConfig, "utf8")).mcpServers).toEqual({
    unrelated: foreign,
    [server]: { disabled: false, serverUrl: url },
  });
  expect(
    await readFile(join(config, "plugins", fixture.pluginName, "skills/fixture/SKILL.md"), "utf8")
  ).toBe(await readFile(join(member, "skills/fixture/SKILL.md"), "utf8"));
  await expect(readFile(stale)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readFile(`${ledger}.tmp-dir/foreign`, "utf8")).toBe("untouched");
  expect(await readFile(`${ledger}.tmp-link`, "utf8")).toBe("in flight");
  const repeat = JSON.parse(await run(flags)).result;
  expect(repeat, JSON.stringify(repeat)).toMatchObject({
    classification: "Converged",
    targets: [{ classification: "Converged", operations: [] }],
  });
}
