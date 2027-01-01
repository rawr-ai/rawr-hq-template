import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { NativeAgentProviderFailure } from "@habitat-ai/resource-native-agent-provider";
import { Cause, Data, Effect, Exit } from "effect";

export class AgyHostFailure extends Data.TaggedError("AgyHostFailure")<{
  readonly message: string;
}> {}

const roots: string[] = [];

export async function makeRoot() {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "rawr-native-provider-test-")));
  roots.push(root);
  return root;
}

// Each operation spends the remainder of the same case budget. Timeout waits
// for the operation's finalizers before the caller can remove its home.
export function hostDeadline(budgetMs: number) {
  const end = performance.now() + budgetMs;
  return <A, E>(step: string, operation: Effect.Effect<A, E>) =>
    Effect.suspend(() => {
      const remaining = end - performance.now();
      const expired = () =>
        Effect.fail(new AgyHostFailure({ message: `agy exceeded ${budgetMs} ms during ${step}` }));
      return remaining <= 0
        ? expired()
        : Effect.timeoutOrElse(operation, { duration: remaining, orElse: expired });
    });
}

export async function removeRoots() {
  const canonicalTemp = await realpath(tmpdir());
  for (const root of roots.splice(0)) {
    const status = await lstat(root);
    if (
      path.dirname(root) !== canonicalTemp ||
      !path.basename(root).startsWith("rawr-native-provider-test-") ||
      !status.isDirectory() ||
      status.isSymbolicLink() ||
      (await realpath(root)) !== root
    ) {
      throw new Error(`Refusing to remove unexpected test root: ${root}`);
    }
    await rm(root, { recursive: true, force: true });
  }
}

export async function createSampleMarketplace(
  root: string,
  identity: string,
  pluginNames: readonly string[] = ["cognition"]
): Promise<string> {
  await mkdir(path.join(root, ".claude-plugin"), { recursive: true });
  await mkdir(path.join(root, ".agents", "plugins"), { recursive: true });

  await writeFile(
    path.join(root, ".claude-plugin", "marketplace.json"),
    `${JSON.stringify(
      {
        $schema: "https://anthropic.com/claude-code/marketplace.schema.json",
        name: identity,
        owner: { name: "RAWR HQ" },
        plugins: pluginNames.map((pluginName) => ({
          name: pluginName,
          source: `./plugins/agents/${pluginName}`,
          description: `Structured ${pluginName} skills.`,
        })),
      },
      null,
      2
    )}\n`
  );
  await writeFile(
    path.join(root, ".agents", "plugins", "marketplace.json"),
    `${JSON.stringify(
      {
        name: identity,
        plugins: pluginNames.map((pluginName) => ({
          name: pluginName,
          source: { source: "local", path: `./plugins/agents/${pluginName}` },
          policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" },
          category: "agent",
        })),
      },
      null,
      2
    )}\n`
  );

  for (const pluginName of pluginNames) {
    const pluginDir = path.join(root, "plugins", "agents", pluginName);
    await mkdir(path.join(pluginDir, ".claude-plugin"), { recursive: true });
    await mkdir(path.join(pluginDir, ".codex-plugin"), { recursive: true });
    await mkdir(path.join(pluginDir, "skills", "framing-design"), { recursive: true });
    await mkdir(path.join(pluginDir, "agents"), { recursive: true });
    await mkdir(path.join(pluginDir, "scripts"), { recursive: true });
    await mkdir(path.join(pluginDir, "hooks"), { recursive: true });
    await mkdir(path.join(pluginDir, "workflows"), { recursive: true });

    await writeFile(
      path.join(pluginDir, ".claude-plugin", "plugin.json"),
      `${JSON.stringify(
        {
          name: pluginName,
          version: "1.2.3",
          description: `Structured ${pluginName} skills.`,
          author: { name: "RAWR HQ" },
        },
        null,
        2
      )}\n`
    );
    await writeFile(
      path.join(pluginDir, ".codex-plugin", "plugin.json"),
      `${JSON.stringify(
        {
          name: pluginName,
          version: "1.2.3",
          description: `Structured ${pluginName} skills.`,
          interface: { displayName: pluginName.toUpperCase(), category: "agent" },
        },
        null,
        2
      )}\n`
    );
    await writeFile(
      path.join(pluginDir, ".mcp.json"),
      `${JSON.stringify(
        {
          mcpServers: {
            "agent-bus": { url: "http://127.0.0.1:8096/mcp" },
            linear: { type: "http", url: "https://mcp.linear.app/mcp" },
          },
        },
        null,
        2
      )}\n`
    );
    await writeFile(
      path.join(pluginDir, "skills", "framing-design", "SKILL.md"),
      "---\nname: framing-design\ndescription: Construct frames.\n---\n# Framing\n"
    );
    await writeFile(
      path.join(pluginDir, "agents", "reviewer.md"),
      "---\nname: reviewer\ndescription: Review work.\nmodel: opus\ntools: Bash, Read\n---\n# Reviewer\n"
    );
    const scriptPath = path.join(pluginDir, "scripts", "helper.sh");
    await writeFile(scriptPath, "#!/bin/sh\necho helper\n", { mode: 0o755 });
    await chmod(scriptPath, 0o755);
    await writeFile(
      path.join(pluginDir, "hooks", "hooks.json"),
      JSON.stringify({
        hooks: {
          PreToolUse: [
            {
              matcher: "^Bash$",
              hooks: [{ type: "command", command: 'bun "${CLAUDE_PLUGIN_ROOT}/hooks/guard.ts"' }],
            },
          ],
        },
      })
    );
    await writeFile(path.join(pluginDir, "hooks", "guard.ts"), 'import "./logic";\n');
    await writeFile(path.join(pluginDir, "hooks", "logic.ts"), "export {};\n");
    await writeFile(path.join(pluginDir, "hooks", "logic.test.ts"), 'import "./logic";\n');
    await writeFile(path.join(pluginDir, "hooks", "README.md"), "# Disabled guard\n");
    await writeFile(
      path.join(pluginDir, "workflows", "legacy.md"),
      "# Legacy\n\nSee ./references/guide.md and ../skills/framing-design/SKILL.md.\n"
    );
    await mkdir(path.join(pluginDir, "workflows", "references"));
    await writeFile(path.join(pluginDir, "workflows", "references", "guide.md"), "# Guide\n");
    await writeFile(path.join(pluginDir, "LICENSE.txt"), "License notice\r\n");
    await writeFile(path.join(pluginDir, "AGENTS.md"), "# Contributor\n");
    await writeFile(path.join(pluginDir, "package.json"), `{"name":"${pluginName}"}\n`);
  }
  return root;
}

export async function readSampleSourceEntries(pluginRoot: string) {
  const entries: { path: string; mode: 0o644 | 0o755; bytes: Uint8Array }[] = [];
  const walk = async (dir: string, prefix: string): Promise<void> => {
    for (const name of (await readdir(dir)).sort()) {
      const full = path.join(dir, name);
      const rel = prefix === "" ? name : `${prefix}/${name}`;
      const st = await lstat(full);
      if (st.isDirectory()) {
        await walk(full, rel);
      } else {
        entries.push({
          path: rel,
          mode: (st.mode & 0o111) !== 0 ? 0o755 : 0o644,
          bytes: new Uint8Array(await readFile(full)),
        });
      }
    }
  };
  await walk(pluginRoot, "");
  return entries;
}

export function failure<A>(
  exit: Exit.Exit<A, NativeAgentProviderFailure>
): NativeAgentProviderFailure | undefined {
  if (!Exit.isFailure(exit)) return undefined;
  const failed = exit.cause.reasons.find(Cause.isFailReason);
  const value = failed?.error;
  return typeof value === "object" && value !== null ? value : undefined;
}
