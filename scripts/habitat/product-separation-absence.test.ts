import { describe, expect, it } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createProjectGraphAsync, readProjectsConfigurationFromProjectGraph } from "@nx/devkit";
import { parse as parseToml } from "smol-toml";
import { parseConfigFileTextToJson } from "typescript";

type JsonObject = Record<string, unknown>;

type FrozenDocument = {
  readonly blobId: string;
  readonly destinationPath: string;
  readonly sourcePath: string;
};

const workspaceRoot = fileURLToPath(new URL("../..", import.meta.url));

const FROZEN_DOCUMENT_COMMIT = "cc494354449465fa4178f36d4d5222b4d4072f5d";
const FROZEN_DOCUMENT_TREE = "2eacd194803e542a579b9c6c845605123fcb2bbb";
const FROZEN_DOCUMENT_SOURCE_ROOT = "docs/projects/rawr-final-architecture-migration";
const RETAINED_DOCUMENT_DESTINATION_ROOT =
  "docs/projects/_archive/rawr-final-architecture-migration";
const RETAINED_DOCUMENT_SEGMENTS = new Set(["archive", "_archive", "quarantine"]);
const EXPECTED_RETAINED_DOCUMENT_COUNT = 155;

const EXPECTED_PROJECT_ROOTS = {
  "provider-filesystem-effect-platform-node": "resources/filesystem/providers/effect-platform-node",
  "@habitat-ai/resource-filesystem": "resources/filesystem",
  "provider-child-process-effect-platform-node":
    "resources/child-process/providers/effect-platform-node",
  "@habitat-ai/resource-child-process": "resources/child-process",
  "@habitat-ai/plugin-foundation": "plugins/cli/topics/foundation",
  "@habitat-ai/plugin-agent-plugins": "plugins/cli/topics/agent-plugins",
  "@habitat-ai/plugin-authoring": "plugins/cli/topics/authoring",
  "@habitat-ai/plugin-dev": "plugins/cli/topics/dev",
  "@habitat-ai/dev-service": "services/dev",
  "provider-agent-plugin-package-output-cowork-v1-effect-platform-node":
    "resources/agent-plugin-package-output/providers/cowork-v1-effect-platform-node",
  "provider-native-agent-provider-antigravity-effect-platform-node":
    "resources/native-agent-provider/providers/antigravity-effect-platform-node",
  "provider-native-agent-provider-claude-effect-platform-node":
    "resources/native-agent-provider/providers/claude-effect-platform-node",
  "provider-native-agent-provider-codex-effect-platform-node":
    "resources/native-agent-provider/providers/codex-effect-platform-node",
  "provider-content-workspace-git-effect-platform-node":
    "resources/content-workspace/providers/git-effect-platform-node",
  "provider-versioned-content-git-effect-platform-node":
    "resources/versioned-content/providers/git-effect-platform-node",
  "provider-rule-evaluation-grit-effect-platform-node":
    "resources/rule-evaluation/providers/grit-effect-platform-node",
  "provider-source-inventory-git-effect-platform-node":
    "resources/source-inventory/providers/git-effect-platform-node",
  "provider-telemetry-opentelemetry-node": "resources/telemetry/providers/opentelemetry-node",
  "@habitat-ai/resource-agent-plugin-package-output": "resources/agent-plugin-package-output",
  "@habitat-ai/agent-plugin-lifecycle-service": "services/agent-plugin-lifecycle",
  "@habitat-ai/resource-native-agent-provider": "resources/native-agent-provider",
  "runtime-bootgraph": "packages/core/runtime/bootgraph",
  "runtime-compiler": "packages/core/runtime/compiler",
  "runtime-definition": "packages/core/runtime/definition",
  "runtime-derivation": "packages/core/runtime/derivation",
  "runtime-harnesses": "packages/core/runtime/harnesses",
  "runtime-observation": "packages/core/runtime/observation",
  "runtime-mounting": "packages/core/runtime/mounting",
  "runtime-process-runtime": "packages/core/runtime/process-runtime",
  "runtime-schema": "packages/core/runtime/schema",
  "runtime-substrate-effect": "packages/core/runtime/substrate/effect",
  "workstream-plugin-pack": "tools/workstream-plugin-pack",
  "@habitat-ai/resource-content-workspace": "resources/content-workspace",
  "@habitat-ai/resource-versioned-content": "resources/versioned-content",
  "@habitat-ai/resource-source-inventory": "resources/source-inventory",
  "@habitat-ai/resource-rule-evaluation": "resources/rule-evaluation",
  "@habitat-ai/resource-telemetry": "resources/telemetry",
  "@habitat-ai/sdk": "packages/core/sdk",
  "@habitat-ai/catalog-service": "services/catalog",
  habitat: "scripts/habitat",
  "@habitat-ai/cli": "apps/habitat",
  "habitat-workspace": ".",
} as const;

const EXPECTED_SDK_DEPENDENCIES = [
  "@habitat-ai/resource-telemetry",
  "provider-telemetry-opentelemetry-node",
  "runtime-bootgraph",
  "runtime-compiler",
  "runtime-definition",
  "runtime-derivation",
  "runtime-harnesses",
  "runtime-mounting",
  "runtime-observation",
  "runtime-process-runtime",
  "runtime-schema",
  "runtime-substrate-effect",
] as const;

const EXPECTED_SDK_DEPENDENTS = [
  "@habitat-ai/agent-plugin-lifecycle-service",
  "@habitat-ai/catalog-service",
  "@habitat-ai/cli",
  "@habitat-ai/dev-service",
  "@habitat-ai/plugin-agent-plugins",
  "@habitat-ai/plugin-authoring",
  "@habitat-ai/plugin-dev",
  "@habitat-ai/plugin-foundation",
  "@habitat-ai/resource-agent-plugin-package-output",
  "@habitat-ai/resource-child-process",
  "@habitat-ai/resource-content-workspace",
  "@habitat-ai/resource-filesystem",
  "@habitat-ai/resource-native-agent-provider",
  "@habitat-ai/resource-rule-evaluation",
  "@habitat-ai/resource-source-inventory",
  "@habitat-ai/resource-versioned-content",
  "habitat-workspace",
  "provider-agent-plugin-package-output-cowork-v1-effect-platform-node",
  "provider-child-process-effect-platform-node",
  "provider-content-workspace-git-effect-platform-node",
  "provider-filesystem-effect-platform-node",
  "provider-native-agent-provider-antigravity-effect-platform-node",
  "provider-native-agent-provider-claude-effect-platform-node",
  "provider-native-agent-provider-codex-effect-platform-node",
  "provider-rule-evaluation-grit-effect-platform-node",
  "provider-source-inventory-git-effect-platform-node",
  "provider-versioned-content-git-effect-platform-node",
] as const;

const FORBIDDEN_PROJECT_AND_PACKAGE_IDS = [
  "@habitat-ai/service",
  "rawr-hq-template",
  "@habitat-ai/rawr-agent-plugin-lifecycle",
  "@habitat-ai/rawr-resource-agent-plugin-package-output",
  "@habitat-ai/rawr-resource-content-workspace",
  "@habitat-ai/rawr-resource-native-agent-provider",
  "@habitat-ai/rawr-resource-versioned-content",
  "@habitat-ai/rawr-dev",
  "@habitat-ai/rawr-dev-node",
  "@habitat-ai/rawr-plugin-devops",
  "@habitat-ai/rawr-chatgpt-corpus",
  "@habitat-ai/rawr-plugin-chatgpt-corpus",
  "@habitat-ai/rawr-hyperresearch-codex",
  "@habitat-ai/rawr-plugin-hyperresearch",
  "@habitat-ai/rawr-session-intelligence",
  "@habitat-ai/rawr-plugin-session-tools",
  "@rawr/resource-agent-plugin-export-destination",
  "provider-agent-plugin-export-destination-effect-platform-node",
  "runtime-realization-type-env",
  "@rawr/example-todo",
  "plugin-server-api-example-todo",
  "@rawr/plugin-hello",
  "@rawr/hq-app",
  "@rawr/server",
  "@rawr/web",
  "@habitat-ai/rawr-hq-ops",
  "@rawr/ui-sdk",
  "@habitat-ai/rawr",
  "@habitat-ai/rawr-core",
  "@habitat-ai/rawr-hq-sdk",
  "@rawr/runtime-context",
  "@rawr/test-utils",
  "@habitat-ai/typebox-adapter",
  "@rawr/bootgraph",
] as const;

const FORBIDDEN_SOURCE_ROOTS = [
  "apps/cli",
  "apps/hq",
  "apps/rawr",
  "apps/server",
  "apps/web",
  "packages/dev-node",
  "plugins/cli/commands/devops",
  "plugins/cli/commands/hello",
  "services/chatgpt-corpus",
  "services/hyperresearch-codex",
  "services/session-intelligence",
  "plugins/cli/commands/chatgpt-corpus",
  "plugins/cli/commands/hyperresearch",
  "plugins/cli/commands/session-tools",
  "services/hq-ops",
  "services/example-todo",
  "plugins/server/api/example-todo",
  "packages/ui-sdk",
  "packages/hq-sdk",
  "packages/runtime-context",
  "packages/test-utils",
  "packages/bootgraph",
  "packages/typebox-adapter",
  "packages/core/src",
  "packages/core/test",
  "packages/core/package.json",
  "packages/core/project.json",
  "packages/core/tsconfig.json",
  "packages/core/tsconfig.build.json",
  "packages/habitat-sdk",
  "resources/agent-plugin-export-destination",
  "tools/runtime-realization-type-env",
  "tools/semantica-workbench/ontologies/rawr-core-architecture",
  "scripts/chatgpt-corpus-template",
  ".habitat/rawr",
  ".habitat/blueprints/oclif-app",
  ".habitat/blueprints/oclif-command-plugin",
] as const;

const FORBIDDEN_DOCUMENT_ROOTS = [
  "docs/projects/rawr-final-architecture-migration",
  "docs/projects/orpc-ingest-domain-packages",
] as const;

const FORBIDDEN_DOCUMENT_PATHS = [
  "docs/process/DESIGN_DATA_INTEGRATION_PLAN.md",
  "docs/process/DESIGN_INTEGRATION_GOALS.md",
  "docs/process/HQ_OPERATIONS.md",
  "docs/process/HQ_USAGE.md",
  "docs/process/runbooks/COORDINATION_CANVAS_OPERATIONS.md",
  "docs/process/runbooks/HQ_RUNTIME_OPERATIONS.md",
  "docs/product/the-reactive-codebase.md",
  "docs/product/the-reactive-codebase.html",
  "docs/projects/spikes/SPIKE_AGENT_COORDINATION_CANVAS_V1.md",
  "rawr.config.ts",
] as const;

const RETAINED_OPENSPEC_PATHS = [
  "openspec/changes/archive/2026-09-06-realize-app-runtime-spine/.openspec.yaml",
  "openspec/changes/archive/2026-09-06-realize-app-runtime-spine/authority-amendment.md",
  "openspec/changes/archive/2026-09-06-realize-app-runtime-spine/classification-ledger.md",
  "openspec/changes/archive/2026-09-06-realize-app-runtime-spine/consumer-handoff.md",
  "openspec/changes/archive/2026-09-06-realize-app-runtime-spine/deferred-capabilities.md",
  "openspec/changes/archive/2026-09-06-realize-app-runtime-spine/design.md",
  "openspec/changes/archive/2026-09-06-realize-app-runtime-spine/execution-queue.md",
  "openspec/changes/archive/2026-09-06-realize-app-runtime-spine/foundation-continuation-0-5-15-adoption-receipt.json",
  "openspec/changes/archive/2026-09-06-realize-app-runtime-spine/foundation-continuation-0-5-15-release-receipt.json",
  "openspec/changes/archive/2026-09-06-realize-app-runtime-spine/foundation-continuation-adoption-receipt.json",
  "openspec/changes/archive/2026-09-06-realize-app-runtime-spine/foundation-continuation-release-receipt.json",
  "openspec/changes/archive/2026-09-06-realize-app-runtime-spine/gate-b-release-receipt.json",
  "openspec/changes/archive/2026-09-06-realize-app-runtime-spine/obligation-disposition.md",
  "openspec/changes/archive/2026-09-06-realize-app-runtime-spine/proposal.md",
  "openspec/changes/archive/2026-09-06-realize-app-runtime-spine/runtime-adoption-receipt.json",
  "openspec/changes/archive/2026-09-06-realize-app-runtime-spine/runtime-release-receipt.json",
  "openspec/changes/archive/2026-09-06-realize-app-runtime-spine/specs/agent-plugin-channel-selection/spec.md",
  "openspec/changes/archive/2026-09-06-realize-app-runtime-spine/specs/agent-plugin-command-lifecycle/spec.md",
  "openspec/changes/archive/2026-09-06-realize-app-runtime-spine/specs/agent-plugin-lifecycle-mode-selection/spec.md",
  "openspec/changes/archive/2026-09-06-realize-app-runtime-spine/specs/agent-plugin-lifecycle-service-topology/spec.md",
  "openspec/changes/archive/2026-09-06-realize-app-runtime-spine/specs/agent-plugin-packaging/spec.md",
  "openspec/changes/archive/2026-09-06-realize-app-runtime-spine/specs/agent-plugin-release-derivation/spec.md",
  "openspec/changes/archive/2026-09-06-realize-app-runtime-spine/specs/agent-plugin-release-product/spec.md",
  "openspec/changes/archive/2026-09-06-realize-app-runtime-spine/specs/agent-provider-deployment/spec.md",
  "openspec/changes/archive/2026-09-06-realize-app-runtime-spine/specs/app-runtime-realization/spec.md",
  "openspec/changes/archive/2026-09-06-realize-app-runtime-spine/specs/blueprint-definition-composition/spec.md",
  "openspec/changes/archive/2026-09-06-realize-app-runtime-spine/specs/external-cli-extension-boundary/spec.md",
  "openspec/changes/archive/2026-09-06-realize-app-runtime-spine/specs/habitat-shared-blueprint-resolution/spec.md",
  "openspec/changes/archive/2026-09-06-realize-app-runtime-spine/specs/legacy-membership-retirement/spec.md",
  "openspec/changes/archive/2026-09-06-realize-app-runtime-spine/specs/mixed-plugin-lifecycle-retirement/spec.md",
  "openspec/changes/archive/2026-09-06-realize-app-runtime-spine/specs/qualified-artifact-authoring/spec.md",
  "openspec/changes/archive/2026-09-06-realize-app-runtime-spine/specs/rawr-cli-application/spec.md",
  "openspec/changes/archive/2026-09-06-realize-app-runtime-spine/specs/repository-ratchet-runtime/spec.md",
  "openspec/changes/archive/2026-09-06-realize-app-runtime-spine/specs/repository-separation/spec.md",
  "openspec/changes/archive/2026-09-06-realize-app-runtime-spine/specs/runtime-harness-boundary/spec.md",
  "openspec/changes/archive/2026-09-06-realize-app-runtime-spine/stack-cut-sheet.md",
  "openspec/changes/archive/2026-09-06-realize-app-runtime-spine/tasks.md",
] as const;

const CANONICAL_OPENSPEC_PATHS = [
  "openspec/specs/agent-plugin-channel-selection/spec.md",
  "openspec/specs/agent-plugin-command-lifecycle/spec.md",
  "openspec/specs/agent-plugin-lifecycle-mode-selection/spec.md",
  "openspec/specs/agent-plugin-lifecycle-service-topology/spec.md",
  "openspec/specs/agent-plugin-packaging/spec.md",
  "openspec/specs/agent-plugin-release-derivation/spec.md",
  "openspec/specs/agent-plugin-release-product/spec.md",
  "openspec/specs/agent-plugin-vendor-management/spec.md",
  "openspec/specs/agent-provider-deployment/spec.md",
  "openspec/specs/app-runtime-realization/spec.md",
  "openspec/specs/blueprint-definition-composition/spec.md",
  "openspec/specs/external-cli-extension-boundary/spec.md",
  "openspec/specs/habitat-check-cache-precision/spec.md",
  "openspec/specs/habitat-shared-blueprint-resolution/spec.md",
  "openspec/specs/qualified-artifact-authoring/spec.md",
  "openspec/specs/repository-ratchet-runtime/spec.md",
  "openspec/specs/repository-separation/spec.md",
  "openspec/specs/runtime-harness-boundary/spec.md",
] as const;

const FORBIDDEN_COMMAND_IDS = [
  "agent:plugins",
  "dev",
  "doctor",
  "hq",
  "reflect",
  "routine",
  "tools:export",
  "workflow:harden",
  "config",
  "journal",
  "rawr",
  "security",
  "hello",
  "hyperresearch:codex-slice",
  "hyperresearch:codex:run-fixture",
] as const;

// These retained responsibilities now belong to fresh managed Habitat topics.
const REAUTHORED_COMMAND_IDS = new Set([
  "agent:plugins:check",
  "agent:plugins:list",
  "agent:plugins:package",
  "agent:plugins:status",
  "agent:plugins:sync",
  "agent:plugins:test",
  "agent:plugins:vendors:update",
  "dev:repo:sync-upstream",
  "dev:stack:doctor",
  "dev:stack:drain",
  "dev:worktree:cleanup",
]);

const FORBIDDEN_EXPORT_IDENTITIES = [
  ...FORBIDDEN_PROJECT_AND_PACKAGE_IDS,
  "RawrBaseFlags",
  "RawrCommand",
  "RawrError",
  "RawrResult",
  "findWorkspaceRoot",
  "parseRawr",
  "rawr-command",
  "workspace-root",
] as const;

const CONDEMNED_STATE_LOCATIONS = [
  { base: "home", label: "$HOME/.rawr/config.json", relativePath: ".rawr/config.json" },
  { base: "workspace", label: "<workspace>/rawr.config.ts", relativePath: "rawr.config.ts" },
  { base: "workspace", label: "<workspace>/.rawr/hq/**", relativePath: ".rawr/hq" },
  {
    base: "workspace",
    label: "<workspace>/.rawr/journal/**",
    relativePath: ".rawr/journal",
  },
  {
    base: "workspace",
    label: "<workspace>/.rawr/security/**",
    relativePath: ".rawr/security",
  },
  {
    base: "workspace",
    label: "<workspace>/.rawr/routines/**",
    relativePath: ".rawr/routines",
  },
] as const;

const dependencyFields = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
] as const;

const NATIVE_HARNESS_PEER_IDS = ["elysia", "inngest"] as const;

function readJson(relativePath: string): JsonObject {
  const value: unknown = JSON.parse(readFileSync(path.join(workspaceRoot, relativePath), "utf8"));
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${relativePath} must contain a JSON object.`);
  }
  return value as JsonObject;
}

function readJsonc(relativePath: string): JsonObject {
  const parsed = parseConfigFileTextToJson(
    relativePath,
    readFileSync(path.join(workspaceRoot, relativePath), "utf8")
  );
  if (parsed.error !== undefined) {
    throw new Error(`${relativePath} must contain valid JSONC.`);
  }
  if (typeof parsed.config !== "object" || parsed.config === null || Array.isArray(parsed.config)) {
    throw new Error(`${relativePath} must contain a JSON object.`);
  }
  return parsed.config as JsonObject;
}

function repositoryFiles(): ReadonlySet<string> {
  const listed = execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
    {
      cwd: workspaceRoot,
      encoding: "utf8",
    }
  )
    .split("\0")
    .filter((file) => file.length > 0);
  const deleted = new Set(
    execFileSync("git", ["ls-files", "--deleted", "-z"], {
      cwd: workspaceRoot,
      encoding: "utf8",
    })
      .split("\0")
      .filter((file) => file.length > 0)
  );
  return new Set(listed.filter((file) => !deleted.has(file)));
}

function filesAtRoot(files: ReadonlySet<string>, root: string): readonly string[] {
  return [...files].filter((file) => file === root || file.startsWith(`${root}/`)).sort();
}

function frozenDocumentInventory(): readonly FrozenDocument[] {
  const records = execFileSync(
    "git",
    [
      "ls-tree",
      "-r",
      "-z",
      "--format=%(objecttype)%x09%(objectname)%x09%(path)",
      FROZEN_DOCUMENT_COMMIT,
      "--",
      FROZEN_DOCUMENT_SOURCE_ROOT,
    ],
    {
      cwd: workspaceRoot,
      encoding: "utf8",
    }
  )
    .split("\0")
    .filter((record) => record.length > 0);

  return records
    .map((record) => {
      const typeSeparator = record.indexOf("\t");
      const blobSeparator = record.indexOf("\t", typeSeparator + 1);
      if (typeSeparator === -1 || blobSeparator === -1) {
        throw new Error(`Unexpected git ls-tree record: ${record}`);
      }

      const objectType = record.slice(0, typeSeparator);
      const blobId = record.slice(typeSeparator + 1, blobSeparator);
      const sourcePath = record.slice(blobSeparator + 1);
      if (objectType !== "blob") {
        throw new Error(`Expected a blob at ${sourcePath}, received ${objectType}.`);
      }
      return { blobId, sourcePath };
    })
    .filter(({ sourcePath }) =>
      sourcePath.split("/").some((segment) => RETAINED_DOCUMENT_SEGMENTS.has(segment))
    )
    .map(({ blobId, sourcePath }) => ({
      blobId,
      destinationPath: `${RETAINED_DOCUMENT_DESTINATION_ROOT}/${sourcePath.slice(
        FROZEN_DOCUMENT_SOURCE_ROOT.length + 1
      )}`,
      sourcePath,
    }))
    .sort((left, right) => {
      if (left.destinationPath < right.destinationPath) return -1;
      if (left.destinationPath > right.destinationPath) return 1;
      return 0;
    });
}

function hashWorktreeFiles(relativePaths: readonly string[]): readonly string[] {
  if (relativePaths.length === 0) return [];

  return execFileSync("git", ["hash-object", "--no-filters", "--stdin-paths"], {
    cwd: workspaceRoot,
    encoding: "utf8",
    input: `${relativePaths.join("\n")}\n`,
  })
    .trimEnd()
    .split(/\r?\n/);
}

function structuredStrings(value: unknown): readonly string[] {
  if (typeof value === "string") {
    return [value];
  }
  if (Array.isArray(value)) {
    return value.flatMap(structuredStrings);
  }
  if (typeof value === "object" && value !== null) {
    return Object.entries(value).flatMap(([key, child]) => [key, ...structuredStrings(child)]);
  }
  return [];
}

function referencesIdentity(value: string, identity: string): boolean {
  const normalized = value.startsWith("./") ? value.slice(2) : value;
  return normalized === identity || normalized.startsWith(`${identity}/`);
}

function forbiddenIdentityReference(value: string): string | undefined {
  const normalized = value.replace(/^(?:npm|workspace):/u, "");
  return FORBIDDEN_PROJECT_AND_PACKAGE_IDS.find(
    (identity) => referencesIdentity(normalized, identity) || normalized.startsWith(`${identity}@`)
  );
}

function condemnedState(homeRoot: string, fixtureWorkspaceRoot: string): readonly string[] {
  return CONDEMNED_STATE_LOCATIONS.filter(({ base, relativePath }) =>
    existsSync(path.join(base === "home" ? homeRoot : fixtureWorkspaceRoot, relativePath))
  ).map(({ label }) => label);
}

describe("cumulative product-separation absence", () => {
  it("native Habitat refuses private imports but admits ready authoring and authorized owners", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "habitat-runtime-access-law-"));
    const rule = "require_process_runtime_access_owner";
    const packet = `.habitat/overlays/repository/rules/${rule}`;
    const allowed = {
      "apps/habitat/runtime/profiles/local.ts":
        'import { defineNodeFilesystemRuntimeProvider } from "@habitat-ai/resource-filesystem/providers/effect-platform-node";\n',
      "apps/example/src/profile.ts":
        'import { defineRuntimeProvider } from "@habitat-ai/sdk/runtime/providers";\nimport { Effect } from "effect";\n',
      "services/example/src/resource.ts":
        'export type { TelemetryResource } from "@habitat-ai/resource-telemetry";\n',
      "packages/core/sdk/src/assembly.ts": 'import "../../runtime/process-runtime/src/index";\n',
      "packages/core/runtime/process-runtime/src/assembly.ts":
        'import "../../substrate/effect/src/index";\n',
      "resources/telemetry/providers/opentelemetry-node/runtime.ts":
        'import "../../../../packages/core/runtime/definition/src/index";\n',
      "services/example/test/access.test.ts":
        'import "../../../packages/core/runtime/definition/src/index";\n',
      "plugins/agent/tools/example/fixtures/access.ts":
        'require("@habitat-ai/resource-telemetry/providers/opentelemetry-node");\n',
      "apps/example/dist/access.js":
        'require("@habitat-ai/resource-telemetry/providers/opentelemetry-node");\n',
      "services/example/src/documentation.ts":
        'const example = "import from packages/core/runtime/process-runtime";\n',
      "apps/example/src/import-options.ts":
        'void import("effect", { with: { note: "@habitat-ai/resource-telemetry/providers/opentelemetry-node" } });\n',
    };
    const forbidden = {
      "apps/unowned/runtime/profiles/local.ts":
        'import { provider } from "@habitat-ai/resource-filesystem/providers/effect-platform-node";\n',
      "apps/habitat/runtime/profiles/nested/helper.ts":
        'import { provider } from "@habitat-ai/resource-filesystem/providers/effect-platform-node";\n',
      "apps/habitat/runtime/profiles/private-runtime.ts":
        'import { provisionProcess } from "../../../../../packages/core/runtime/substrate/effect/src/index";\n',
      "apps/habitat/runtime/profiles/private-provider.ts":
        'import { provider } from "../../../../resources/filesystem/providers/effect-platform-node/index";\n',
      "apps/example/src/static.ts":
        'import { createProcessRuntime } from "../../../packages/core/runtime/process-runtime/src/index";\n',
      "services/example/src/reexport.ts":
        'export * from "../../../packages/core/runtime/definition/src/index";\n',
      "plugins/agent/tools/example/src/dynamic.ts":
        'void import("../../../../../packages/core/runtime/substrate/effect/src/index");\n',
      "services/example/src/required.ts":
        'require("@habitat-ai/resource-telemetry/providers/opentelemetry-node");\n',
      "apps/example/src/provider.ts":
        'export { acquireOpenTelemetryNode } from "../../../resources/telemetry/providers/opentelemetry-node/index";\n',
      "services/example/src/type-only.ts":
        'import type { ProcessRuntime } from "runtime-process-runtime";\n',
      "apps/example/src/dynamic-options.ts":
        'void import("@habitat-ai/resource-telemetry/providers/opentelemetry-node", { with: { type: "json" } });\n',
      "plugins/desktop/windows/example/src/view.tsx":
        'import "../../../../../packages/core/runtime/definition/src/index";\n',
    };
    async function addFiles(files: Readonly<Record<string, string>>) {
      for (const [relative, source] of Object.entries(files)) {
        await mkdir(path.dirname(path.join(root, relative)), { recursive: true });
        await writeFile(path.join(root, relative), source);
      }
    }
    async function check() {
      const child = Bun.spawn(
        [path.join(workspaceRoot, "node_modules/.bin/habitat"), "check", "--rule", rule],
        {
          cwd: root,
          env: { ...process.env, GRIT_TELEMETRY_DISABLED: "true", NO_COLOR: "1" },
          stdout: "pipe",
          stderr: "pipe",
        }
      );
      const timer = setTimeout(() => child.kill(), 25_000);
      const [exitCode, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]).finally(() => clearTimeout(timer));
      const result = JSON.parse(stdout) as {
        _tag: string;
        ok: boolean;
        applications: { status: string; findings: { path: string }[] }[];
      };
      expect(result._tag, stderr || stdout).toBe("Completed");
      return { exitCode, result };
    }
    try {
      await cp(path.join(workspaceRoot, packet), path.join(root, packet), { recursive: true });
      await symlink(path.join(workspaceRoot, "node_modules"), path.join(root, "node_modules"));
      await addFiles({
        ".habitat/index.json": JSON.stringify({
          schemaVersion: 2,
          ownerRoots: { habitat: "scripts/habitat" },
        }),
        "package.json": JSON.stringify({ name: "runtime-access-proof", private: true }),
        "scripts/habitat/project.json": JSON.stringify({ name: "habitat" }),
        ...allowed,
      });
      execFileSync("git", ["init", "--quiet"], { cwd: root });
      const positive = await check();
      expect(positive.exitCode).toBe(0);
      expect(positive.result.ok).toBe(true);
      expect(positive.result.applications).toHaveLength(1);
      expect(positive.result.applications[0].findings).toEqual([]);
      await addFiles(forbidden);
      const negative = await check();
      expect(negative.result.ok).toBe(false);
      expect(negative.result.applications[0].status).toBe("fail");
      expect(
        [...new Set(negative.result.applications[0].findings.map((finding) => finding.path))].sort()
      ).toEqual(Object.keys(forbidden).sort());
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 60_000);

  it("has exactly the admitted Nx projects at their canonical roots", async () => {
    const graph = await createProjectGraphAsync({ exitOnError: true });
    const projects = readProjectsConfigurationFromProjectGraph(graph).projects;
    const actualProjectIds = Object.keys(projects).sort();
    const expectedProjectIds = Object.keys(EXPECTED_PROJECT_ROOTS).sort();

    expect(actualProjectIds).toEqual(expectedProjectIds);
    expect(FORBIDDEN_PROJECT_AND_PACKAGE_IDS.filter((identity) => identity in projects)).toEqual(
      []
    );
    expect(
      Object.fromEntries(
        expectedProjectIds.map((projectId) => [projectId, projects[projectId]?.root])
      )
    ).toEqual(EXPECTED_PROJECT_ROOTS);
    // The root schedule runs `check` only; a project without it is never typechecked or policed.
    expect(
      Object.entries(projects)
        .filter(([, project]) => project.root !== "." && !("check" in (project.targets ?? {})))
        .map(([name]) => name)
    ).toEqual([]);
    expect(
      Object.entries(projects)
        .filter(([, project]) => project.root === "scripts/habitat")
        .map(([name]) => name)
    ).toEqual(["habitat"]);
    expect(projects.habitat?.tags).toEqual(["type:tool", "role:architecture-policy"]);
    expect(readJson("scripts/habitat/project.json")).not.toHaveProperty("projectType");
    expect(projects.habitat?.projectType).not.toBe("application");
    for (const [ownerProject, blueprint, blueprintVersion] of [
      ["@habitat-ai/cli", "app", 3],
      ["@habitat-ai/sdk", "terminal-sdk", 1],
      ["runtime-schema", "runtime-schema", 1],
    ] as const) {
      const project = EXPECTED_PROJECT_ROOTS[ownerProject];
      expect(
        parseToml(readFileSync(path.join(workspaceRoot, project, "habitat.toml"), "utf8"))
      ).toMatchObject({ ownerProject, blueprint, blueprintVersion, roots: { project } });
      const targets = projects[ownerProject]?.targets;
      expect(targets?.check?.dependsOn).toContain("check:policy");
      expect(targets?.["check:policy"]?.options).toMatchObject({
        command: `habitat check --owner ${ownerProject}`,
      });
    }
    expect(
      (graph.dependencies["runtime-schema"] ?? []).filter(({ target }) => target in graph.nodes)
    ).toEqual([]);
    expect(
      [
        ...new Set(
          (graph.dependencies["@habitat-ai/sdk"] ?? [])
            .map(({ target }) => target)
            .filter((target) => target in graph.nodes)
        ),
      ].sort()
    ).toEqual([...EXPECTED_SDK_DEPENDENCIES]);
    expect(
      (graph.dependencies["runtime-substrate-effect"] ?? [])
        .map(({ target }) => target)
        .filter((target) => target in graph.nodes)
        .sort()
    ).toEqual(["runtime-bootgraph", "runtime-compiler", "runtime-definition"]);
    expect(
      (graph.dependencies["runtime-harnesses"] ?? [])
        .map(({ target }) => target)
        .filter((target) => target in graph.nodes)
        .sort()
    ).toEqual(["runtime-compiler", "runtime-definition", "runtime-process-runtime"]);
    expect(
      (graph.dependencies["runtime-observation"] ?? [])
        .map(({ target }) => target)
        .filter((target) => target in graph.nodes)
        .sort()
    ).toEqual(["runtime-definition"]);
    expect(
      (graph.dependencies["runtime-mounting"] ?? [])
        .map(({ target }) => target)
        .filter((target) => target in graph.nodes)
        .sort()
    ).toEqual(["runtime-definition", "runtime-harnesses", "runtime-process-runtime"]);
    expect(
      (graph.dependencies["runtime-process-runtime"] ?? [])
        .map(({ target }) => target)
        .filter((target) => target in graph.nodes)
        .sort()
    ).toEqual([
      "runtime-compiler",
      "runtime-definition",
      "runtime-derivation",
      "runtime-substrate-effect",
    ]);
    expect(
      Object.entries(graph.dependencies)
        .filter(([, dependencies]) =>
          dependencies.some(({ target }) => target === "@habitat-ai/sdk")
        )
        .map(([source]) => source)
        .sort()
    ).toEqual([...EXPECTED_SDK_DEPENDENTS]);
    expect(
      graph.dependencies["@habitat-ai/agent-plugin-lifecycle-service"]?.map(({ target }) => target)
    ).not.toContain("runtime-schema");

    // The self-host composes ordinary SDK consumers; the topic must not import
    // the CLI back, and resource providers must not acquire a private SDK realm.
    const selfHostDependencies = {
      "@habitat-ai/cli": [
        "@habitat-ai/catalog-service",
        "@habitat-ai/plugin-agent-plugins",
        "@habitat-ai/plugin-authoring",
        "@habitat-ai/plugin-dev",
        "@habitat-ai/plugin-foundation",
        "@habitat-ai/resource-agent-plugin-package-output",
        "@habitat-ai/resource-child-process",
        "@habitat-ai/resource-content-workspace",
        "@habitat-ai/resource-filesystem",
        "@habitat-ai/resource-native-agent-provider",
        "@habitat-ai/resource-rule-evaluation",
        "@habitat-ai/resource-source-inventory",
        "@habitat-ai/resource-versioned-content",
        "@habitat-ai/sdk",
      ],
      "@habitat-ai/plugin-dev": ["@habitat-ai/dev-service", "@habitat-ai/sdk"],
      "@habitat-ai/dev-service": [
        "@habitat-ai/resource-child-process",
        "@habitat-ai/resource-filesystem",
        "@habitat-ai/sdk",
      ],
      "@habitat-ai/resource-child-process": ["@habitat-ai/resource-filesystem", "@habitat-ai/sdk"],
      "provider-child-process-effect-platform-node": [
        "@habitat-ai/resource-child-process",
        "@habitat-ai/resource-filesystem",
        "@habitat-ai/sdk",
      ],
      "@habitat-ai/plugin-foundation": ["@habitat-ai/catalog-service", "@habitat-ai/sdk"],
      "@habitat-ai/catalog-service": [
        "@habitat-ai/resource-filesystem",
        "@habitat-ai/resource-rule-evaluation",
        "@habitat-ai/resource-source-inventory",
        "@habitat-ai/sdk",
      ],
      "@habitat-ai/resource-filesystem": ["@habitat-ai/sdk"],
      "@habitat-ai/resource-rule-evaluation": ["@habitat-ai/sdk"],
      "@habitat-ai/resource-source-inventory": ["@habitat-ai/sdk"],
      "provider-filesystem-effect-platform-node": [
        "@habitat-ai/resource-filesystem",
        "@habitat-ai/sdk",
      ],
      "provider-rule-evaluation-grit-effect-platform-node": [
        "@habitat-ai/resource-rule-evaluation",
        "@habitat-ai/sdk",
      ],
      "provider-source-inventory-git-effect-platform-node": [
        "@habitat-ai/resource-source-inventory",
        "@habitat-ai/sdk",
      ],
    };
    for (const [owner, expected] of Object.entries(selfHostDependencies)) {
      expect(
        [
          ...new Set(
            (graph.dependencies[owner] ?? [])
              .map(({ target }) => target)
              .filter((target) => target in graph.nodes)
          ),
        ].sort()
      ).toEqual(expected);
    }

    const incomingRuntimeOwners = {
      "runtime-harnesses": ["@habitat-ai/sdk", "runtime-mounting"],
      "runtime-mounting": ["@habitat-ai/sdk"],
      "runtime-observation": ["@habitat-ai/sdk"],
      "runtime-process-runtime": ["@habitat-ai/sdk", "runtime-harnesses", "runtime-mounting"],
      "runtime-substrate-effect": ["@habitat-ai/sdk", "runtime-process-runtime"],
      "runtime-definition": [
        "@habitat-ai/resource-telemetry",
        "@habitat-ai/sdk",
        "provider-telemetry-opentelemetry-node",
        "runtime-compiler",
        "runtime-derivation",
        "runtime-harnesses",
        "runtime-mounting",
        "runtime-observation",
        "runtime-process-runtime",
        "runtime-substrate-effect",
      ],
      "provider-telemetry-opentelemetry-node": ["@habitat-ai/sdk"],
    };
    for (const [owner, expected] of Object.entries(incomingRuntimeOwners)) {
      expect(
        Object.entries(graph.dependencies)
          .filter(([, dependencies]) => dependencies.some(({ target }) => target === owner))
          .map(([source]) => source)
          .sort()
      ).toEqual(expected);
    }

    const sdkMetadata = graph.nodes["@habitat-ai/sdk"]?.data.metadata as
      | { readonly js?: { readonly isInPackageManagerWorkspaces?: unknown } }
      | undefined;
    expect(sdkMetadata?.js?.isInPackageManagerWorkspaces).toBe(true);

    const graphIdentityValues = [
      ...Object.keys(graph.nodes),
      ...Object.entries(graph.externalNodes ?? {}).flatMap(([nodeId, node]) => [
        nodeId,
        ...structuredStrings(node),
      ]),
      ...Object.entries(graph.dependencies).flatMap(([source, dependencies]) => [
        source,
        ...dependencies.map(({ target }) => target),
      ]),
    ];
    expect(
      graphIdentityValues.flatMap((value) => {
        const identity = forbiddenIdentityReference(value);
        return identity === undefined ? [] : [`${value}:${identity}`];
      })
    ).toEqual([]);
  }, 30_000);

  it("has no tracked predecessor source or active product-document path", () => {
    const files = repositoryFiles();
    const forbiddenRoots = [...FORBIDDEN_SOURCE_ROOTS, ...FORBIDDEN_DOCUMENT_ROOTS];
    const rootResidue = forbiddenRoots.flatMap((root) => filesAtRoot(files, root));
    const exactResidue = FORBIDDEN_DOCUMENT_PATHS.filter((file) => files.has(file));

    expect([...rootResidue, ...exactResidue]).toEqual([]);
  });

  it("preserves the exact frozen archive and quarantine document inventory", () => {
    const frozenTree = execFileSync("git", ["rev-parse", `${FROZEN_DOCUMENT_COMMIT}^{tree}`], {
      cwd: workspaceRoot,
      encoding: "utf8",
    }).trim();
    expect(frozenTree).toBe(FROZEN_DOCUMENT_TREE);

    const frozenDocuments = frozenDocumentInventory();
    expect(frozenDocuments).toHaveLength(EXPECTED_RETAINED_DOCUMENT_COUNT);

    const destinationPaths = frozenDocuments.map(({ destinationPath }) => destinationPath);
    expect(filesAtRoot(repositoryFiles(), RETAINED_DOCUMENT_DESTINATION_ROOT)).toEqual(
      destinationPaths
    );

    const expectedBlobIds = frozenDocuments.map(({ blobId }) => blobId);
    expect(hashWorktreeFiles(destinationPaths)).toEqual(expectedBlobIds);
  });

  it("removes the mixed rawr-core shell and preserves archived and canonical OpenSpec truth", () => {
    const files = repositoryFiles();
    expect(
      [
        "packages/core/package.json",
        "packages/core/project.json",
        "packages/core/tsconfig.json",
        "packages/core/tsconfig.build.json",
      ].filter((file) => files.has(file))
    ).toEqual([]);
    expect(filesAtRoot(files, "packages/core/src")).toEqual([]);
    expect(filesAtRoot(files, "packages/core/test")).toEqual([]);
    expect(
      filesAtRoot(files, "openspec/changes/archive/2026-09-06-realize-app-runtime-spine")
    ).toEqual(RETAINED_OPENSPEC_PATHS);
    expect(CANONICAL_OPENSPEC_PATHS.filter((file) => !files.has(file))).toEqual([]);
    expect(existsSync(path.join(workspaceRoot, "openspec/changes/realize-app-runtime-spine"))).toBe(
      false
    );
    expect(
      [
        "openspec/specs/legacy-membership-retirement/spec.md",
        "openspec/specs/mixed-plugin-lifecycle-retirement/spec.md",
        "openspec/specs/rawr-cli-application/spec.md",
      ].filter((file) => existsSync(path.join(workspaceRoot, file)))
    ).toEqual([]);
  });

  it("uses the private root identity and exposes no predecessor package identity", () => {
    const files = repositoryFiles();
    const rootPackage = readJson("package.json");
    expect({ name: rootPackage.name, private: rootPackage.private }).toEqual({
      name: "habitat-workspace",
      private: true,
    });
    expect(rootPackage.workspaces).toContain("packages/core/sdk");
    expect(rootPackage.workspaces).not.toContain("packages/core");
    const rootPackageDependencyFindings = dependencyFields.flatMap((field) => {
      if (field === "devDependencies") return [];
      const dependencies = rootPackage[field];
      if (
        typeof dependencies !== "object" ||
        dependencies === null ||
        Array.isArray(dependencies)
      ) {
        return [];
      }
      return NATIVE_HARNESS_PEER_IDS.filter((dependencyId) => dependencyId in dependencies).map(
        (dependencyId) => `package.json#${field}.${dependencyId}`
      );
    });

    const sdkPackage = readJson("packages/core/sdk/package.json");
    expect({ name: sdkPackage.name, repository: sdkPackage.repository }).toEqual({
      name: "@habitat-ai/sdk",
      repository: {
        type: "git",
        url: "git+https://github.com/rawr-ai/rawr-hq-template.git",
        directory: "packages/core/sdk",
      },
    });

    const lockfileText = readFileSync(path.join(workspaceRoot, "bun.lock"), "utf8");
    expect(
      FORBIDDEN_PROJECT_AND_PACKAGE_IDS.filter((identity) => lockfileText.includes(identity))
    ).toEqual([]);
    expect(lockfileText).not.toContain('"packages/core": {');
    expect(lockfileText).not.toMatch(/workspace:packages\/core(?=["\]])/u);

    const lockfile = readJsonc("bun.lock");
    const lockWorkspaces = lockfile.workspaces as JsonObject;
    const lockPackages = lockfile.packages as JsonObject;
    const rootLockWorkspace = lockWorkspaces[""];
    if (
      typeof rootLockWorkspace !== "object" ||
      rootLockWorkspace === null ||
      Array.isArray(rootLockWorkspace)
    ) {
      throw new Error("bun.lock must contain an object record for the root workspace importer.");
    }
    const rootLockDependencyFindings = dependencyFields.flatMap((field) => {
      if (field === "devDependencies") return [];
      const dependencies = (rootLockWorkspace as JsonObject)[field];
      if (
        typeof dependencies !== "object" ||
        dependencies === null ||
        Array.isArray(dependencies)
      ) {
        return [];
      }
      return NATIVE_HARNESS_PEER_IDS.filter((dependencyId) => dependencyId in dependencies).map(
        (dependencyId) => `bun.lock#workspaces[\"\"].${field}.${dependencyId}`
      );
    });
    expect([...rootPackageDependencyFindings, ...rootLockDependencyFindings]).toEqual([]);
    for (const peer of NATIVE_HARNESS_PEER_IDS) {
      const version = (sdkPackage.peerDependencies as JsonObject)[peer];
      expect(typeof version).toBe("string");
      expect((rootPackage.devDependencies as JsonObject)[peer]).toBe(version);
      expect(((rootLockWorkspace as JsonObject).devDependencies as JsonObject)[peer]).toBe(version);
    }
    const cliPackage = readJson("apps/habitat/package.json");
    expect(typeof sdkPackage.version).toBe("string");
    expect(cliPackage.version).toBe(sdkPackage.version);
    expect((cliPackage.dependencies as JsonObject)["@habitat-ai/sdk"]).toBe(sdkPackage.version);
    expect(lockWorkspaces["packages/core/sdk"]).toMatchObject({
      name: "@habitat-ai/sdk",
      version: sdkPackage.version,
    });
    expect(lockPackages["@habitat-ai/sdk"]).toEqual([
      "@habitat-ai/sdk@workspace:packages/core/sdk",
    ]);

    const catalogAuthority = (readJson("nx.json").namedInputs as JsonObject)
      .habitatCatalogAuthority;
    expect(catalogAuthority).toContain("{workspaceRoot}/packages/core/sdk/package.json");
    expect(catalogAuthority).toContain("{workspaceRoot}/packages/core/sdk/habitat-pack.json");
    expect(structuredStrings(catalogAuthority)).not.toContain(
      "{workspaceRoot}/packages/habitat-sdk/package.json"
    );

    const publishWorkflow = readFileSync(
      path.join(workspaceRoot, ".github/workflows/publish-habitat.yml"),
      "utf8"
    );
    expect(publishWorkflow).toContain("      - packages/core/sdk/**");
    expect(publishWorkflow).toContain("          packages/core/sdk/package.json");
    expect(publishWorkflow).not.toContain("packages/habitat-sdk");

    const tsconfigFindings = [...files]
      .filter((file) => /(?:^|\/)tsconfig(?:\.[^/]+)?\.json$/u.test(file))
      .sort()
      .flatMap((file) =>
        structuredStrings(readJsonc(file)).flatMap((value) => {
          const identity = forbiddenIdentityReference(value);
          return identity === undefined ? [] : [`${file}:${identity}`];
        })
      );
    expect(tsconfigFindings).toEqual([]);

    const findings: string[] = [];
    const packageManifests = [...files]
      .filter((file) => file === "package.json" || file.endsWith("/package.json"))
      .sort();
    for (const manifestPath of packageManifests) {
      const manifest = readJson(manifestPath);
      if (
        typeof manifest.name === "string" &&
        FORBIDDEN_PROJECT_AND_PACKAGE_IDS.includes(
          manifest.name as (typeof FORBIDDEN_PROJECT_AND_PACKAGE_IDS)[number]
        )
      ) {
        findings.push(`${manifestPath}#name=${manifest.name}`);
      }

      for (const field of dependencyFields) {
        const dependencies = manifest[field];
        if (
          typeof dependencies !== "object" ||
          dependencies === null ||
          Array.isArray(dependencies)
        ) {
          continue;
        }
        for (const dependencyId of Object.keys(dependencies)) {
          if (
            FORBIDDEN_EXPORT_IDENTITIES.some((identity) =>
              referencesIdentity(dependencyId, identity)
            )
          ) {
            findings.push(`${manifestPath}#${field}.${dependencyId}`);
          }
        }
      }

      for (const field of ["exports", "imports"] as const) {
        for (const value of structuredStrings(manifest[field])) {
          const identity = FORBIDDEN_EXPORT_IDENTITIES.find((candidate) =>
            referencesIdentity(value, candidate)
          );
          if (identity !== undefined) {
            findings.push(`${manifestPath}#${field}:${identity}`);
          }
        }
      }

      for (const field of ["bin", "scripts"] as const) {
        const commandMap = manifest[field];
        if (typeof commandMap !== "object" || commandMap === null || Array.isArray(commandMap)) {
          continue;
        }
        for (const commandName of Object.keys(commandMap)) {
          if (commandName === "rawr" || commandName.startsWith("rawr:")) {
            findings.push(`${manifestPath}#${field}.${commandName}`);
          }
        }
      }
    }

    expect(findings).toEqual([]);
  });

  it("omits every condemned command, alias, and owner from the built Oclif manifest", () => {
    const manifest = readJson("apps/habitat/oclif.manifest.json");
    const commands = manifest.commands;
    if (typeof commands !== "object" || commands === null || Array.isArray(commands)) {
      throw new Error("apps/habitat/oclif.manifest.json must contain a commands object.");
    }

    const ownerFindings: string[] = [];
    const commandIds = Object.entries(commands).flatMap(([manifestKey, value]) => {
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new Error(`Oclif command '${manifestKey}' must contain an object record.`);
      }
      const command = value as JsonObject;
      const aliases = Array.isArray(command.aliases) ? command.aliases : [];
      const hiddenAliases = Array.isArray(command.hiddenAliases) ? command.hiddenAliases : [];
      for (const field of ["pluginName", "pluginAlias"] as const) {
        const owner = command[field];
        if (typeof owner !== "string") continue;
        const forbiddenOwner = FORBIDDEN_PROJECT_AND_PACKAGE_IDS.find((identity) =>
          referencesIdentity(owner, identity)
        );
        if (forbiddenOwner !== undefined) {
          ownerFindings.push(`${manifestKey}#${field}:${forbiddenOwner}`);
        }
      }
      const declaredIds = [command.id, ...aliases, ...hiddenAliases];
      return [manifestKey, ...declaredIds]
        .filter((commandId): commandId is string => typeof commandId === "string")
        .map((commandId) => commandId.replaceAll(" ", ":"));
    });
    const residue = commandIds.filter(
      (commandId) =>
        !REAUTHORED_COMMAND_IDS.has(commandId) &&
        FORBIDDEN_COMMAND_IDS.some(
          (forbiddenId) => commandId === forbiddenId || commandId.startsWith(`${forbiddenId}:`)
        )
    );
    expect(residue).toEqual([]);
    expect(new Set(commandIds.filter((id) => REAUTHORED_COMMAND_IDS.has(id)))).toEqual(
      REAUTHORED_COMMAND_IDS
    );
    expect(ownerFindings).toEqual([]);
  });

  it("detects condemned state only inside a disposable fixture", async () => {
    const fixtureRoot = await mkdtemp(path.join(tmpdir(), "habitat-product-separation-"));
    const fixtureHome = path.join(fixtureRoot, "home");
    const fixtureWorkspace = path.join(fixtureRoot, "workspace");

    try {
      await Promise.all([
        mkdir(path.join(fixtureHome, ".rawr"), { recursive: true }),
        ...["hq", "journal", "security", "routines"].map((directory) =>
          mkdir(path.join(fixtureWorkspace, ".rawr", directory), { recursive: true })
        ),
      ]);
      await Promise.all([
        writeFile(path.join(fixtureHome, ".rawr/config.json"), "{}\n"),
        writeFile(path.join(fixtureWorkspace, "rawr.config.ts"), "export default {};\n"),
      ]);

      expect(condemnedState(fixtureHome, fixtureWorkspace)).toEqual(
        CONDEMNED_STATE_LOCATIONS.map(({ label }) => label)
      );
    } finally {
      await rm(fixtureRoot, { force: true, recursive: true });
    }
  });
});
