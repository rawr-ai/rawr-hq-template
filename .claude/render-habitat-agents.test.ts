import { afterEach, expect, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderHabitatAgents } from "./render-habitat-agents.ts";

const routes: Record<string, [string, string]> = {
  "habitat-steward-design": ["claude-fable-5-2", "xhigh"],
  "habitat-platform-judgment": ["claude-fable-5-2", "xhigh"],
  "habitat-designer": ["claude-opus-5-6", "xhigh"],
  "habitat-test-design": ["claude-opus-5-6", "xhigh"],
  "habitat-resource-contract": ["claude-opus-5-6", "xhigh"],
  "habitat-realization": ["claude-opus-5-6", "xhigh"],
  "habitat-evidence": ["claude-opus-5-6", "max"],
  "habitat-engineer": ["claude-sonnet-5-6", "high"],
  "habitat-architecture-design": ["claude-opus-5-6", "high"],
  "habitat-author-experience": ["claude-opus-5-6", "high"],
  "habitat-sdk-runtime": ["claude-opus-5-6", "high"],
  "habitat-platform-skills": ["claude-opus-5-6", "high"],
  "habitat-native-runtime": ["claude-sonnet-5-6", "high"],
};
const leads = [
  "habitat-architecture-design",
  "habitat-author-experience",
  "habitat-sdk-runtime",
  "habitat-platform-skills",
];
const roots: string[] = [];
const description = 'Line one: "quoted" \\ path\n---\nLine two';
const body = "Role body.\n\n---\nDo not alter this body.\n";

function emptyFixture(): string {
  const root = mkdtempSync(join(tmpdir(), "habitat-agent-renderer-"));
  roots.push(root);
  mkdirSync(join(root, ".codex", "agents"), { recursive: true });
  mkdirSync(join(root, ".claude"));
  return root;
}

function fixture(): string {
  const root = emptyFixture();
  for (const name of Object.keys(routes)) writeSource(root, name);
  return root;
}

function writeSource(root: string, name: string, declaredName = name): void {
  writeFileSync(
    join(root, ".codex", "agents", `${name}.toml`),
    [
      `name = ${JSON.stringify(declaredName)}`,
      `description = ${JSON.stringify(description)}`,
      `developer_instructions = ${JSON.stringify(body)}`,
      "",
    ].join("\n")
  );
}

function parseProjection(content: string): { fields: Record<string, unknown>; body: string } {
  const boundary = content.indexOf("\n---\n", 4);
  const fields = Bun.YAML.parse(content.slice(4, boundary)) as Record<string, unknown>;
  return { fields, body: content.slice(boundary + "\n---\n".length) };
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("standing Codex leads use the commissioned model and can deliver workspace changes", () => {
  for (const name of leads) {
    const source = join(import.meta.dir, "..", ".codex", "agents", name + ".toml");
    expect(Bun.TOML.parse(readFileSync(source, "utf8"))).toMatchObject({
      name,
      model: "gpt-6.3-astra",
      model_reasoning_effort: "high",
      sandbox_mode: "workspace-write",
    });
  }
});

test("regenerates the checked-in companions byte-for-byte from the real TOMLs", () => {
  const checkout = join(import.meta.dir, "..");
  const root = emptyFixture();
  for (const name of Object.keys(routes)) {
    const source = join(".codex", "agents", `${name}.toml`);
    copyFileSync(join(checkout, source), join(root, source));
  }

  expect(renderHabitatAgents(root, false).written).toHaveLength(Object.keys(routes).length);
  for (const name of Object.keys(routes)) {
    const companion = join(".claude", "agents", `${name}.md`);
    expect(readFileSync(join(root, companion))).toEqual(readFileSync(join(checkout, companion)));
  }
});

test("renders the exact source identity and body with each native route and tools", () => {
  const root = fixture();
  const first = renderHabitatAgents(root, false);
  expect(first.written).toHaveLength(Object.keys(routes).length);
  for (const [name, [model, effort]] of Object.entries(routes)) {
    const projection = parseProjection(
      readFileSync(join(root, ".claude", "agents", `${name}.md`), "utf8")
    );
    expect(projection.fields).toEqual({
      name,
      description,
      model,
      effort,
      ...(name === "habitat-test-design" ? { skills: ["cognition:testing-design"] } : {}),
      tools: leads.includes(name)
        ? ["Read", "Grep", "Glob", "Edit", "Write", "Bash", "WebFetch"]
        : name === "habitat-engineer"
          ? ["Read", "Grep", "Glob", "Edit", "Write", "Bash"]
          : name === "habitat-native-runtime"
            ? ["Read", "Grep", "Glob", "WebFetch"]
            : ["Read", "Grep", "Glob"],
    });
    expect(projection.body).toBe(`\n${body}`);
  }
  expect(renderHabitatAgents(root, true)).toEqual({
    missing: [],
    stale: [],
    extra: [],
    written: [],
  });
  expect(renderHabitatAgents(root, false).written).toEqual([]);
});

test("check rejects a missing testing skill without broadening role tools", () => {
  const root = fixture();
  renderHabitatAgents(root, false);
  const target = join(root, ".claude", "agents", "habitat-test-design.md");
  const projection = readFileSync(target, "utf8");
  const withoutSkill = projection.replace('skills: ["cognition:testing-design"]\n', "");
  writeFileSync(target, withoutSkill);

  expect(renderHabitatAgents(root, true).stale).toEqual(["habitat-test-design.md"]);
  expect(readFileSync(target, "utf8")).toBe(withoutSkill);
  expect(renderHabitatAgents(root, false).written).toEqual(["habitat-test-design.md"]);
  expect(parseProjection(readFileSync(target, "utf8")).fields.tools).toEqual([
    "Read",
    "Grep",
    "Glob",
  ]);
});

test("check reports missing, stale, and extra companions without writing", () => {
  const root = fixture();
  renderHabitatAgents(root, false);
  const target = join(root, ".claude", "agents");
  unlinkSync(join(target, "habitat-evidence.md"));
  writeFileSync(join(target, "habitat-designer.md"), "stale");
  writeFileSync(join(target, "habitat-unexpected.md"), "extra");
  writeFileSync(join(target, "unrelated.md"), "preserve");
  mkdirSync(join(target, "nested"));
  writeFileSync(
    join(target, "nested", "alias.md"),
    "---\nname: habitat-evidence\ndescription: alias\n---\n"
  );
  writeFileSync(join(target, "nested", "habitat-another.md"), "extra");
  expect(renderHabitatAgents(root, true)).toEqual({
    missing: ["habitat-evidence.md"],
    stale: ["habitat-designer.md"],
    extra: ["habitat-unexpected.md", "nested/alias.md", "nested/habitat-another.md"],
    written: [],
  });
  expect(existsSync(join(target, "habitat-evidence.md"))).toBe(false);
  expect(readFileSync(join(target, "habitat-designer.md"), "utf8")).toBe("stale");
  expect(() => renderHabitatAgents(root, false)).toThrow("unexpected Habitat companions");
  expect(readFileSync(join(target, "habitat-unexpected.md"), "utf8")).toBe("extra");
  unlinkSync(join(target, "habitat-unexpected.md"));
  unlinkSync(join(target, "nested", "alias.md"));
  unlinkSync(join(target, "nested", "habitat-another.md"));
  expect(renderHabitatAgents(root, false).written).toEqual([
    "habitat-designer.md",
    "habitat-evidence.md",
  ]);
  expect(readFileSync(join(target, "unrelated.md"), "utf8")).toBe("preserve");
});

test("CLI check fails without writing and passes after generation", () => {
  const root = fixture();
  const script = join(root, ".claude", "render-habitat-agents.ts");
  copyFileSync(import.meta.path.replace(/\.test\.ts$/, ".ts"), script);
  const check = () => Bun.spawnSync([process.execPath, script, "--check"]);
  const before = check();
  expect(before.exitCode).toBe(1);
  expect(before.stderr.toString()).toContain("missing: .claude/agents/habitat-evidence.md");
  expect(existsSync(join(root, ".claude", "agents"))).toBe(false);
  expect(Bun.spawnSync([process.execPath, script]).exitCode).toBe(0);
  expect(check().exitCode).toBe(0);
});

test("refuses missing and unrouted sources before writing", () => {
  const root = fixture();
  unlinkSync(join(root, ".codex", "agents", "habitat-evidence.toml"));
  writeSource(root, "habitat-unknown");
  expect(() => renderHabitatAgents(root, false)).toThrow(
    "no Claude route for habitat-unknown.toml"
  );
  expect(() => renderHabitatAgents(root, true)).toThrow(
    "missing Habitat source habitat-evidence.toml"
  );
  expect(existsSync(join(root, ".claude", "agents"))).toBe(false);
});

test("refuses mismatched filenames and malformed source before writing", () => {
  const root = fixture();
  writeSource(root, "habitat-evidence", "habitat-designer");
  expect(() => renderHabitatAgents(root, false)).toThrow("role name does not match filename");
  writeFileSync(join(root, ".codex", "agents", "habitat-evidence.toml"), 'name = "unterminated');
  expect(() => renderHabitatAgents(root, false)).toThrow();
  expect(existsSync(join(root, ".claude", "agents"))).toBe(false);
});

test("refuses to follow an aliased expected companion", () => {
  const root = fixture();
  renderHabitatAgents(root, false);
  const path = join(root, ".claude", "agents", "habitat-evidence.md");
  const outside = join(root, "outside.md");
  writeFileSync(outside, "preserve");
  unlinkSync(path);
  symlinkSync(outside, path);
  expect(() => renderHabitatAgents(root, false)).toThrow("expected non-symlink file");
  expect(readFileSync(outside, "utf8")).toBe("preserve");
});
