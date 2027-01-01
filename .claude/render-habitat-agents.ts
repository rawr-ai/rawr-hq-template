#!/usr/bin/env bun
import { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";

const ROUTES = {
  "habitat-steward-design": { model: "claude-fable-5-2", effort: "xhigh" },
  "habitat-platform-judgment": { model: "claude-fable-5-2", effort: "xhigh" },
  "habitat-designer": { model: "claude-opus-5-6", effort: "xhigh" },
  "habitat-test-design": {
    model: "claude-opus-5-6",
    effort: "xhigh",
    skills: ["cognition:testing-design"],
  },
  "habitat-resource-contract": { model: "claude-opus-5-6", effort: "xhigh" },
  "habitat-realization": { model: "claude-opus-5-6", effort: "xhigh" },
  "habitat-evidence": { model: "claude-opus-5-6", effort: "max" },
  "habitat-engineer": { model: "claude-sonnet-5-6", effort: "high" },
  "habitat-architecture-design": { model: "claude-opus-5-6", effort: "high", lead: true },
  "habitat-author-experience": { model: "claude-opus-5-6", effort: "high", lead: true },
  "habitat-sdk-runtime": { model: "claude-opus-5-6", effort: "high", lead: true },
  "habitat-platform-skills": { model: "claude-opus-5-6", effort: "high", lead: true },
  "habitat-native-runtime": { model: "claude-sonnet-5-6", effort: "high" },
} as const;

type HabitatRole = keyof typeof ROUTES;

export type RenderResult = {
  missing: string[];
  stale: string[];
  extra: string[];
  written: string[];
};

function scalar(value: string): string {
  // A JSON string is a YAML string, including for multiline descriptions.
  return JSON.stringify(value)
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function assertDirectory(path: string, optional = false): boolean {
  let stat: ReturnType<typeof lstatSync>;
  try {
    stat = lstatSync(path);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      if (optional) return false;
      throw new Error(`missing directory: ${path}`);
    }
    throw error;
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`expected non-symlink directory: ${path}`);
  }
  return true;
}

function readRegularFile(path: string): string {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`expected non-symlink file: ${path}`);
  }
  return readFileSync(path, "utf8");
}

function habitatCompanions(targetDir: string): string[] {
  const found: string[] = [];
  function visit(dir: string): void {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        visit(path);
      } else if (entry.name.endsWith(".md")) {
        let habitat = entry.name.startsWith("habitat-");
        if (!habitat && entry.isFile()) {
          const frontmatter = readFileSync(path, "utf8").match(
            /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/
          );
          if (frontmatter) {
            try {
              const fields = Bun.YAML.parse(frontmatter[1]) as Record<string, unknown> | null;
              habitat = typeof fields?.name === "string" && fields.name.startsWith("habitat-");
            } catch {
              // Invalid unrelated frontmatter is not owned by this renderer.
            }
          }
        }
        if (habitat) found.push(relative(targetDir, path).split(sep).join("/"));
      }
    }
  }
  visit(targetDir);
  return found.sort();
}

function roleContent(name: HabitatRole, source: string, sourcePath: string): string {
  const role = Bun.TOML.parse(source) as Record<string, unknown>;
  if (role.name !== name) {
    throw new Error(`role name does not match filename: ${sourcePath}`);
  }
  if (typeof role.description !== "string" || !role.description.trim()) {
    throw new Error(`missing role description: ${sourcePath}`);
  }
  if (typeof role.developer_instructions !== "string" || !role.developer_instructions.trim()) {
    throw new Error(`missing role instructions: ${sourcePath}`);
  }

  const route = ROUTES[name];
  const { model, effort } = route;
  const tools =
    "lead" in route
      ? ["Read", "Grep", "Glob", "Edit", "Write", "Bash", "WebFetch"]
      : name === "habitat-engineer"
        ? ["Read", "Grep", "Glob", "Edit", "Write", "Bash"]
        : name === "habitat-native-runtime"
          ? ["Read", "Grep", "Glob", "WebFetch"]
          : ["Read", "Grep", "Glob"];
  return [
    "---",
    `name: ${scalar(name)}`,
    `description: ${scalar(role.description)}`,
    `model: ${scalar(model)}`,
    `effort: ${scalar(effort)}`,
    `tools: ${JSON.stringify(tools)}`,
    ...("skills" in route ? [`skills: ${JSON.stringify(route.skills)}`] : []),
    "---",
    // Keep the Markdown separator even when TOML discards its opening newline.
    role.developer_instructions.startsWith("\n")
      ? role.developer_instructions
      : `\n${role.developer_instructions}`,
  ].join("\n");
}

/** Render only the closed set of standing Habitat roles into a checkout-local Claude home. */
export function renderHabitatAgents(root: string, check: boolean): RenderResult {
  const sourceDir = join(root, ".codex", "agents");
  const claudeDir = join(root, ".claude");
  const targetDir = join(claudeDir, "agents");
  assertDirectory(sourceDir);
  assertDirectory(claudeDir);

  const sourceFiles = readdirSync(sourceDir)
    .filter((file) => file.startsWith("habitat-") && file.endsWith(".toml"))
    .sort();
  const expectedNames = Object.keys(ROUTES).sort() as HabitatRole[];
  const expectedFiles = expectedNames.map((name) => `${name}.toml`);
  const unrouted = sourceFiles.filter((file) => !expectedFiles.includes(file));
  const absent = expectedFiles.filter((file) => !sourceFiles.includes(file));
  if (unrouted.length || absent.length) {
    throw new Error(
      [
        ...unrouted.map((file) => `no Claude route for ${file}`),
        ...absent.map((file) => `missing Habitat source ${file}`),
      ].join("\n")
    );
  }

  const expected = new Map<string, string>(
    expectedNames.map((name) => {
      const sourcePath = join(sourceDir, `${name}.toml`);
      return [`${name}.md`, roleContent(name, readRegularFile(sourcePath), sourcePath)] as const;
    })
  );
  const targetExists = assertDirectory(targetDir, true);
  const targetFiles = targetExists ? readdirSync(targetDir) : [];
  const actualNames = targetExists ? habitatCompanions(targetDir) : [];
  const extra = actualNames.filter((file) => !expected.has(file)).sort();
  const missing: string[] = [];
  const stale: string[] = [];

  for (const [name, content] of expected) {
    const target = join(targetDir, name);
    if (!targetFiles.includes(name)) missing.push(name);
    else if (readRegularFile(target) !== content) stale.push(name);
  }

  const written: string[] = [];
  if (!check) {
    if (extra.length) throw new Error(`unexpected Habitat companions: ${extra.join(", ")}`);
    if (!targetExists) mkdirSync(targetDir);
    for (const name of [...missing, ...stale].sort()) {
      writeFileSync(join(targetDir, name), expected.get(name)!);
      written.push(name);
    }
  }
  return { missing, stale, extra, written };
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2);
    if (args.length > 1 || (args.length === 1 && args[0] !== "--check")) {
      throw new Error("usage: bun .claude/render-habitat-agents.ts [--check]");
    }
    const check = args[0] === "--check";
    const result = renderHabitatAgents(resolve(import.meta.dir, ".."), check);
    if (check && (result.missing.length || result.stale.length || result.extra.length)) {
      for (const kind of ["missing", "stale", "extra"] as const) {
        for (const name of result[kind]) console.error(`${kind}: .claude/agents/${name}`);
      }
      process.exitCode = 1;
    } else {
      console.log(
        check
          ? "Habitat Claude agents are current."
          : `Updated ${result.written.length} Habitat Claude agents.`
      );
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
