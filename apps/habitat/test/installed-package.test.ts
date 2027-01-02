import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  appendFile,
  chmod,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ProjectGraph } from "@nx/devkit";
import semver from "semver";
import { parse as parseToml, stringify as stringifyToml } from "smol-toml";
import * as ts from "typescript";
import runServer from "verdaccio";
import {
  afterAll,
  aroundEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  type TestContext,
} from "vitest";
import { globalCliInstallArgs } from "../src/lib/version-check.js";
import type { RequiredPolicy } from "../src/nx/required-policy.js";
import { verifyAgentPluginNativeLifecycle } from "./support/agent-plugin-native-matrix.js";
import {
  assertAgentPluginTrace,
  receiveAgentPluginTelemetry,
  runAgentPluginCommand,
} from "./support/agent-plugin-telemetry-matrix.js";
import { verifyInstalledCodexSkillPreview } from "./support/codex-skill-preview.js";
import {
  verifyDevRepository,
  verifyDevStack,
  verifyDevWorktrees,
} from "./support/dev-native-matrix.js";
import { globalChildPath } from "./support/global-child-path.js";
import { verifyInstalledLocalList } from "./support/installed-agent-plugin-list.js";
import { verifyInstalledAntigravity } from "./support/installed-antigravity.js";
import { prepareInstalledExample } from "./support/installed-example.js";
import { assertPackedServiceClients } from "./support/installed-service-clients.js";
import { prepareInstalledServicePorts } from "./support/installed-service-ports.js";
import {
  buildNativeRuntimeFixture,
  nativeRuntimeScenarios,
  verifyNativeRuntimeScenario,
} from "./support/oclif-runtime-matrix.js";
import {
  HABITAT_ACCEPTANCE_NPM_GUARD_DIR_ENV,
  preparePrepublicationMigrationGuardEnvironment,
} from "./support/prepublication-migration-guard.js";
import { assertInstalledQualifiedGenerators } from "./support/qualified-generator-matrix.js";
import { readWorkspaceReleaseVersion } from "./support/release-candidate.js";
import { declareFixtureSources } from "./support/repository-sources.js";
import { consumerNxCache } from "./support/run-command.js";
import { spawnInstalledCommand } from "./support/spawn-installed-command.js";

type CommandResult = Readonly<{
  exitCode: number;
  stderr: string;
  stdout: string;
}>;

type PublicProduct = Readonly<{
  filename: string;
  name: "@habitat-ai/cli" | "@habitat-ai/sdk";
  root: string;
  version: string;
}>;

type PackedProductManifest = Readonly<Record<string, unknown>>;

type PackedCandidateArtifact = Readonly<{
  bytes: Buffer;
  integrity: string;
  path: string;
}>;

const FIXTURE_PREFIX = ".habitat-installed-package-";
const PUBLIC_NPM_REGISTRY = "https://registry.npmjs.org";
const ABSENT_VENDOR_PACKAGES = ["elysia", "inngest"] as const;
const PACKAGE_DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "peerDependenciesMeta",
  "optionalDependencies",
  "bundledDependencies",
  "bundleDependencies",
] as const;
const PACKAGE_LOAD_PATH_FIELDS = [
  "exports",
  "imports",
  "main",
  "module",
  "browser",
  "bin",
  "types",
  "typesVersions",
] as const;
const PUBLIC_JAVASCRIPT_EXPORTS = {
  "@habitat-ai/cli": [
    "@habitat-ai/cli/command",
    "@habitat-ai/cli/host",
    "@habitat-ai/cli/nx-check",
    "@habitat-ai/cli/nx-plugin",
  ],
  "@habitat-ai/sdk": [
    "@habitat-ai/sdk",
    "@habitat-ai/sdk/app",
    "@habitat-ai/sdk/effect",
    "@habitat-ai/sdk/effect/context",
    "@habitat-ai/sdk/effect/wrap",
    "@habitat-ai/sdk/execution",
    "@habitat-ai/sdk/service",
    "@habitat-ai/sdk/service/schema",
    "@habitat-ai/sdk/plugins/server",
    "@habitat-ai/sdk/plugins/server/effect",
    "@habitat-ai/sdk/plugins/server/local",
    "@habitat-ai/sdk/plugins/server/mcp",
    "@habitat-ai/sdk/plugins/async",
    "@habitat-ai/sdk/plugins/async/effect",
    "@habitat-ai/sdk/plugins/web",
    "@habitat-ai/sdk/plugins/web/effect",
    "@habitat-ai/sdk/plugins/cli",
    "@habitat-ai/sdk/plugins/cli/effect",
    "@habitat-ai/sdk/plugins/cli/schema",
    "@habitat-ai/sdk/plugins/cli/oclif",
    "@habitat-ai/sdk/plugins/agent",
    "@habitat-ai/sdk/plugins/agent/effect",
    "@habitat-ai/sdk/plugins/agent/schema",
    "@habitat-ai/sdk/plugins/desktop",
    "@habitat-ai/sdk/plugins/desktop/effect",
    "@habitat-ai/sdk/runtime/harnesses",
    "@habitat-ai/sdk/runtime/harnesses/desktop",
    "@habitat-ai/sdk/runtime/harnesses/elysia",
    "@habitat-ai/sdk/runtime/harnesses/inngest",
    "@habitat-ai/sdk/runtime/harnesses/local",
    "@habitat-ai/sdk/runtime/harnesses/mcp",
    "@habitat-ai/sdk/runtime/harnesses/web",
    "@habitat-ai/sdk/runtime/observation",
    "@habitat-ai/sdk/runtime/resources",
    "@habitat-ai/sdk/runtime/providers",
    "@habitat-ai/sdk/runtime/providers/effect",
    "@habitat-ai/sdk/runtime/profiles",
    "@habitat-ai/sdk/runtime/derivation",
    "@habitat-ai/sdk/runtime/schema",
    "@habitat-ai/sdk/telemetry",
    "@habitat-ai/sdk/testing/mcp",
  ],
} as const satisfies Readonly<Record<PublicProduct["name"], readonly string[]>>;
// Expected independently of the producer manifest and the copy step.
const EXPECTED_PACK_GROUPS = [
  { id: "app", versions: [1, 2, 3], placement: { roots: ["apps/*"] } },
  { id: "package", versions: [1, 2, 3, 4], placement: { roots: ["packages/*"] } },
  {
    id: "plugin",
    versions: [1, 2],
    placement: {
      roots: [
        "plugins/agent/channels/*",
        "plugins/agent/shell/*",
        "plugins/agent/tools/*",
        "plugins/async/consumers/*",
        "plugins/async/schedules/*",
        "plugins/async/workflows/*",
        "plugins/desktop/background/*",
        "plugins/desktop/menubar/*",
        "plugins/desktop/windows/*",
        "plugins/server/api/*",
        "plugins/server/internal/*",
        "plugins/server/local/*",
        "plugins/server/mcp/*",
        "plugins/web/app/*",
      ],
    },
  },
  { id: "plugin-cli-topic", versions: [1, 2, 3], placement: { roots: ["plugins/cli/topics/*"] } },
  { id: "plugin-nx", versions: [1], placement: "tooling" },
  { id: "provider", versions: [1], placement: { parent: "resource", roots: ["providers/*"] } },
  { id: "resource", versions: [1, 2, 3], placement: { roots: ["resources/*"] } },
  {
    id: "runtime-bootgraph",
    versions: [1, 2],
    placement: { roots: ["packages/core/runtime/bootgraph"] },
  },
  {
    id: "runtime-compiler",
    versions: [1, 2],
    placement: { roots: ["packages/core/runtime/compiler"] },
  },
  {
    id: "runtime-definition",
    versions: [1, 2, 3],
    placement: { roots: ["packages/core/runtime/definition"] },
  },
  {
    id: "runtime-derivation",
    versions: [1, 2, 3],
    placement: { roots: ["packages/core/runtime/derivation"] },
  },
  {
    id: "runtime-harnesses",
    versions: [1, 2, 3, 4, 5, 6, 7],
    placement: { roots: ["packages/core/runtime/harnesses"] },
  },
  {
    id: "runtime-mounting",
    versions: [1, 2],
    placement: { roots: ["packages/core/runtime/mounting"] },
  },
  {
    id: "runtime-observation",
    versions: [1],
    placement: { roots: ["packages/core/runtime/observation"] },
  },
  {
    id: "runtime-process-runtime",
    versions: [1, 2],
    placement: { roots: ["packages/core/runtime/process-runtime"] },
  },
  { id: "runtime-schema", versions: [1], placement: { roots: ["packages/core/runtime/schema"] } },
  {
    id: "runtime-substrate-effect",
    versions: [1],
    placement: { roots: ["packages/core/runtime/substrate/effect"] },
  },
  {
    id: "service",
    versions: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
    placement: { roots: ["services/*", "services/*/*"] },
  },
  { id: "terminal-sdk", versions: [1], placement: { roots: ["packages/core/sdk"] } },
] as const;
const PACKED_BLUEPRINT_DIRECTORIES = EXPECTED_PACK_GROUPS.map(({ id }) => id);
const EXPECTED_PACK_MEMBERS = EXPECTED_PACK_GROUPS.flatMap(({ id, versions }) =>
  versions.map((version) => ({
    id,
    version,
    path: `dist/blueprints/${id}/${version === 1 ? "" : `versions/${version}/`}blueprint.toml`,
  }))
);
const RUNTIME_BOOTGRAPH_V1_CLOSURE = [
  "runtime-bootgraph/blueprint.toml",
  "runtime-bootgraph/skill.md",
  "runtime-bootgraph/structure.toml",
] as const;
const RUNTIME_COMPILER_V1_CLOSURE = [
  "runtime-compiler/blueprint.toml",
  "runtime-compiler/skill.md",
  "runtime-compiler/structure.toml",
] as const;
const RUNTIME_POLICY_SUCCESSORS = [
  { id: "runtime-bootgraph", version: 2 },
  { id: "runtime-compiler", version: 2 },
  { id: "runtime-definition", version: 3 },
  { id: "runtime-derivation", version: 3 },
] as const;

// Multiple runtime versions share one workspace. Each still runs its own laws.
const MISPLACED_FIXTURE_ROOTS = [
  "packages/resource-v2-acceptance",
  "packages/resource-v3-acceptance",
  "packages/runtime-bootgraph-acceptance",
  "packages/runtime-compiler-acceptance",
  "packages/runtime-definition-acceptance",
  "packages/runtime-derivation-acceptance",
  "packages/runtime-harnesses-v4-acceptance",
  "packages/runtime-harnesses-v5-acceptance",
  "packages/runtime-harnesses-v6-acceptance",
  "packages/runtime-harnesses-v7-acceptance",
  ...RUNTIME_POLICY_SUCCESSORS.map(({ id }) => `packages/${id}-successor-acceptance`),
];

function expectFixturePlacements(report: { readonly placementIssues: readonly unknown[] }) {
  const misplaced = (path: string, message: RegExp) =>
    expect.objectContaining({
      path,
      code: "authority-project-placement",
      message: expect.stringMatching(message),
    });
  const expected = [
    ...MISPLACED_FIXTURE_ROOTS.map((path) => misplaced(path, /\S/u)),
    // The native caller and the Grit subject have Nx projects but no Habitat selections.
    misplaced("apps/caller/cold-service-client.mjs", /selected app .*habitat\.toml/u),
    misplaced("packages/grit-compatibility/src/visible.ts", /selected package .*habitat\.toml/u),
    // Neither a custom check command nor local Grit selection owns a source file.
    ...[
      "hook-check.mjs",
      "tools/hook-check/src/index.ts",
      "tools/root-pattern-acceptance/src/included.ts",
      "tools/root-pattern-acceptance/test/excluded.ts",
    ].map((path) => expect.objectContaining({ path, code: "authority-unowned-source" })),
  ];
  expect(report.placementIssues).toEqual(expect.arrayContaining(expected));
  expect(report.placementIssues).toHaveLength(expected.length);
}

function expectPassingApplications(report: {
  readonly applications: readonly { readonly status: string }[];
}) {
  expect(
    report.applications.filter(({ status }) => status !== "pass" && status !== "advisory-findings")
  ).toEqual([]);
}

// Preserve the previously unpinned closures from main 374149800 before successor selection.
const IMMUTABLE_RUNTIME_PREDECESSOR_SHA256 = {
  "runtime-bootgraph/blueprint.toml":
    "7e460b85464ed04bf8535e11f883afa6793cac12dd111685842f4cebd915b5e1",
  "runtime-bootgraph/skill.md": "f5cca109372ab247df1b3014c6003538a6f4837ac66bb3f18a1280fdc1612e00",
  "runtime-bootgraph/structure.toml":
    "fa01ee1b8f6bc059edb75dfacbf8ff748a06927bdf13bf01a07c225fdf3825cf",
  "runtime-compiler/blueprint.toml":
    "2d822d45b11b526b9e232addbdc8d55d365c29231cca46dee0fa328ad173441f",
  "runtime-compiler/skill.md": "aaee59a527d8825ead3d18c8ebd92609bef52ee46e3ed007686024158b0c74c1",
  "runtime-compiler/structure.toml":
    "4a2d735d635defd85c434267a321381f6195ec9f70e5d301d5f1fdc21aa3e1d6",
  "runtime-definition/versions/2/blueprint.toml":
    "c40bcebd550f9383216a3d1d986f3d430b2adcd769fe486c936e048a0c4ec1a2",
  "runtime-definition/versions/2/structure.toml":
    "88cd2788203fb6b797335163de4e404664e3b45d7e77286c307b494a5ddfda17",
  "runtime-derivation/versions/2/blueprint.toml":
    "84febbcd5a95c1b070ddcdc94680723a082c2c0b7459a5322060cf3edfc4d63c",
  "runtime-derivation/versions/2/structure.toml":
    "b10b9ff8ef126a8262df217f1a402ebc5475ff77a80370b7454fb8e802e24fbb",
} as const;
const RUNTIME_DERIVATION_RUNTIME_EXPORTS = [
  "PortableRuntimePlanArtifactSchema",
  "decodePortableRuntimePlanArtifact",
  "deriveRuntimeArtifacts",
] as const;
const RUNTIME_DERIVATION_TYPE_EXPORTS = [
  "DerivationFinding",
  "DerivedRoleSurfaceIndex",
  "ExecutionDescriptorRef",
  "ExecutionDescriptorTable",
  "NormalizedAppDefinition",
  "NormalizedPluginDefinition",
  "NormalizedPluginIdentity",
  "NormalizedResourceRequirementIdentity",
  "NormalizedRuntimeProfile",
  "NormalizedRuntimeTopology",
  "NormalizedRuntimeTopologyEdge",
  "NormalizedSemanticDependency",
  "NormalizedServiceDependency",
  "NormalizedServiceUse",
  "NormalizedSurfaceRequirement",
  "PortableRuntimePlanArtifact",
  "ProviderSelection",
  "ResourceRequirement",
  "RuntimeDerivationInput",
  "RuntimeDerivationResult",
  "ServiceBindingPlan",
  "SurfaceRuntimePlan",
  "WebRouteModuleRef",
  "WebRouteModuleTable",
  "WebRouteModuleTableEntry",
  "WorkflowDispatcherDescriptor",
] as const;
const IMMUTABLE_PROJECT_BLUEPRINT_V1_SHA256 = {
  "app/blueprint.toml": "897149c9bcd188d959222fad314372bebcc31e4c835c8a6ae906bd40b153b776",
  "app/skill.md": "244846de684e4f8cdbb2c1c0ab3a93010914e1031ce7b791443d84fb2cd2e254",
  "app/structure.toml": "39353121c563732527f9ba49b6b081feb9e83402dbf4952a1750323138ce8165",
  "package/blueprint.toml": "e8d8939e15b9c160103c40e0e5f3cb3f83beba2e47092bbf018d3b2d259cf221",
  "package/skill.md": "4faa59232ef7ccb070a2c347eae60aac84a5c794c9de7d9adfe7926a520cd4f5",
  "package/structure.toml": "f6eca5ce8e2ced94aa2d5fb45bb4e0cab06a1d48bd27b7038a1ec0e2c246d64d",
  "plugin/blueprint.toml": "42c0ce8d50fcf658e36e95e22dc8ad31c28b31dab8743e418a4e05a34ac765b8",
  "plugin/skill.md": "7b1b9e58f60d3e3b95a19b93d18afa8e1f7dcc0afb10e11cc299d73ac2c088f3",
  "plugin/structure.toml": "607a8fcc3ae3f8499d043c2ed850213a0d4eb8e63be52441d4d6f094854f00c9",
  "terminal-sdk/blueprint.toml": "69277a5b4099e886e2ea8c51e38dd0e89750833c4aebda5532db180fc8e85263",
  "terminal-sdk/structure.toml": "de64988caf2e2fc4e103932064d927c0ed0a18cbc2294cc2e5045cc80d40e190",
} as const;
const RUNTIME_DEFINITION_CLOSURES = {
  runtimeDefinition1: {
    excludedInventoryPrefixes: ["versions/"],
    files: [
      "runtime-definition/blueprint.toml",
      "runtime-definition/skill.md",
      "runtime-definition/structure.toml",
    ],
    inventoryRoot: "runtime-definition",
    sha256: {
      "runtime-definition/blueprint.toml":
        "6d4d741d07289a3e8f2d2c433deded004a2f955b1be59c1b778f3311b359040c",
      "runtime-definition/skill.md":
        "c8ed34639a1c22aac41d4d7957e6462a452980984c29f36d99cf80296c1e9029",
      "runtime-definition/structure.toml":
        "873fc84965ee72ae0297a884bf0036aa8e3af6b89193e158c175038a42572b6d",
    },
  },
  runtimeDefinition2: {
    excludedInventoryPrefixes: [],
    files: [
      "runtime-definition/versions/2/blueprint.toml",
      "runtime-definition/versions/2/structure.toml",
    ],
    inventoryRoot: "runtime-definition/versions/2",
  },
} as const;
const RUNTIME_DERIVATION_CLOSURES = {
  runtimeDerivation1: {
    excludedInventoryPrefixes: ["versions/"],
    files: [
      "runtime-derivation/blueprint.toml",
      "runtime-derivation/skill.md",
      "runtime-derivation/structure.toml",
    ],
    inventoryRoot: "runtime-derivation",
    sha256: {
      "runtime-derivation/blueprint.toml":
        "1d12c5cfa64ffc7f07226a3d1eb227d68f2525c4a1dec1c05ade8419e774049e",
      "runtime-derivation/skill.md":
        "eee577a525167ff0cda0025d409bf51f4b31647df17538abe844cb56d7091b91",
      "runtime-derivation/structure.toml":
        "3b967abc5e303d436712828cbcae1591be2d62c272f446c0a9e998061cca32ea",
    },
  },
  runtimeDerivation2: {
    excludedInventoryPrefixes: [],
    files: [
      "runtime-derivation/versions/2/blueprint.toml",
      "runtime-derivation/versions/2/structure.toml",
    ],
    inventoryRoot: "runtime-derivation/versions/2",
  },
} as const;
const IMMUTABLE_SERVICE_CLOSURES = {
  service1: {
    excludedInventoryPrefixes: ["versions/"],
    files: [
      "service/README.md",
      "service/blueprint.toml",
      "service/components/contract/authority.md",
      "service/components/contract/composition.md",
      "service/components/funnel/context.md",
      "service/components/funnel/effect-bridge.md",
      "service/components/funnel/router.md",
      "service/components/funnel/source-boundary.md",
      "service/components/spine/client-lineage.md",
      "service/components/spine/public-face.md",
      "service/skill.md",
      "service/structure.toml",
    ],
    inventoryRoot: "service",
    sha256: "08c4e3bdbc936ddde1ee32706ced327eb17a7d46f03fb6da36985861af34d99e",
  },
  service2: {
    excludedInventoryPrefixes: [],
    files: [
      "service/versions/2/blueprint.toml",
      "service/versions/2/components/contract/authority.md",
      "service/versions/2/components/contract/composition.md",
      "service/versions/2/components/funnel/context.md",
      "service/versions/2/components/funnel/effect-bridge.md",
      "service/versions/2/components/funnel/router.md",
      "service/versions/2/components/funnel/source-boundary.md",
      "service/versions/2/components/spine/client-lineage.md",
      "service/versions/2/components/spine/public-face.md",
      "service/versions/2/structure.toml",
    ],
    inventoryRoot: "service/versions/2",
    sha256: "2a94d39de52bbb8bf80f54342b41e8b8a0f5f93730bfb6b940a5ef8ec7d543e4",
  },
  service3: {
    excludedInventoryPrefixes: [],
    files: [
      "service/versions/3/blueprint.toml",
      "service/versions/3/components/contract/authority.md",
      "service/versions/3/components/contract/composition.md",
      "service/versions/3/components/funnel/context.md",
      "service/versions/3/components/funnel/effect-bridge.md",
      "service/versions/3/components/funnel/router.md",
      "service/versions/3/components/funnel/source-boundary.md",
      "service/versions/3/components/spine/client-lineage.md",
      "service/versions/3/components/spine/public-face.md",
      "service/versions/3/structure.toml",
    ],
    inventoryRoot: "service/versions/3",
    sha256: "d4b8ddf91e8fafb2799d094a445af367698856f2ff3ad6298f4dd6ef666d7cd6",
  },
  service4: {
    excludedInventoryPrefixes: [],
    files: [
      "service/versions/4/blueprint.toml",
      "service/versions/4/components/contract/authority.md",
      "service/versions/4/components/contract/composition.md",
      "service/versions/4/components/funnel/context.md",
      "service/versions/4/components/funnel/effect-bridge.md",
      "service/versions/4/components/funnel/router.md",
      "service/versions/4/components/funnel/source-boundary.md",
      "service/versions/4/components/spine/client-lineage.md",
      "service/versions/4/components/spine/public-face.md",
      "service/versions/4/structure.toml",
    ],
    inventoryRoot: "service/versions/4",
    sha256: "a18ecd4c93477f1528920a34ed667a39c730b7978bacf33bd39d62996a003118",
  },
  service5: {
    excludedInventoryPrefixes: [],
    files: [
      "service/versions/5/blueprint.toml",
      "service/versions/5/components/contract/authority.md",
      "service/versions/5/components/contract/composition.md",
      "service/versions/5/components/funnel/context.md",
      "service/versions/5/components/funnel/effect-bridge.md",
      "service/versions/5/components/funnel/router.md",
      "service/versions/5/components/funnel/source-boundary.md",
      "service/versions/5/components/spine/client-lineage.md",
      "service/versions/5/components/spine/public-face.md",
      "service/versions/5/structure.toml",
    ],
    inventoryRoot: "service/versions/5",
    sha256: "0725eea42d9d447627cfd7a0aacfa3089228c4de9d266e0787e97669521b8051",
  },
  service6: {
    excludedInventoryPrefixes: [],
    files: [
      "service/versions/6/blueprint.toml",
      "service/versions/6/components/contract/authority.md",
      "service/versions/6/components/contract/composition.md",
      "service/versions/6/components/funnel/context.md",
      "service/versions/6/components/funnel/effect-bridge.md",
      "service/versions/6/components/funnel/router.md",
      "service/versions/6/components/funnel/source-boundary.md",
      "service/versions/6/components/spine/client-lineage.md",
      "service/versions/6/components/spine/public-face.md",
      "service/versions/6/structure.toml",
    ],
    inventoryRoot: "service/versions/6",
    sha256: "61cece2c813f09c8d6757cc4ba8b4ebebf33e12c29f4820edd9fd2c371b58e1c",
  },
} as const;
const IMMUTABLE_RUNTIME_HARNESS_CLOSURES = {
  runtimeHarnesses1: {
    excludedInventoryPrefixes: ["versions/"],
    files: [
      "runtime-harnesses/blueprint.toml",
      "runtime-harnesses/runtime_harnesses_v1_imports.md",
      "runtime-harnesses/skill.md",
      "runtime-harnesses/structure.toml",
    ],
    inventoryRoot: "runtime-harnesses",
    sha256: "e681560886761cc8baa49ea6b4f4f64e7713013ad17f92cc219bbc4271aa32c9",
  },
  runtimeHarnesses2: {
    excludedInventoryPrefixes: [],
    files: [
      "runtime-harnesses/versions/2/blueprint.toml",
      "runtime-harnesses/versions/2/runtime_harnesses_v2_imports.md",
      "runtime-harnesses/versions/2/structure.toml",
    ],
    inventoryRoot: "runtime-harnesses/versions/2",
    sha256: "aff118c42b223f38d7d810b3ab158dcf1b3cb0dbb9bc53bc471791f72381ea58",
  },
  runtimeHarnesses3: {
    excludedInventoryPrefixes: [],
    files: [
      "runtime-harnesses/versions/3/blueprint.toml",
      "runtime-harnesses/versions/3/runtime_harnesses_v3_imports.md",
      "runtime-harnesses/versions/3/structure.toml",
    ],
    inventoryRoot: "runtime-harnesses/versions/3",
    sha256: "e18dfcfd32306e95223117b07f49fbbe219918afee0c50ef2b50299dafbbe000",
  },
} as const;
const GENERATED_SERVICE_INVENTORY = [
  "AGENTS.md",
  "habitat.toml",
  "package.json",
  "project.json",
  "src/client.ts",
  "src/service/base.ts",
  "src/service/contract.ts",
  "src/service/impl.ts",
  "src/service/modules/greeting/AGENTS.md",
  "src/service/modules/greeting/contract/greet.ts",
  "src/service/modules/greeting/contract/index.ts",
  "src/service/modules/greeting/module.ts",
  "src/service/modules/greeting/router.ts",
  "src/service/modules/greeting/router/greet.ts",
  "src/service/router.ts",
  "tsconfig.build.json",
  "tsconfig.json",
] as const;
// Nx rejects shared writable ancestors. Keep Antigravity outside any tree with ambient .agents.
const temporaryParent = await realpath(
  process.platform === "darwin"
    ? process.env.TMPDIR ||
        execFileSync("/usr/bin/getconf", ["DARWIN_USER_TEMP_DIR"], { encoding: "utf8" }).trim()
    : homedir()
);
const workspaceRoot = fileURLToPath(new URL("../../..", import.meta.url));
const gitLocalEnvironmentVariables = execFileSync("git", ["rev-parse", "--local-env-vars"], {
  cwd: workspaceRoot,
  encoding: "utf8",
})
  .trim()
  .split("\n")
  .filter((name) => name.length > 0);
const CANDIDATE_VERSION = readWorkspaceReleaseVersion(workspaceRoot);
const publishedRegistryVersion = process.env.HABITAT_ACCEPTANCE_REGISTRY_VERSION?.trim();
if (publishedRegistryVersion !== undefined && publishedRegistryVersion !== CANDIDATE_VERSION) {
  throw new Error(
    "HABITAT_ACCEPTANCE_REGISTRY_VERSION must equal the SDK and CLI package versions."
  );
}
const acceptanceExportDir = process.env.HABITAT_ACCEPTANCE_EXPORT_DIR?.trim();
const acceptanceExportCommit = process.env.HABITAT_ACCEPTANCE_EXPORT_COMMIT?.trim();
if (acceptanceExportDir !== undefined) {
  if (acceptanceExportDir.length === 0) {
    throw new Error("HABITAT_ACCEPTANCE_EXPORT_DIR must be a non-empty path when set.");
  }
  if (publishedRegistryVersion !== undefined) {
    throw new Error(
      "HABITAT_ACCEPTANCE_EXPORT_DIR cannot be combined with HABITAT_ACCEPTANCE_REGISTRY_VERSION."
    );
  }
  if (!acceptanceExportCommit || !/^[0-9a-f]{40}$/u.test(acceptanceExportCommit)) {
    throw new Error(
      "HABITAT_ACCEPTANCE_EXPORT_COMMIT must be a 40-character lowercase hex SHA when exporting a release handoff."
    );
  }
}
const products: readonly PublicProduct[] = [
  {
    filename: `habitat-ai-sdk-${CANDIDATE_VERSION}.tgz`,
    name: "@habitat-ai/sdk",
    root: "packages/core/sdk",
    version: CANDIDATE_VERSION,
  },
  {
    filename: `habitat-ai-cli-${CANDIDATE_VERSION}.tgz`,
    name: "@habitat-ai/cli",
    root: "apps/habitat",
    version: CANDIDATE_VERSION,
  },
];

let acceptanceRoot = "";
let consumerRoot = "";
let localRegistry: Server | undefined;
const commandSignal = new AsyncLocalStorage<AbortSignal>();
const pendingCommands = new Set<{
  readonly cancel: (reason: unknown) => void;
  readonly closed: Promise<void>;
}>();
let commandsClosed = false;
const originalRegistryEnvironment = new Map(
  [
    "BUN_CONFIG_REGISTRY",
    "BUN_CONFIG_TOKEN",
    "NPM_CONFIG_REGISTRY",
    "NPM_CONFIG_TOKEN",
    "NPM_CONFIG_USERCONFIG",
    "npm_config_registry",
    "npm_config_token",
  ].map((name) => [name, process.env[name]])
);
const installVersion = publishedRegistryVersion ?? CANDIDATE_VERSION;
const CURRENT_NX_VERSION = "24.2.1";
const AFFECTED_CI = "nx affected -t build,check,test,check:policy";
const policyRuntimeInputs = [
  { runtime: expect.stringContaining("GIT_INDEX_FILE") },
  { externalDependencies: ["@habitat-ai/cli"] },
  { json: "{workspaceRoot}/bun.lock", excludeFields: ["workspaces"] },
  { json: "{workspaceRoot}/bun.lock", fields: ["workspaces."] },
  { fileset: "{workspaceRoot}/bunfig.toml", includeIgnored: true },
  { fileset: "{workspaceRoot}/package.json" },
  { env: "HABITAT_COMMAND_TIMEOUT_MS" },
  { env: "NX_WORKSPACE_ROOT_PATH" },
  { env: "HABITAT/observation" },
];
const policyCatalogInputs = [
  "{workspaceRoot}/**/habitat.toml",
  "{workspaceRoot}/.habitat/**/rule.json",
  "{workspaceRoot}/.habitat/blueprints/*/blueprint.toml",
  "{workspaceRoot}/.habitat/blueprints/*/versions/*/blueprint.toml",
  "{workspaceRoot}/.habitat/index.json",
].map((fileset) => ({ fileset }));
const gritExecutableInput = { env: "HABITAT/grit" };
const subjectObservationInput = {
  env: expect.stringMatching(/^HABITAT\/subject\/[a-f0-9]+$/),
};

aroundEach((runTest, { signal }) => commandSignal.run(signal, runTest));

beforeAll(async () => {
  acceptanceRoot = await realpath(await mkdtemp(path.join(temporaryParent, FIXTURE_PREFIX)));
  consumerRoot = path.join(acceptanceRoot, "consumer");
  await mkdir(path.join(acceptanceRoot, "packages"), { recursive: true });
  await Promise.all(
    ["cache", "config", "data", "home", "public-config", "tmp"].map((directory) =>
      mkdir(path.join(acceptanceRoot, "runtime", directory), { recursive: true })
    )
  );
  await writeFile(
    path.join(acceptanceRoot, "runtime", "public-config", ".npmrc"),
    `registry=${PUBLIC_NPM_REGISTRY}/\n`
  );
  await mkdir(consumerRoot, { recursive: true });
  const packedProducts = await packPublicProducts();
  if (publishedRegistryVersion === undefined) {
    const registryUrl = await startCandidateRegistry();
    await publishCandidateProducts(registryUrl, packedProducts);
    await exportAcceptedCandidateHandoff(packedProducts);
  }
  await createConsumer();
  await installConsumer();
}, 180_000);

afterAll(
  async () => {
    const startedAt = performance.now();
    const checkpoint = (phase: string) => {
      console.info(
        `Installed-package teardown: ${phase} (${Math.round(performance.now() - startedAt)}ms).`
      );
    };
    commandsClosed = true;
    const commands = [...pendingCommands];
    checkpoint(`joining ${commands.length} owned operations`);
    for (const command of commands) {
      command.cancel(new Error("Installed-package acceptance is tearing down."));
    }
    await Promise.all(commands.map((command) => command.closed));
    checkpoint(
      `owned operations closed; stopping registry (listening=${localRegistry?.listening ?? false})`
    );
    try {
      await stopCandidateRegistry();
    } finally {
      checkpoint("registry close settled; restoring environment");
      for (const [name, value] of originalRegistryEnvironment) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      if (acceptanceRoot !== "") {
        checkpoint("removing owned fixture");
        await removeOwnedFixture(acceptanceRoot);
        checkpoint("owned fixture removed");
      }
    }
  },
  process.platform === "win32" ? 600_000 : 300_000
);

describe("installed Habitat products", () => {
  it("adopts the packed CLI into one bare Bun Nx repository through one native nx add", async () => {
    const cliRoot = path.join(consumerRoot, "node_modules/@habitat-ai/cli");
    const directSdkRoot = path.join(consumerRoot, "node_modules/@habitat-ai/sdk");
    const initialManifest = JSON.parse(
      await readFile(path.join(consumerRoot, "package.json"), "utf8")
    ) as Readonly<Record<string, unknown>>;
    expect(JSON.stringify(initialManifest)).not.toContain("@habitat-ai/cli");
    expect(JSON.stringify(initialManifest)).not.toContain("@habitat-ai/sdk");
    await expect(lstat(cliRoot)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(lstat(directSdkRoot)).rejects.toMatchObject({ code: "ENOENT" });

    const nx = path.join(consumerRoot, "node_modules/.bin/nx");
    const added = await run(
      nx,
      ["add", `@habitat-ai/cli@${CANDIDATE_VERSION}`, "--no-interactive"],
      {
        cwd: consumerRoot,
        env: {
          PATH: `${path.join(consumerRoot, "node_modules/.bin")}${path.delimiter}${process.env.PATH ?? ""}`,
        },
        timeoutMs: 120_000,
      }
    );
    expect(added, added.stderr || added.stdout).toMatchObject({ exitCode: 0 });

    const cliStats = await lstat(cliRoot);
    expect(cliStats.isDirectory() || cliStats.isSymbolicLink()).toBe(true);
    const resolvedCliRoot = await realpath(cliRoot);
    expect(resolvedCliRoot.startsWith(path.join(consumerRoot, "node_modules"))).toBe(true);
    expect(resolvedCliRoot.startsWith(workspaceRoot)).toBe(false);
    await assertGuideGitignore(resolvedCliRoot);
    const cliRequire = createRequire(path.join(resolvedCliRoot, "package.json"));
    const sdkRoot = path.dirname(cliRequire.resolve("@habitat-ai/sdk/package.json"));
    const resolvedSdkRoot = await realpath(sdkRoot);
    expect(resolvedSdkRoot.startsWith(path.join(consumerRoot, "node_modules"))).toBe(true);
    expect(resolvedSdkRoot.startsWith(workspaceRoot)).toBe(false);
    const macSources = path.join(resolvedSdkRoot, "dist/macos");
    const sources = ["Launcher.swift", "MenuBar.swift", "Protocol.swift", "Session.swift"];
    expect((await readdir(macSources)).sort()).toEqual(sources);
    for (const file of sources) {
      expect(await readFile(path.join(macSources, file), "utf8")).toBe(
        await readFile(
          path.join(workspaceRoot, "packages/core/runtime/harnesses/desktop/macos", file),
          "utf8"
        )
      );
    }
    expect(await readFile(path.join(cliRoot, "preset.schema.json"), "utf8")).toContain(
      '"additionalProperties": true'
    );
    expect(JSON.parse(await readFile(path.join(cliRoot, "generators.json"), "utf8"))).toMatchObject(
      {
        generators: {
          init: { factory: "./dist/generators/init.js", schema: "./generators/init/schema.json" },
          "review-policy": { factory: "./dist/generators/review-policy.js" },
          service: { factory: "./dist/generators/service.js" },
        },
      }
    );
    expect(
      JSON.parse(await readFile(path.join(cliRoot, "generators/init/schema.json"), "utf8"))
    ).toMatchObject({ properties: { checksOnly: { type: "boolean", default: false } } });
    expect((await lstat(path.join(cliRoot, "dist/generators/init.js"))).isFile()).toBe(true);
    expect((await lstat(path.join(cliRoot, "dist/generators/service.js"))).isFile()).toBe(true);
    expect(JSON.parse(await readFile(path.join(consumerRoot, "nx.json"), "utf8"))).toMatchObject({
      plugins: [
        "@habitat-ai/cli/nx-plugin",
        { plugin: "@nx/eslint/plugin", options: { targetName: "check:boundaries" } },
      ],
    });
    expect(
      JSON.parse(await readFile(path.join(consumerRoot, "package.json"), "utf8"))
    ).toMatchObject({
      packageManager: "bun@1.5.0",
      scripts: {
        check: "bun scripts/habitat/check.mjs",
        lint: "nx run habitat:lint",
        prepare: "husky",
      },
      devDependencies: {
        "@biomejs/biome": "2.6.12",
        "@habitat-ai/cli": CANDIDATE_VERSION,
        "@nx/eslint": "24.2.1",
        "@nx/eslint-plugin": "24.2.1",
        "@typescript-eslint/parser": "8.76.0",
        "@types/node": "26.6.12",
        eslint: "10.17.0",
        husky: "9.1.7",
        nx: "24.2.1",
        typescript: "5.9.3",
      },
      trustedDependencies: ["@getgrit/cli"],
    });
    await assertInstalledVersions(consumerRoot, {
      "@biomejs/biome": "2.6.12",
      "@types/node": "26.6.12",
      nx: "24.2.1",
    });
    const hookConfig = await run("git", ["config", "--local", "--get", "core.hooksPath"], {
      cwd: consumerRoot,
    });
    expect(hookConfig, hookConfig.stderr || hookConfig.stdout).toMatchObject({
      exitCode: 0,
      stdout: ".husky/_\n",
    });

    const fixturePath = `${path.join(consumerRoot, "node_modules/.bin")}${path.delimiter}${process.env.PATH ?? ""}`;
    expect(JSON.parse(await readFile(path.join(consumerRoot, "nx.json"), "utf8"))).toMatchObject({
      namedInputs: {
        bunToolchain: [
          "{workspaceRoot}/package.json",
          "{workspaceRoot}/bun.lock",
          "{workspaceRoot}/bunfig.toml",
        ],
        production: [
          "default",
          "!{projectRoot}/test/**",
          "!{projectRoot}/**/*.test.*",
          "!{projectRoot}/**/*.spec.*",
        ],
        typescriptRuntime: ["bunToolchain", "{workspaceRoot}/tsconfig.base.json"],
      },
    });
    expect(await readFile(path.join(consumerRoot, "eslint.config.mjs"), "utf8")).toContain(
      '"@nx/enforce-module-boundaries"'
    );

    // Only the service changes the adopted workspace. Track both through cleanup on timeout.
    const results = await withInstalledOperation(() =>
      Promise.allSettled([
        assertInstalledServiceConsumer(nx, fixturePath),
        assertInstalledQualifiedGenerators({
          acceptanceRoot,
          assertCandidateLockfile,
          version: installVersion,
          run,
        }),
      ])
    );
    const failures = results.flatMap((result) =>
      result.status === "rejected" ? [result.reason] : []
    );
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) {
      throw new AggregateError(failures, "Installed service and generator checks failed.");
    }
    await assertBunLockVersion(consumerRoot);
    await assertCandidateLockfile(consumerRoot);
  }, 360_000);

  async function assertGuideGitignore(resolvedCliRoot: string) {
    const guide = await readFile(
      path.join(resolvedCliRoot, "dist/guides/verify-workspace.md"),
      "utf8"
    );
    const rules = guide
      .split(/^## Keep compiler output out of ESLint\r?$/mu)[1]
      ?.split(/^## /mu, 1)[0]
      ?.match(/^```gitignore\r?\n([\s\S]+?)^```\r?$/mu)?.[1];
    if (!rules) throw new Error("Missing gitignore example in verify-workspace.md.");

    const cwd = await mkdtemp(path.join(acceptanceRoot, "guide-gitignore-"));
    const git = await run("git", ["init", "--quiet"], { cwd });
    expect(git, git.stderr).toMatchObject({ exitCode: 0 });
    await writeFile(path.join(cwd, ".gitignore"), `tmp\n${rules}`);
    const dir = "resources/words/providers/dictionary/test/tmp";
    await mkdir(path.join(cwd, dir, "compiler"), { recursive: true });
    for (const file of ["keep.ts", "future.ts", "compiler/out.js"]) {
      await writeFile(path.join(cwd, dir, file), "");
    }
    const files = await run(
      "git",
      ["ls-files", "--others", "--exclude-standard", "-z", "--", dir],
      { cwd }
    );
    expect(files, files.stderr).toMatchObject({ exitCode: 0 });
    expect(files.stdout.split("\0").filter(Boolean).sort()).toEqual([
      `${dir}/future.ts`,
      `${dir}/keep.ts`,
    ]);
  }

  async function installedGrit(root: string) {
    const modules = path.join(root, "node_modules");
    const cliRoot = await realpath(path.join(modules, "@habitat-ai/cli"));
    const cliRequire = createRequire(path.join(cliRoot, "package.json"));
    const gritRoot = await realpath(path.dirname(cliRequire.resolve("@getgrit/cli/package.json")));
    const packageRelative = path.relative(modules, gritRoot);
    expect(packageRelative).not.toBe("");
    expect(path.isAbsolute(packageRelative)).toBe(false);
    expect(packageRelative).not.toBe("..");
    expect(packageRelative.startsWith(`..${path.sep}`)).toBe(false);

    const nativeDirectory = path.join(gritRoot, "node_modules/.bin_real");
    const native = path.join(nativeDirectory, process.platform === "win32" ? "grit.exe" : "grit");
    const wrapper = path.join(gritRoot, "run-grit.js");
    expect(await realpath(nativeDirectory)).toBe(nativeDirectory);
    expect((await lstat(native)).isFile()).toBe(true);
    expect((await lstat(wrapper)).isFile()).toBe(true);
    return { gritRoot, native, wrapper };
  }

  async function assertGritEvaluation(root: string) {
    const habitat = path.join(root, "node_modules/.bin/habitat");
    const valid = await run(habitat, ["check", "--instance", "grit-acceptance"], {
      cwd: root,
    });
    expect(valid, valid.stderr || valid.stdout).toMatchObject({ exitCode: 0, stderr: "" });
    expect(JSON.parse(valid.stdout)).toMatchObject({
      ok: true,
      applications: [
        {
          instanceId: "grit-acceptance",
          ruleId: "grit_acceptance_no_forbidden",
          runner: "grit",
          status: "pass",
          disposition: { kind: "evaluated" },
          findings: [],
        },
      ],
    });
  }

  const gritOwner = "@fixture/grit-acceptance";
  const gritTargets = [
    "habitat:application:grit-acceptance:grit_acceptance_no_forbidden",
    "check:policy",
  ];

  function checkGritTargets(
    cacheRoot: string,
    projects = [gritOwner],
    targets = gritTargets,
    profile?: string
  ) {
    return run(
      path.join(consumerRoot, "node_modules/.bin/nx"),
      [
        "run-many",
        `--projects=${projects.join(",")}`,
        `--targets=${targets.join(",")}`,
        "--outputStyle=static",
        "--nxBail=false",
      ],
      { cwd: consumerRoot, env: { ...consumerNxCache(cacheRoot), NX_PROFILE: profile } }
    );
  }

  async function assertCleanGritTargets(cacheRoot: string) {
    const clean = await checkGritTargets(cacheRoot);
    expect(clean, clean.stderr || clean.stdout).toMatchObject({ exitCode: 0 });
    expect(clean.stdout.match(/"status": "pass"/gu)).toHaveLength(2);
  }

  async function assertNxCacheReuse(cacheRoot: string) {
    const checked = await checkGritTargets(cacheRoot);
    expect(checked, checked.stderr || checked.stdout).toMatchObject({ exitCode: 0 });
    expect(checked.stdout).toContain(
      "Nx read the output from the cache instead of running the command for 2 out of 2 tasks."
    );
  }

  // Warm the direct targets for the binary checks while exercising a separate owner's edit.
  async function assertLocalPatternEdit(cacheRoot: string) {
    const rule = "require_grit_compatibility_inventory_acceptance";
    const pattern = path.join(consumerRoot, ".habitat/blueprints/grit-pattern", rule, "pattern.md");
    const original = await readFile(pattern, "utf8");
    // Editing only the referent must invalidate the result. Windows may require link privileges.
    const source = process.platform === "win32" ? pattern : `${pattern}.source`;
    const projects = [gritOwner, "habitat"];
    const targets = [...gritTargets, `habitat:rule:${rule}`, "habitat:rule:fixture_sources"];
    const profile = path.join(cacheRoot, "pattern-edit.json");
    if (source !== pattern) await rename(pattern, source);
    try {
      if (source !== pattern) await symlink(path.basename(source), pattern);
      const clean = await checkGritTargets(cacheRoot, projects, targets);
      expect(clean, clean.stderr || clean.stdout).toMatchObject({ exitCode: 0 });
      expect(clean.stdout.split(`"ruleId": "${rule}"`)).toHaveLength(3);

      await writeFile(source, original.replace("forbidden()", "allowed()"));
      const changed = await checkGritTargets(cacheRoot, projects, targets, profile);
      const output = changed.stdout + changed.stderr;
      expect(changed.exitCode, output).toBe(1);
      expect(output.match(/"status": "fail"/gu)).toHaveLength(2);
      expect(output.split('"path": "packages/grit-compatibility/src/visible.ts"')).toHaveLength(3);

      // Nx can replay cached JSON. Check the task names in its profile to identify actual hits.
      const tasks = JSON.parse(await readFile(profile, "utf8"));
      for (const name of [`habitat:habitat:rule:${rule}`, "habitat:check:policy"]) {
        expect(tasks, name).toContainEqual(
          expect.objectContaining({ name, args: expect.objectContaining({ status: "failure" }) })
        );
      }
      for (const name of [
        "habitat:habitat:rule:fixture_sources",
        ...gritTargets.map((target) => `${gritOwner}:${target}`),
      ]) {
        expect(tasks, name).toContainEqual(
          expect.objectContaining({
            name,
            args: expect.objectContaining({
              status: expect.stringMatching(/^local-cache(?:-kept-existing)?$/u),
            }),
          })
        );
      }
    } finally {
      if (source !== pattern) await rename(source, pattern);
      await writeFile(pattern, original);
    }
  }

  async function failedGritTargets(cacheRoot: string) {
    const checked = await checkGritTargets(cacheRoot);
    const output = `${checked.stdout}\n${checked.stderr}`;
    expect(checked.exitCode, output).toBe(1);
    for (const target of gritTargets) {
      expect(output).toContain(`- ${gritOwner}:${target}`);
    }
    return output;
  }

  it("distinguishes a skipped Grit file from a finding in both Nx checks", async () => {
    const cacheRoot = await mkdtemp(path.join(acceptanceRoot, "grit-coverage-"));
    const filename = `${gritAcceptanceSubjectId(1)}.ts`;
    const relativePath = `tools/grit-acceptance/src/${filename}`;
    const file = path.join(consumerRoot, relativePath);
    const original = await readFile(file);
    await assertCleanGritTargets(cacheRoot);

    try {
      // Grit loads the clean sibling but skips this UTF-16LE file with a byte order mark.
      const violation = "forbidden();\n";
      await writeFile(file, `\uFEFF${violation}`, "utf16le");
      for (let attempt = 0; attempt < 2; attempt++) {
        const skipped = await failedGritTargets(cacheRoot);
        expect(skipped.match(/"reason": "InvalidOutput"/gu)).toHaveLength(2);
        expect(skipped.match(/"findings": \[\]/gu)).toHaveLength(2);
        expect(skipped.match(/"status": "error"/gu)).toHaveLength(2);
        const details = skipped.split("\n").filter((line) => line.includes('"detail":'));
        expect(details).toHaveLength(2);
        for (const detail of details) {
          expect(detail).toContain(filename);
          expect(detail).toContain("UTF-8");
        }
      }

      await writeFile(file, violation);
      const evaluated = await failedGritTargets(cacheRoot);
      expect(evaluated.match(/"kind": "evaluated"/gu)).toHaveLength(2);
      expect(evaluated.match(/"status": "fail"/gu)).toHaveLength(2);
      expect(evaluated.split(`"path": "${relativePath}"`)).toHaveLength(3);
    } finally {
      await writeFile(file, original);
    }
    await assertNxCacheReuse(cacheRoot);
  }, 120_000);

  it("fails closed for missing and mismatched installed Grit binaries and checks pattern edits", async () => {
    const { gritRoot, native, wrapper } = await installedGrit(consumerRoot);

    const backupRoot = await mkdtemp(path.join(acceptanceRoot, "grit-offline-"));
    const savedNative = path.join(backupRoot, path.basename(native));
    const savedWrapper = path.join(backupRoot, "run-grit.js");
    const marker = path.join(backupRoot, "unexpected-execution");
    const executionTrap = [
      "#!/usr/bin/env node",
      `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "invoked");`,
      "process.exit(97);",
      "",
    ].join("\n");
    const habitat = path.join(consumerRoot, "node_modules/.bin/habitat");
    const assertNxSetupFailure = async (reason: string) => {
      const output = await failedGritTargets(backupRoot);
      expect(output.match(/"reason": "SetupFailed"/gu)).toHaveLength(2);
      expect(output.split(reason)).toHaveLength(3);
    };
    const assertSetupFailure = async (reason: string) => {
      const checked = await run(habitat, ["check", "--instance", "grit-acceptance"], {
        cwd: consumerRoot,
      });
      expect(checked, checked.stderr || checked.stdout).toMatchObject({
        exitCode: 1,
        stderr: "",
      });
      expect(JSON.parse(checked.stdout)).toMatchObject({
        _tag: "Completed",
        ok: false,
        applications: [
          {
            instanceId: "grit-acceptance",
            ruleId: "grit_acceptance_no_forbidden",
            runner: "grit",
            status: "error",
            disposition: {
              kind: "failed",
              reason: "SetupFailed",
              detail: expect.stringContaining(reason),
            },
            findings: [],
          },
        ],
      });
      expect(checked.stdout).toContain("install.ignoreScripts");
      expect(checked.stdout).toContain(".npmrc");
      expect(checked.stdout).toContain("NPM_CONFIG_IGNORE_SCRIPTS");
      expect(checked.stdout).toContain("npm_config_ignore_scripts");
      await expect(lstat(marker)).rejects.toMatchObject({ code: "ENOENT" });
    };

    const assertStructure = async () => {
      const structure = await run(
        habitat,
        ["check", "--instance", "installed-package", "--rule", "package_v1_structure"],
        { cwd: consumerRoot }
      );
      expect(structure, structure.stderr || structure.stdout).toMatchObject({
        exitCode: 0,
        stderr: "",
      });
      expect(JSON.parse(structure.stdout)).toMatchObject({
        _tag: "Completed",
        ok: true,
        applications: [{ runner: "habitat", status: "pass", findings: [] }],
      });
    };

    const savedPackage = path.join(backupRoot, "grit-package");
    await rename(gritRoot, savedPackage);
    try {
      await assertSetupFailure("Grit package unavailable");
      await assertStructure();
    } finally {
      await rename(savedPackage, gritRoot);
    }

    // Replace entries in the owned consumer, never write through Bun's package hardlinks.
    // The wrapper trap prevents a regression from triggering the vendor's download path.
    await rename(wrapper, savedWrapper);
    try {
      await writeFile(wrapper, executionTrap, { flag: "wx", mode: 0o755 });
      await assertGritEvaluation(consumerRoot);
      await expect(lstat(marker)).rejects.toMatchObject({ code: "ENOENT" });

      await assertLocalPatternEdit(backupRoot);

      await rename(native, savedNative);
      try {
        await assertSetupFailure("Grit executable unavailable");
        await assertStructure();
        await assertNxSetupFailure("Grit executable unavailable");
        await writeFile(native, executionTrap, { flag: "wx", mode: 0o755 });
        await assertSetupFailure("Grit executable size mismatch");
        // Grow only the fixture file. This must pass the size check and fail the digest.
        await truncate(native, (await lstat(savedNative)).size);
        await assertSetupFailure("Grit executable SHA-256 mismatch");
        await assertNxSetupFailure("Grit executable SHA-256 mismatch");
        if (process.platform !== "win32") {
          await rm(native);
          await cp(savedNative, native, { force: false, errorOnExist: true });
          await chmod(native, 0o600);
          await assertNxSetupFailure("Grit requires an executable file");
        }
      } finally {
        await rm(native, { force: true });
        await rename(savedNative, native);
      }
      await assertNxCacheReuse(backupRoot);
      await expect(lstat(marker)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await rm(wrapper, { force: true });
      await rename(savedWrapper, wrapper);
    }
  }, 120_000);

  it("distinguishes directory and file subjects for the packed service client-lineage law", async () => {
    const habitat = path.join(consumerRoot, "node_modules/.bin/habitat");
    const instanceId = "@fixture/greeting-service";
    const instancePath = path.join(consumerRoot, "services/greeting/habitat.toml");
    const client = "services/greeting/src/client.ts";
    const clientPath = path.join(consumerRoot, client);
    const originalClient = await readFile(clientPath, "utf8");
    const originalInstance = await readFile(instancePath, "utf8");
    const selectVersion = (blueprintVersion: number) =>
      writeFile(instancePath, stringifyToml({ ...parseToml(originalInstance), blueprintVersion }));
    const finding = expect.objectContaining({ path: client, severity: "error", baselined: false });
    const checkFile = async (valid: boolean) => {
      const ruleId = "service_v3_client_lineage";
      const result = await run(habitat, ["check", "--instance", instanceId, "--rule", ruleId], {
        cwd: consumerRoot,
      });
      expect(result, result.stderr || result.stdout).toMatchObject({
        exitCode: valid ? 0 : 1,
        stderr: "",
      });
      expect(JSON.parse(result.stdout)).toMatchObject({
        _tag: "Completed",
        ok: valid,
        applications: [
          {
            instanceId,
            ruleId,
            runner: "grit",
            disposition: { kind: "evaluated" },
            status: valid ? "pass" : "fail",
            findings: valid ? [] : [finding],
          },
        ],
      });
    };
    try {
      await selectVersion(3);
      const legacyClient = originalClient + '\nexport { contract } from "./service/contract.js";\n';
      await writeFile(clientPath, legacyClient);
      await checkFile(true);
      const detached = legacyClient.replace(
        "createRouterClient(router,",
        "createRouterClient(preview,"
      );
      expect(detached).not.toBe(legacyClient);
      await writeFile(clientPath, detached);
      await checkFile(false);

      // Same bytes and filename predicate, but service@1 submits the project directory.
      await selectVersion(1);
      const result = await run(habitat, ["check"], { cwd: consumerRoot });
      expect(result, result.stderr || result.stdout).toMatchObject({ exitCode: 1, stderr: "" });
      const report = JSON.parse(result.stdout);
      expectFixturePlacements(report);
      const refusal = {
        status: "error",
        disposition: expect.objectContaining({
          kind: "failed",
          reason: "ExecutionFailed",
          detail: expect.stringContaining("cannot evaluate on Windows"),
        }),
        findings: [],
      };
      expect(report).toMatchObject({
        _tag: "Completed",
        ok: false,
        applications: expect.arrayContaining([
          expect.objectContaining({
            instanceId,
            ruleId: "service_v1_client_lineage",
            runner: "grit",
            ...(process.platform === "win32"
              ? refusal
              : { status: "fail", disposition: { kind: "evaluated" }, findings: [finding] }),
          }),
        ]),
      });
      if (process.platform === "win32") {
        const nonpassing = report.applications.filter(
          (app: { readonly status: string }) => app.status !== "pass"
        );
        // All eight frozen service@1 Grit laws select the directory; no other application should fail.
        expect(nonpassing).toHaveLength(8);
        for (const application of nonpassing) {
          expect(application).toMatchObject({
            instanceId,
            ruleId: expect.stringMatching(/^service_v1_/u),
            runner: "grit",
            ...refusal,
          });
        }
      }
    } finally {
      await writeFile(clientPath, originalClient);
      await writeFile(instancePath, originalInstance);
    }
  }, 120_000);

  it("checks each packed service@8 procedure and its selected local policy", async () => {
    const habitat = path.join(consumerRoot, "node_modules/.bin/habitat");
    const instancePath = path.join(consumerRoot, "services/greeting/habitat.toml");
    const root = "services/greeting/src/service/modules/greeting";
    const leaf = root + "/router/greet.ts";
    const target = path.join(consumerRoot, leaf);
    const original = await readFile(instancePath, "utf8");
    const source = await readFile(target, "utf8");
    const check = async (rule: "router_composition" | "context_funnel", paths: string[]) => {
      const ruleId = "service_v8_" + rule;
      const result = await run(
        habitat,
        ["check", "--instance", "@fixture/greeting-service", "--rule", ruleId],
        { cwd: consumerRoot }
      );
      expect(result, result.stderr || result.stdout).toMatchObject({
        exitCode: paths.length ? 1 : 0,
        stderr: "",
      });
      const report = JSON.parse(result.stdout);
      expect(report).toMatchObject({
        _tag: "Completed",
        ok: paths.length === 0,
        applications: [
          {
            ruleId,
            runner: "grit",
            disposition: { kind: "evaluated" },
            status: paths.length ? "fail" : "pass",
          },
        ],
      });
      expect(
        report.applications[0].findings.map((item: { path: string }) => item.path).sort()
      ).toEqual([...paths].sort());
    };
    // Syntax controls only. The SDK local harness exercises the managed calls.
    const imports = 'import { os } from "@orpc/server";\nimport { module } from "../module";';
    const policy = "const allow = os.$context<Selected>().middleware(({context,next}) => next());";
    const read = "export const read = module.read.use(allow).handler(({ input }) => input);";
    const save =
      "export const save = module.save.use(allow).effect(function* ({ input }) { return input; });";
    const direct = "export const greet = module.greet.handler(() => ({}));";
    const valid = [imports, policy, read, save, direct].join("\n");
    const faults = {
      replay: valid.replace("os.$context<Selected>()", "module"),
      origin: valid.replace("@orpc/server", "./other"),
      branch: valid.replace("module.save", "module.read"),
      shadow: valid.replace(policy, "function decoy() { " + policy + " }"),
      alias:
        valid.replace("export const read", "const wrong").replace("module.read", "module.save") +
        "\nexport {wrong as read};",
      decoy: valid
        .replace(policy, policy + "\nconst other = module.middleware(({next})=>next());")
        .replace("save.use(allow)", "save.use(other)"),
      detached: valid.replace("module.read", "foreign.read"),
      catalog: valid.replace(policy, 'import { allow } from "../middleware";'),
      chained: valid.replace("save.use(allow)", "save.use(allow).use(allow)"),
      callback: valid.replace("({ input }) => input", "detached"),
      generator: valid.replace("function* ({ input }) { return input; }", "detached"),
    };
    const catalog = path.join(consumerRoot, root, "middleware");
    const extra = Object.entries(faults).map(([name, text]) => ({
      path: root + "/router/" + name + ".ts",
      text,
    }));
    await mkdir(catalog);
    try {
      await writeFile(instancePath, stringifyToml({ ...parseToml(original), blueprintVersion: 8 }));
      await writeFile(path.join(catalog, "index.ts"), 'export { before, allow } from "./mixed";');
      await writeFile(
        path.join(catalog, "mixed.ts"),
        [
          "export const before = base.middleware(({context,next})=>next({context:{actor:context.invocation.actor}}));",
          "export const allow = module.middleware(({next})=>next());",
        ].join("\n")
      );
      await writeFile(
        target,
        valid.replace("export const save", "const write") + "\nexport { write as save };"
      );
      await check("router_composition", []);
      await Promise.all(
        extra.map(({ path: file, text }) => writeFile(path.join(consumerRoot, file), text))
      );
      await check(
        "router_composition",
        extra.map((item) => item.path)
      );
      const mixed = valid.replace(
        policy,
        policy +
          "\n" +
          policy.replace("allow", "unused").replace("{context,next}", "{context:{deps},next}")
      );
      await writeFile(target, mixed);
      await check("context_funnel", []);
      await writeFile(target, mixed.replace("read.use(allow)", "read.use(unused)"));
      await check("context_funnel", [leaf]);
    } finally {
      await Promise.all([
        writeFile(target, source),
        rm(catalog, { recursive: true, force: true }),
        writeFile(instancePath, original),
        ...extra.map(({ path: file }) => rm(path.join(consumerRoot, file), { force: true })),
      ]);
    }
  }, 120_000);

  it("qualifies the packed service@7 stores-only database structure", async () => {
    const habitat = path.join(consumerRoot, "node_modules/.bin/habitat");
    const instanceId = "@fixture/greeting-service";
    const instancePath = path.join(consumerRoot, "services/greeting/habitat.toml");
    const originalInstance = await readFile(instancePath, "utf8");
    const instance = parseToml(originalInstance);
    expect(instance.blueprintVersion).toBe(12);
    const db = "services/greeting/src/service/db";
    const dbPath = path.join(consumerRoot, db);
    const check = async (
      version: 5 | 6 | 7,
      findings: readonly { readonly code: string; readonly path: string }[] = []
    ) => {
      const ok = findings.length === 0;
      const ruleId = `service_v${version}_structure`;
      const result = await run(habitat, ["check", "--instance", instanceId, "--rule", ruleId], {
        cwd: consumerRoot,
      });
      expect(result, result.stderr || result.stdout).toMatchObject({
        exitCode: ok ? 0 : 1,
        stderr: "",
      });
      const report = JSON.parse(result.stdout);
      expect(report).toMatchObject({
        _tag: "Completed",
        ok,
        applications: [
          {
            instanceId,
            ownerProject: instanceId,
            ruleId,
            runner: "habitat",
            disposition: { kind: "evaluated" },
            status: ok ? "pass" : "fail",
          },
        ],
      });
      expect(report.applications[0].findings).toHaveLength(findings.length);
      for (const finding of findings) {
        expect(report.applications[0].findings).toContainEqual(
          expect.objectContaining({ ...finding, severity: "error", baselined: false })
        );
      }
    };

    await mkdir(dbPath);
    try {
      await mkdir(path.join(dbPath, "stores"));
      await writeFile(
        path.join(dbPath, "stores/mailbox.ts"),
        [
          "export function createMailboxStore() {",
          "  const messages = new Map<string, string>();",
          "  return {",
          "    get: (id: string) => messages.get(id),",
          "    put: (id: string, body: string) => { messages.set(id, body); },",
          "  };",
          "}",
          "",
        ].join("\n")
      );

      await writeFile(instancePath, stringifyToml({ ...instance, blueprintVersion: 5 }));
      await check(5, [{ code: "missing-required-child", path: db }]);
      await writeFile(instancePath, stringifyToml({ ...instance, blueprintVersion: 6 }));
      await check(6, [{ code: "missing-required-child", path: db }]);
      await writeFile(instancePath, stringifyToml({ ...instance, blueprintVersion: 7 }));
      await check(7);

      await mkdir(path.join(dbPath, "migrations"));
      await writeFile(
        path.join(dbPath, "migrations/001-mailbox.sql"),
        "CREATE TABLE mailbox (id TEXT PRIMARY KEY, body TEXT NOT NULL);\n"
      );
      await check(7);

      await rm(path.join(dbPath, "stores"), { recursive: true });
      await rm(path.join(dbPath, "migrations/001-mailbox.sql"));
      await mkdir(path.join(dbPath, "shema"));
      await writeFile(path.join(dbPath, "shema/mailbox.ts"), "export type MailboxId = string;\n");
      await writeFile(path.join(dbPath, "migrations/002-mailbox.jsonld"), "{}\n");
      await check(7, [
        { code: "missing-required-child", path: db },
        { code: "missing-required-child", path: `${db}/migrations` },
        { code: "unexpected-child", path: `${db}/migrations/002-mailbox.jsonld` },
        { code: "unexpected-child", path: `${db}/shema` },
      ]);
    } finally {
      await Promise.all([
        rm(dbPath, { recursive: true }),
        writeFile(instancePath, originalInstance),
      ]);
    }
  }, 120_000);

  it("qualifies the packed service@11 native client for one or both audiences", async () => {
    const root = path.join(consumerRoot, "services/greeting");
    const instancePath = path.join(root, "habitat.toml");
    const clientPath = path.join(root, "src/client.ts");
    const implPath = path.join(root, "src/service/impl.ts");
    const basePath = path.join(root, "src/service/base.ts");
    const [original, client, impl, base] = await Promise.all([
      readFile(instancePath, "utf8"),
      readFile(clientPath, "utf8"),
      readFile(implPath, "utf8"),
      readFile(basePath, "utf8"),
    ]);
    const instanceId = "@fixture/greeting-service";
    const manifestPath = path.join(root, "package.json");
    const manifest = await readFile(manifestPath, "utf8");
    const check = async (source: string, ok: boolean, ruleId?: string) => {
      await writeFile(clientPath, source);
      if (ok) {
        const typed = await run(
          path.join(consumerRoot, "node_modules/.bin/tsc"),
          ["-p", root, "--noEmit", "--strict", "--exactOptionalPropertyTypes"],
          { cwd: consumerRoot }
        );
        expect(typed, typed.stderr || typed.stdout).toMatchObject({ exitCode: 0 });
      }
      await checkPolicy(ok, ruleId);
    };
    const checkPolicy = async (ok: boolean, ruleId = "service_v11_client_lineage") => {
      const result = await run(
        path.join(consumerRoot, "node_modules/.bin/habitat"),
        ["check", "--instance", instanceId, "--rule", ruleId],
        { cwd: consumerRoot }
      );
      expect(result, result.stderr || result.stdout).toMatchObject({
        exitCode: ok ? 0 : 1,
        stderr: "",
      });
      expect(JSON.parse(result.stdout)).toMatchObject({
        _tag: "Completed",
        ok,
        applications: [
          {
            instanceId,
            ruleId,
            runner: "grit",
            remediate: expect.stringContaining(
              ruleId === "service_v11_public_face"
                ? "Declare exactly ./client"
                : "Return decoded values from parsers."
            ),
            disposition: { kind: "evaluated" },
            status: ok ? "pass" : "fail",
            findings: ok
              ? []
              : [
                  expect.objectContaining({
                    path:
                      ruleId === "service_v11_public_face"
                        ? "services/greeting/package.json"
                        : "services/greeting/src/client.ts",
                    severity: "error",
                    baselined: false,
                  }),
                ],
          },
        ],
      });
    };
    const carrier = 'import type { EffectContext } from "@habitat-ai/sdk/effect/context";';
    const factory = "const createNativeClient = (build<typeof router>).bind(undefined, router);";
    const shared = [
      'import { defineService, sealService } from "@habitat-ai/sdk/service";',
      'import { router } from "./service/router.js";',
      'const definition = defineService({ id: "fixture.greeting", deps: {} });',
      "export const serviceRuntimeExport = sealService(definition, {",
      "  view: router,",
      "  project: () => ({ deps: { greeting: undefined }, scope: {}, config: {} }),",
      "});",
    ].join("\n");
    const dual = [
      carrier,
      'import { createRouterClient as build } from "@orpc/server";',
      'import type { Context } from "./service/base.js";',
      shared,
      factory,
      'export function createClient(options: Pick<Context, "deps" | "scope" | "config">, native: EffectContext<never>) {',
      '  return createNativeClient({ context: { ...options, invocation: {}, provided: {}, "effect/context": native } });',
      "}",
    ].join("\n");
    try {
      // Only the policy changes across these revisions. Compile the original client once below.
      for (const blueprintVersion of [8, 10]) {
        await writeFile(instancePath, stringifyToml({ ...parseToml(original), blueprintVersion }));
        await checkPolicy(true, `service_v${blueprintVersion}_client_lineage`);
      }
      await writeFile(
        instancePath,
        stringifyToml({ ...parseToml(original), blueprintVersion: 11 })
      );
      await check(client, true);
      // A locally discovered rule alone cannot grant production placement.
      const placement = await run(
        path.join(consumerRoot, "node_modules/.bin/habitat"),
        ["resolve", "--placement", "--json"],
        { cwd: consumerRoot }
      );
      expect(placement.exitCode, placement.stderr || placement.stdout).toBe(1);
      expectFixturePlacements(JSON.parse(placement.stdout));

      await writeFile(
        implPath,
        [
          'import "@habitat-ai/sdk/plugins/server/effect";',
          carrier,
          impl
            .replace("import type { Context }", "import type { Context as Base }")
            .replace(
              "export const impl",
              'type Context = Base & { readonly "effect/context": EffectContext<never> };\nexport const impl'
            ),
        ].join("\n")
      );
      await check(shared, true);
      await check(dual, true);
      await writeFile(
        basePath,
        base.replace("invocation: EmptyContextLane", "invocation: { actor: string }")
      );
      const actor = [
        'import { RuntimeSchema } from "@habitat-ai/sdk/runtime/schema";',
        'import { Type } from "typebox";',
        shared.replace(
          "deps: {}",
          "deps: {}, invocation: RuntimeSchema.fromTypeBox(Type.Object({ actor: Type.String() }))"
        ),
      ].join("\n");
      await check(actor, true);
      await check(
        actor.replace(
          "view: router,",
          "view: router, captureInvocation({ actor }) { return { actor }; },"
        ),
        true
      );
      await writeFile(basePath, base);
      await check(
        dual.replace("createRouterClient as build", "createRouterClient, call as build"),
        false
      );
      await check(dual.replace("return createNativeClient(", "return wrong("), false);
      await check(dual.replace("view: router,", "view: router, construct: wrong,"), false);
      const leaks = 'import { contract } from "./service/contract.js";\n' + dual;
      await check(leaks + "\nexport { contract as api };", false);
      await check(
        leaks + "\nexport function parseGreeting() { return contract.greeting.greet; }",
        false
      );
      await check(
        dual + '\nexport type { Contract as Shape } from "./service/contract.js";',
        false
      );
      await check(dual + '\nexport * from "./service/contract.js";', false);
      const alternate = JSON.parse(manifest);
      alternate.exports["./types"] = { types: "./dist/service/contract.d.ts" };
      await writeFile(manifestPath, JSON.stringify(alternate));
      await check(client, false, "service_v11_public_face");
    } finally {
      await Promise.all([
        writeFile(manifestPath, manifest),
        writeFile(instancePath, original),
        writeFile(clientPath, client),
        writeFile(implPath, impl),
        writeFile(basePath, base),
      ]);
    }
  }, 120_000);

  it("qualifies the packed service@8 context rule on a generated greeting", async () => {
    const habitat = path.join(consumerRoot, "node_modules/.bin/habitat");
    const instanceId = "@fixture/greeting-service";
    const instancePath = path.join(consumerRoot, "services/greeting/habitat.toml");
    const root = "services/greeting/src/service/modules/greeting";
    const leaf = `${root}/router/greet.ts`;
    const projection = `${root}/module.ts`;
    const routePath = path.join(consumerRoot, leaf);
    const modulePath = path.join(consumerRoot, projection);
    const implPath = path.join(consumerRoot, "services/greeting/src/service/impl.ts");
    const [original, route, moduleSource, impl] = await Promise.all([
      readFile(instancePath, "utf8"),
      readFile(routePath, "utf8"),
      readFile(modulePath, "utf8"),
      readFile(implPath, "utf8"),
    ]);
    const instance = parseToml(original);
    expect(instance.blueprintVersion).toBe(12);
    const check = async (blueprintVersion: 7 | 8, paths: string[]) => {
      await writeFile(instancePath, stringifyToml({ ...instance, blueprintVersion }));
      const ruleId = `service_v${blueprintVersion}_context_funnel`;
      const result = await run(habitat, ["check", "--instance", instanceId, "--rule", ruleId], {
        cwd: consumerRoot,
      });
      const ok = paths.length === 0;
      expect(result, result.stderr || result.stdout).toMatchObject({
        exitCode: ok ? 0 : 1,
        stderr: "",
      });
      const report = JSON.parse(result.stdout);
      expect(report).toMatchObject({
        _tag: "Completed",
        ok,
        applications: [
          {
            instanceId,
            ruleId,
            runner: "grit",
            disposition: { kind: "evaluated" },
            status: ok ? "pass" : "fail",
          },
        ],
      });
      expect(report.applications[0].findings).toHaveLength(paths.length);
      for (const path of paths) {
        expect(report.applications[0].findings).toContainEqual(
          expect.objectContaining({ path, severity: "error", baselined: false })
        );
      }
    };
    try {
      await writeFile(
        modulePath,
        moduleSource.replace("context: { greeting:", "context: { ...context, greeting:")
      );
      await writeFile(
        routePath,
        route.replace("void context.greeting;", 'void context["deps"].greeting;')
      );
      await check(7, []);
      await check(8, [leaf, projection]);
      await writeFile(modulePath, moduleSource);
      await writeFile(implPath, `import "@habitat-ai/sdk/plugins/server/effect";\n${impl}`);
      await writeFile(
        routePath,
        route
          .replace(".handler(({ context }) =>", ".effect(function* ({ context: { deps: raw } })")
          .replace("void context.greeting;", "void raw.greeting;")
      );
      const typed = await run(
        path.join(consumerRoot, "node_modules/.bin/tsc"),
        ["-p", "services/greeting", "--noEmit", "--strict", "--exactOptionalPropertyTypes"],
        { cwd: consumerRoot }
      );
      expect(typed, typed.stderr || typed.stdout).toMatchObject({ exitCode: 0 });
      await check(8, [leaf]);
      await writeFile(implPath, impl);
      await writeFile(routePath, route);
      await check(8, []);
      const projected = await run(
        path.join(consumerRoot, "node_modules/.bin/nx"),
        ["show", "project", instanceId, "--json"],
        { cwd: consumerRoot }
      );
      expect(projected, projected.stderr || projected.stdout).toMatchObject({ exitCode: 0 });
      expect(JSON.parse(projected.stdout).targets).toMatchObject({
        check: { dependsOn: expect.arrayContaining(["diagnostics:effect"]) },
        "diagnostics:effect": expect.any(Object),
        [`habitat:application:${instanceId}:service_v8_context_funnel`]: expect.any(Object),
      });
    } finally {
      await Promise.all([
        writeFile(instancePath, original),
        writeFile(implPath, impl),
        writeFile(modulePath, moduleSource),
        writeFile(routePath, route),
      ]);
    }
  }, 120_000);

  it("checks the documented generated service context with TypeScript and packed policies", async () => {
    const habitat = path.join(consumerRoot, "node_modules/.bin/habitat");
    const instanceId = "@fixture/greeting-service";
    const serviceRoot = "services/greeting";
    const base = `${serviceRoot}/src/service/base.ts`;
    const basePath = path.join(consumerRoot, base);
    const routePath = path.join(
      consumerRoot,
      serviceRoot,
      "src/service/modules/greeting/router/greet.ts"
    );
    const instancePath = path.join(consumerRoot, serviceRoot, "habitat.toml");
    const serviceRequire = createRequire(path.join(consumerRoot, serviceRoot, "package.json"));
    const sdkRoot = path.dirname(serviceRequire.resolve("@habitat-ai/sdk/package.json"));
    const [serviceGuide, originalBase, originalRoute, originalInstance] = await Promise.all([
      readFile(path.join(sdkRoot, "dist/guides/author-service.md"), "utf8"),
      readFile(basePath, "utf8"),
      readFile(routePath, "utf8"),
      readFile(instancePath, "utf8"),
    ]);
    const sections = serviceGuide.split(/^## Customize a generated service\r?$/mu);
    expect(sections).toHaveLength(2);
    const section = sections[1]?.split(/^## /mu, 1)[0];
    const literal = section?.match(/^```ts\r?\n([\s\S]+?)^```\r?$/mu)?.[1];
    const context = literal?.match(/^export type Context = \{[\s\S]+?^\};/mu)?.[0];
    if (literal === undefined || context === undefined) {
      throw new Error("Expected a generated Context literal in the installed author-service.md.");
    }
    const withBase = [
      'import { os } from "@orpc/server";',
      literal,
      "export const base = os.$context<Context>();",
    ].join("\n");
    const plain = withBase.replace(context, context.replace(/^(\s+)readonly /gmu, "$1"));
    expect(plain).not.toBe(withBase);
    const alias =
      'import type { ServiceBoundaryContext } from "@habitat-ai/sdk/service";\n' +
      withBase.replace(
        context,
        "export type Context = ServiceBoundaryContext<Deps, Empty, Empty, Empty, Empty>;"
      );
    const route = originalRoute.replace(
      "  void context.greeting;",
      [
        "  context.greeting.record();",
        "  // @ts-expect-error The projected record capability takes no arguments.",
        '  void (() => context.greeting.record("unexpected"));',
      ].join("\n")
    );
    expect(route).not.toBe(originalRoute);
    const instance = parseToml(originalInstance);
    expect(instance.blueprintVersion).toBe(12);

    const clientPath = path.join(consumerRoot, serviceRoot, "src/client.ts");
    const privateClient = await readFile(clientPath, "utf8");
    // Frozen revisions require a public aggregate even in a context-only comparison.
    const legacyClient = privateClient + '\nexport { contract } from "./service/contract.js";\n';
    const variants = [
      { name: "readonly literal with base", source: withBase, versions: [5, 6, 7, 8] },
      { name: "plain literal with base", source: plain, versions: [5, 6, 7, 8] },
      { name: "documented literal", source: literal, versions: [6, 7, 8] },
      { name: "SDK alias", source: alias, versions: [] },
    ];
    const proofPath = path.join(consumerRoot, serviceRoot, "src", "context-shape.ts");
    const proof = [
      'import type { Context } from "./service/base.js";',
      'import type { ServiceBoundaryContext } from "@habitat-ai/sdk/service";',
      "type Empty = Readonly<Record<PropertyKey, never>>;",
      "type Deps = { readonly greeting: { readonly record: () => void } };",
      "type Expected = ServiceBoundaryContext<Deps, Empty, Empty, Empty, Empty>;",
      "type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;",
      "export const exact: Equal<Readonly<Context>, Expected> = true;",
    ].join("\n");
    try {
      await writeFile(routePath, route);
      for (const { name, source, versions } of variants) {
        await writeFile(basePath, source);
        await writeFile(proofPath, proof, { flag: "wx" });
        try {
          const checked = await run(
            path.join(consumerRoot, "node_modules/.bin/tsc"),
            ["-p", serviceRoot, "--noEmit", "--strict", "--exactOptionalPropertyTypes"],
            { cwd: consumerRoot }
          );
          expect(checked, checked.stdout || checked.stderr || name).toMatchObject({ exitCode: 0 });
        } finally {
          await rm(proofPath);
        }
        if (source === literal) await checkDocumentedClient();

        for (const blueprintVersion of [5, 6, 7, 8]) {
          await writeFile(instancePath, stringifyToml({ ...instance, blueprintVersion }));
          await writeFile(clientPath, blueprintVersion === 8 ? privateClient : legacyClient);
          const ruleId = `service_v${blueprintVersion}_context_funnel`;
          const valid = versions.includes(blueprintVersion);
          const checkAll = valid && (blueprintVersion < 7 || source === literal);
          const args = checkAll
            ? ["check", "--owner", instanceId, "--json"]
            : ["check", "--instance", instanceId, "--rule", ruleId];
          const result = await run(habitat, args, {
            cwd: consumerRoot,
          });
          expect(result, result.stderr || result.stdout).toMatchObject({
            exitCode: valid ? 0 : 1,
            stderr: "",
          });
          expect(JSON.parse(result.stdout), name).toMatchObject({
            _tag: "Completed",
            ok: valid,
            applications: expect.arrayContaining([
              expect.objectContaining({
                instanceId,
                ruleId,
                runner: "grit",
                disposition: { kind: "evaluated" },
                status: valid ? "pass" : "fail",
                findings: valid
                  ? []
                  : [expect.objectContaining({ path: base, severity: "error", baselined: false })],
              }),
            ]),
          });
        }
      }
    } finally {
      await Promise.all([
        writeFile(basePath, originalBase),
        writeFile(clientPath, privateClient),
        writeFile(routePath, originalRoute),
        writeFile(instancePath, originalInstance),
      ]);
    }

    async function checkDocumentedClient(): Promise<void> {
      const service = path.join(consumerRoot, serviceRoot);
      const dist = path.join(service, "dist");
      const backup = path.join(acceptanceRoot, "original-greeting-dist");
      const caller = path.join(consumerRoot, "apps/caller/src/index.ts");
      const originalCaller = await readFile(caller);
      // The adoption test built the empty operation. Preserve that output for later tests.
      await rename(dist, backup);
      try {
        const built = await run("bun", ["run", "build"], { cwd: service });
        expect(built, built.stdout || built.stderr).toMatchObject({ exitCode: 0 });
        await writeFile(
          caller,
          [
            'import { createClient } from "@fixture/greeting-service/client";',
            'import * as service from "@fixture/greeting-service/client";',
            "// @ts-expect-error The aggregate is private even as a type.",
            'type Leaked = import("@fixture/greeting-service/client").Contract;',
            "// @ts-expect-error A consumer cannot select a service procedure contract.",
            "void (() => service.contract);",
            "// @ts-expect-error Internal contract paths are not package entrypoints.",
            'type Alternate = import("@fixture/greeting-service/service/contract").Contract;',
            'if (Object.keys(service).join(",") !== "createClient") throw new Error("Unexpected service exports");',
            "let calls = 0;",
            "const deps = { greeting: { record: () => { calls += 1; } } };",
            "const client = createClient({ deps, scope: {}, config: {} });",
            "// @ts-expect-error The published declaration requires the record capability.",
            "void (() => createClient({ deps: { greeting: {} }, scope: {}, config: {} }));",
            "const result = await client.greeting.greet({});",
            "console.log(JSON.stringify({ calls, result }));",
          ].join("\n")
        );
        const checked = await run(
          path.join(consumerRoot, "node_modules/.bin/tsc"),
          [
            "--noEmit",
            "--strict",
            "--exactOptionalPropertyTypes",
            "--skipLibCheck",
            "--module",
            "ESNext",
            "--moduleResolution",
            "Bundler",
            "--target",
            "ES2022",
            caller,
          ],
          { cwd: consumerRoot }
        );
        expect(checked, checked.stdout || checked.stderr).toMatchObject({ exitCode: 0 });
        const invoked = await run("bun", [caller], { cwd: consumerRoot });
        expect(invoked, invoked.stderr || invoked.stdout).toMatchObject({ exitCode: 0 });
        expect(JSON.parse(invoked.stdout)).toEqual({ calls: 1, result: {} });
      } finally {
        await writeFile(caller, originalCaller);
        await rm(dist, { recursive: true, force: true });
        await rename(backup, dist);
      }
    }
  }, 120_000);

  it("reports each unsuppressed ManagedRuntime program once and refuses oversized Windows batches", async () => {
    const cwd = path.join(acceptanceRoot, "managed-runtime-ownership");
    const ruleId = "require_managed_runtime_construction_owner";
    const packet = `.habitat/overlays/repository/rules/${ruleId}`;
    await mkdir(path.join(cwd, "scripts/habitat"), { recursive: true });
    await cp(path.join(workspaceRoot, packet), path.join(cwd, packet), { recursive: true });
    await writeFile(
      path.join(cwd, ".habitat/index.json"),
      JSON.stringify({ schemaVersion: 2, ownerRoots: { habitat: "scripts/habitat" } })
    );
    const git = await run("git", ["init", "--quiet"], { cwd });
    expect(git, git.stderr || git.stdout).toMatchObject({ exitCode: 0 });
    const habitat = path.join(consumerRoot, "node_modules/.bin/habitat");
    const check = async () => {
      const result = await run(habitat, ["check", "--owner", "habitat", "--rule", ruleId], {
        cwd,
      });
      expect(result, result.stderr || result.stdout).toMatchObject({ exitCode: 1, stderr: "" });
      const report = JSON.parse(result.stdout);
      expect(report).toMatchObject({
        _tag: "Completed",
        ok: false,
        applications: [{ instanceId: null, ownerProject: "habitat", ruleId, runner: "grit" }],
      });
      return report.applications[0];
    };
    const violation = "scripts/habitat/illegal-runtime.ts";
    const program =
      '\n  import { ManagedRuntime as Native } from "effect";\nNative.make(layer);\nNative.make(other);\n';
    const sibling = path.join(cwd, "scripts/habitat/ignored-runtime.ts");
    await writeFile(path.join(cwd, violation), program);
    await writeFile(sibling, `// grit-ignore\n${program}`);
    expect(await check()).toMatchObject({
      status: "fail",
      disposition: { kind: "evaluated" },
      findings: [
        {
          path: violation,
          start: { line: 2, column: 3, offset: 3 },
          end: { line: 5, column: 1, offset: Buffer.byteLength(program) },
        },
      ],
    });

    await writeFile(sibling, program);
    expect((await check()).findings).toMatchObject([
      { path: "scripts/habitat/ignored-runtime.ts" },
      { path: violation },
    ]);

    if (process.platform !== "win32") return;
    // Each file is valid individually. Their arguments alone exceed CreateProcessW's limit.
    const paths = Array.from({ length: 400 }, (_, i) =>
      path.join(cwd, "scripts/habitat", `source-${i}-${"x".repeat(64)}.ts`)
    );
    expect(paths.join(" ").length).toBeGreaterThan(32_767);
    for (const file of paths) await writeFile(file, "export {};\n");
    const oversized = await check();
    expect(oversized).toMatchObject({
      status: "error",
      disposition: {
        kind: "failed",
        reason: "ExecutionFailed",
        detail: expect.stringContaining("Windows"),
      },
      findings: [],
    });
    expect(oversized.disposition.detail).toContain("command line");
    expect(oversized.disposition.detail).toContain("32767");
  }, 120_000);

  it("upgrades a helper for calculations, a packed README and separate LICENSE and NOTICE files", async ({
    onTestFinished,
  }) => {
    const habitat = path.join(consumerRoot, "node_modules/.bin/habitat");
    const root = path.join(consumerRoot, "packages/example");
    const manifest = path.join(root, "habitat.toml");
    const packagePath = path.join(root, "package.json");
    const calculation = path.join(root, "src/terrain.ts");
    const stray = path.join(root, "terrain.ts");
    const readme = path.join(root, "README.md");
    const terms = { LICENSE: "Fixture license\n", NOTICE: "Fixture notice\n" };
    const original = await readFile(manifest, "utf8");
    const metadata = await readFile(packagePath, "utf8");
    const helper = JSON.parse(metadata) as { readonly exports: Record<string, string> };
    onTestFinished(async () => {
      await writeFile(manifest, original);
      await writeFile(packagePath, metadata);
      await rm(calculation, { force: true });
      await rm(stray, { force: true });
      await rm(readme, { force: true });
      for (const name of Object.keys(terms)) await rm(path.join(root, name), { force: true });
    });

    async function check(version: 1 | 2 | 3 | 4, unexpectedChild = false) {
      const result = await run(habitat, ["check", "--instance", "installed-package"], {
        cwd: consumerRoot,
      });
      expect(result, result.stderr || result.stdout).toMatchObject({
        exitCode: unexpectedChild ? 1 : 0,
        stderr: "",
      });
      expect(JSON.parse(result.stdout)).toMatchObject({
        _tag: "Completed",
        ok: !unexpectedChild,
        applications: [
          {
            ruleId: `package_v${version}_structure`,
            disposition: { kind: "evaluated" },
            status: unexpectedChild ? "fail" : "pass",
            findings: unexpectedChild
              ? [{ code: "unexpected-child", path: "packages/example/terrain.ts" }]
              : [],
          },
        ],
      });
    }

    await check(1);
    await writeFile(manifest, original.replace("blueprintVersion = 1", "blueprintVersion = 2"));
    await check(2);
    const library = {
      ...helper,
      exports: { ...helper.exports, "./terrain": "./src/terrain.ts" },
    };
    await writeFile(packagePath, JSON.stringify(library));
    await writeFile(
      calculation,
      'import { atLeast } from "./index";\n' +
        'export const terrain = (rain: number) => atLeast(rain, 40) ? "forest" : "grass";\n'
    );
    await check(2);
    const caller = await run(
      "bun",
      [
        "-e",
        'import { atLeast } from "@fixture/package";' +
          'import { terrain } from "@fixture/package/terrain";' +
          "console.log(atLeast(39, 30), terrain(39), terrain(39), terrain(40));",
      ],
      { cwd: path.join(consumerRoot, "apps/caller") }
    );
    expect(caller, caller.stderr).toMatchObject({
      exitCode: 0,
      stdout: "true grass grass forest\n",
    });

    await writeFile(stray, "export {};\n");
    await check(2, true);
    await rm(stray);
    await check(2);

    await writeFile(manifest, original.replace("blueprintVersion = 1", "blueprintVersion = 3"));
    await check(3);
    const documentation = "# Fixture library\n";
    await writeFile(readme, documentation);
    await check(3);

    async function checkArchive(files: Record<string, string>) {
      const destination = await mkdtemp(path.join(acceptanceRoot, "package-files-"));
      onTestFinished(() => rm(destination, { recursive: true, force: true }));
      const packed = await run(
        "bun",
        ["pm", "pack", "--ignore-scripts", "--quiet", "--destination", destination],
        { cwd: root }
      );
      expect(packed, packed.stderr || packed.stdout).toMatchObject({ exitCode: 0 });
      const archive = path.join(destination, "fixture-package-0.0.0.tgz");
      for (const [name, contents] of Object.entries(files)) {
        const file = await run("tar", ["-xOzf", archive, `package/${name}`], { cwd: root });
        expect(file, file.stderr).toMatchObject({ exitCode: 0, stdout: contents });
      }
    }

    await checkArchive({ "README.md": documentation });
    await writeFile(stray, "export {};\n");
    await check(3, true);
    await rm(stray);

    await writeFile(manifest, original.replace("blueprintVersion = 1", "blueprintVersion = 4"));
    for (const [name, contents] of Object.entries(terms)) {
      await writeFile(path.join(root, name), contents);
    }
    await writeFile(
      packagePath,
      JSON.stringify({ ...library, files: ["src", "LICENSE", "NOTICE"] })
    );
    await check(4);
    await checkArchive({ "README.md": documentation, ...terms });
    await writeFile(stray, "export {};\n");
    await check(4, true);
  }, 60_000);

  it("enforces the selected installed plugin package shell independently of version 1", async ({
    onTestFinished,
  }) => {
    const instanceId = "plugin-shell-acceptance";
    const ownerProject = `@fixture/${instanceId}`;
    const relativeRoot = `plugins/web/app/${instanceId}`;
    const root = path.join(consumerRoot, relativeRoot);
    const manifest = path.join(root, "habitat.toml");
    const manifestFor = (blueprintVersion: 1 | 2) =>
      stringifyToml({
        schemaVersion: 1,
        id: instanceId,
        ownerProject,
        blueprint: "plugin",
        blueprintVersion,
        roots: { project: relativeRoot },
        selections: {},
      });

    await mkdir(root, { recursive: true });
    onTestFinished(() => rm(root, { recursive: true }));
    await mkdir(path.join(root, "src"));
    const packagePath = path.join(root, "package.json");
    const packageJson = JSON.stringify({ name: ownerProject, private: true, version: "0.0.0" });
    await Promise.all([
      writeFile(manifest, manifestFor(2)),
      writeFile(packagePath, packageJson),
      writeFile(
        path.join(root, "project.json"),
        JSON.stringify({
          name: ownerProject,
          projectType: "library",
          sourceRoot: `${relativeRoot}/src`,
        })
      ),
      writeFile(path.join(root, "tsconfig.json"), JSON.stringify({ include: ["src/**/*.ts"] })),
      writeFile(path.join(root, "src/index.ts"), "export {};\n"),
      writeFile(path.join(root, "AGENTS.md"), "# Plugin package fixture\n"),
    ]);

    const habitat = path.join(consumerRoot, "node_modules/.bin/habitat");
    const resolved = await run(habitat, ["resolve"], { cwd: consumerRoot });
    expect(resolved, resolved.stderr || resolved.stdout).toMatchObject({
      exitCode: 0,
      stderr: "",
    });
    expect(JSON.parse(resolved.stdout)).toMatchObject({
      _tag: "Resolved",
      catalog: {
        applications: expect.arrayContaining([
          expect.objectContaining({
            instanceId,
            ownerProject,
            blueprint: "plugin",
            blueprintVersion: 2,
            ruleId: "plugin_v2_structure",
            provenance: expect.objectContaining({
              kind: "policy-pack",
              packageRelativePath: "dist/blueprints/plugin/versions/2/blueprint.toml",
            }),
            runner: expect.objectContaining({
              name: "habitat",
              structure: expect.objectContaining({
                provenance: expect.objectContaining({
                  kind: "policy-pack",
                  packageRelativePath: "dist/blueprints/plugin/versions/2/structure.toml",
                }),
              }),
            }),
          }),
        ]),
      },
    });

    async function check(
      version: 1 | 2,
      findings: readonly { readonly code: string; readonly path: string }[] = []
    ) {
      const ok = findings.length === 0;
      const result = await run(habitat, ["check", "--instance", instanceId], { cwd: consumerRoot });
      expect(result, result.stderr || result.stdout).toMatchObject({
        exitCode: ok ? 0 : 1,
        stderr: "",
      });
      expect(JSON.parse(result.stdout)).toMatchObject({
        _tag: "Completed",
        ok,
        applications: [
          {
            instanceId,
            ownerProject,
            ruleId: `plugin_v${version}_structure`,
            runner: "habitat",
            disposition: { kind: "evaluated" },
            status: ok ? "pass" : "fail",
            findings,
          },
        ],
      });
    }

    await check(2);
    await rm(packagePath);
    await check(2, [{ code: "missing-required-child", path: relativeRoot }]);
    await writeFile(packagePath, packageJson);

    const testRoot = path.join(root, "test");
    const buildConfig = path.join(root, "tsconfig.build.json");
    await mkdir(testRoot);
    await writeFile(path.join(testRoot, "example.test.ts"), "export {};\n");
    await writeFile(buildConfig, "{}\n");
    await check(2, [
      { code: "unexpected-child", path: `${relativeRoot}/test` },
      { code: "unexpected-child", path: `${relativeRoot}/tsconfig.build.json` },
    ]);
    await rm(testRoot, { recursive: true });
    await rm(buildConfig);

    await writeFile(manifest, manifestFor(1));
    await check(1, [{ code: "unexpected-child", path: `${relativeRoot}/package.json` }]);
  }, 120_000);

  describe("installed runtime structure rules", { concurrent: false, timeout: 180_000 }, () => {
    const fixtures = RUNTIME_POLICY_SUCCESSORS.map(({ id, version }) => ({
      instanceId: `${id}-successor-acceptance`,
      ruleId: `${id.replaceAll("-", "_")}_v${version}_structure`,
    }));
    type Fixture = (typeof fixtures)[number];

    async function addFile(file: string, onTestFinished: TestContext["onTestFinished"]) {
      await using handle = await open(file, "wx");
      onTestFinished(() => rm(file));
      await handle.writeFile("{}\n");
    }

    async function check(
      scope: Fixture | "all",
      fault?: { readonly code: string; readonly path: string; readonly only?: Fixture }
    ) {
      const selected = scope === "all" ? fixtures : [scope];
      const args = ["check"];
      if (scope !== "all") args.push("--instance", scope.instanceId);
      for (const { ruleId } of selected) args.push("--rule", ruleId);
      const habitat = path.join(consumerRoot, "node_modules/.bin/habitat");
      const result = await run(habitat, args, { cwd: consumerRoot });
      expect(result, result.stderr || result.stdout).toMatchObject({
        exitCode: fault ? 1 : 0,
        stderr: "",
      });

      const report = JSON.parse(result.stdout);
      expect(report).toMatchObject({ _tag: "Completed", ok: !fault });
      expect(report.applications).toHaveLength(selected.length);
      for (const fixture of selected) {
        const { instanceId, ruleId } = fixture;
        const fails = fault && (!fault.only || instanceId === fault.only.instanceId);
        expect(report.applications, instanceId).toContainEqual(
          expect.objectContaining({
            instanceId,
            ruleId,
            ownerProject: `@fixture/${instanceId}`,
            runner: "habitat",
            disposition: { kind: "evaluated" },
            status: fails ? "fail" : "pass",
            findings: fails
              ? [
                  expect.objectContaining({
                    code: fault.code,
                    path: `packages/${instanceId}/${fault.path}`,
                  }),
                ]
              : [],
          })
        );
      }
    }

    // The single-instance command must fail on its own. In a group, the same
    // failure must leave the other three applications healthy.
    it.for(fixtures)(
      "rejects a nested package only in $instanceId",
      async (fixture, { onTestFinished }) => {
        await check(fixture);
        const file = path.join(consumerRoot, "packages", fixture.instanceId, "package.json");
        await addFile(file, onTestFinished);
        const fault = { code: "unexpected-child", path: "package.json", only: fixture };
        await check(fixture, fault);
        await check("all", fault);
      }
    );

    it.for([
      { file: "src/selection/package.json", code: "unexpected-child" },
      { file: "src/selection/project.json", code: "unexpected-child" },
      { file: "test/support/project.json", code: "unexpected-child" },
      { file: "src/selection/untyped.js", code: "unexpected-child" },
      { file: "test/support/untyped.js", code: "unexpected-child" },
      { file: "src/selection/not-a-directory", code: "wrong-root-kind" },
      { file: "test/support/not-a-directory", code: "wrong-root-kind" },
    ])("rejects $file in every owner", async ({ file, code }, { onTestFinished }) => {
      for (const { instanceId } of fixtures) {
        const target = path.join(consumerRoot, "packages", instanceId, file);
        await addFile(target, onTestFinished);
      }
      await check("all", { code, path: file });
    });

    it("rejects a source directory disguised as a file", async ({ onTestFinished }) => {
      const file = "src/selection/not-a-file.ts";
      for (const { instanceId } of fixtures) {
        const target = path.join(consumerRoot, "packages", instanceId, file);
        await mkdir(target);
        onTestFinished(() => rm(target, { recursive: true }));
        await writeFile(path.join(target, "nested.ts"), "export {};\n");
      }
      await check("all", { code: "wrong-root-kind", path: file });
    });

    it.for([
      { file: "src/index.ts", code: "missing-required-child", path: "src" },
      {
        file: "test/behavior/selection/identity.test.ts",
        code: "root-missing",
        path: "test/**/*.test.ts",
      },
    ])("requires $file in every owner", async ({ file, ...fault }, { onTestFinished }) => {
      for (const fixture of fixtures) {
        const target = path.join(consumerRoot, "packages", fixture.instanceId, file);
        const contents = await readFile(target);
        await rm(target);
        onTestFinished(() => writeFile(target, contents));

        // A sibling's entry or test must never satisfy a missing requirement.
        if (fixture === fixtures[0]) {
          await check(fixture, fault);
          await check("all", { ...fault, only: fixture });
        }
      }
      await check("all", fault);
    });

    it("accepts the restored owners together", async () => {
      await check("all");
    });
  });

  it("checks the two SDK producer layouts from the installed pack", async ({ onTestFinished }) => {
    const core = path.join(consumerRoot, "packages/core");
    await mkdir(core);
    onTestFinished(() => rm(core, { recursive: true, force: true }));
    for (const owner of ["runtime/schema", "sdk"]) {
      const source = path.join(workspaceRoot, "packages/core", owner);
      await cp(source, path.join(core, owner), {
        recursive: true,
        filter: (file) => !["dist", "node_modules", "coverage"].includes(path.basename(file)),
      });
    }

    async function add(file: string) {
      const destination = path.join(core, file);
      await mkdir(path.dirname(destination), { recursive: true });
      await writeFile(destination, "{}\n", { flag: "wx" });
    }

    const schemaFaults = ["runtime/schema/package.json", "runtime/schema/src/form/script.cjs"];
    const sdkFaults = [
      "sdk/src/service/new-unit/page.js",
      "sdk/test/fixtures/restricted-build/app/src/page.css",
      "sdk/test/fixtures/restricted-build/assets/page.html",
      "sdk/test/fixtures/web-native/peer.txt",
      "sdk/test/fixtures/web-native-helper/page.js",
      "sdk/test/fixtures/nested/web-native/page.html",
      "sdk/test/fixtures/nested/restricted-build/assets/peer.txt",
    ];
    async function check(shouldPass: boolean) {
      const result = await run(
        path.join(consumerRoot, "node_modules/.bin/habitat"),
        ["check", "--rule", "runtime_schema_v1_structure", "--rule", "terminal_sdk_v1_structure"],
        { cwd: consumerRoot }
      );
      expect(result, result.stderr || result.stdout).toMatchObject({
        exitCode: shouldPass ? 0 : 1,
        stderr: "",
      });
      const report = JSON.parse(result.stdout);
      expect(report).toMatchObject({ _tag: "Completed", ok: shouldPass });
      expect(report.applications).toHaveLength(2);
      for (const [instanceId, faults] of [
        ["runtime-schema", schemaFaults],
        ["terminal-sdk", sdkFaults],
      ] as const) {
        const application = report.applications.find(
          (entry: { instanceId: string }) => entry.instanceId === instanceId
        );
        expect(application).toMatchObject({
          disposition: { kind: "evaluated" },
          status: shouldPass ? "pass" : "fail",
        });
        expect(application.findings).toHaveLength(shouldPass ? 0 : faults.length);
        if (!shouldPass) {
          for (const file of faults) {
            expect(application.findings).toContainEqual(
              expect.objectContaining({ code: "unexpected-child", path: `packages/core/${file}` })
            );
          }
        }
      }
    }

    for (const file of [
      "runtime/schema/src/form/number.ts",
      "runtime/schema/test/form/number.test.ts",
      "sdk/src/service/new-unit/value.ts",
      "sdk/test/fixtures/web-native-helper/runner.ts",
      "sdk/test/fixtures/nested/web-native/runner.ts",
    ]) {
      await add(file);
    }
    await check(true);
    const faults = [...schemaFaults, ...sdkFaults];
    for (const file of faults) await add(file);
    await check(false);
    for (const file of faults) await rm(path.join(core, file));
    await check(true);
  }, 60_000);

  function runtimeHarnessFixture(version: 4 | 5 | 6 | 7) {
    const fixtureId = `runtime-harnesses-v${version}-acceptance`;
    const relativeRoot = `packages/${fixtureId}`;
    const fixtureRoot = path.join(consumerRoot, relativeRoot);
    const habitat = path.join(consumerRoot, "node_modules/.bin/habitat");
    const check = async (
      rule: "structure" | "imports" | "both",
      failure?: { readonly code?: string; readonly path?: string }
    ) => {
      const rules = (rule === "both" ? ["structure", "imports"] : [rule]).map((name) => ({
        ruleId: `runtime_harnesses_v${version}_${name}`,
        runner: name === "structure" ? "habitat" : "grit",
      }));
      const args = ["check", "--instance", fixtureId];
      for (const { ruleId } of rules) args.push("--rule", ruleId);
      const result = await run(habitat, args, { cwd: consumerRoot });
      expect(result, result.stderr || result.stdout).toMatchObject({
        exitCode: failure ? 1 : 0,
        stderr: "",
      });
      const report = JSON.parse(result.stdout);
      expect(report).toMatchObject({ _tag: "Completed", ok: !failure });
      expect(report.applications).toHaveLength(failure ? 1 : 2);
      for (const { ruleId, runner } of rules) {
        expect(report.applications, ruleId).toContainEqual(
          expect.objectContaining({
            instanceId: fixtureId,
            ownerProject: `@fixture/${fixtureId}`,
            ruleId,
            runner,
            disposition: { kind: "evaluated" },
            status: failure ? "fail" : "pass",
            findings: failure ? expect.arrayContaining([expect.objectContaining(failure)]) : [],
          })
        );
      }
    };
    return { check, fixtureRoot, relativeRoot };
  }

  it("qualifies packed runtime-harnesses@4 web structure and import acquisitions", async () => {
    const { check, fixtureRoot, relativeRoot } = runtimeHarnessFixture(4);
    await check("both");
    for (const file of [
      "package.json",
      "web/runtime.js",
      "web/requests/package.json",
      "web/requests/project.json",
      "web/requests/page.html",
      "web/requests/style.css",
      "test/fixtures/web/package.json",
      "test/fixtures/web/project.json",
      "test/fixtures/web/data.json",
    ]) {
      const absolutePath = path.join(fixtureRoot, file);
      await writeFile(absolutePath, "{}\n");
      try {
        await check("structure", { code: "unexpected-child", path: `${relativeRoot}/${file}` });
      } finally {
        await rm(absolutePath, { force: true });
      }
    }
    const webIndex = path.join(fixtureRoot, "web/index.ts");
    const webIndexBytes = await readFile(webIndex);
    await rm(webIndex);
    try {
      await check("structure", { code: "missing-required-child", path: `${relativeRoot}/web` });
    } finally {
      await writeFile(webIndex, webIndexBytes);
    }

    const webSource = path.join(fixtureRoot, "web/requests/route.ts");
    const webSourceBytes = await readFile(webSource);
    for (const source of [
      'import { defineApp } from "@habitat-ai/sdk/app";\n',
      'export { acquire } from "../../../providers/acquire";\n',
      'const mounting = require("../../../mounting/src/index");\n',
      'const observation = import("../../../observation/src/index");\n',
    ]) {
      await writeFile(webSource, source);
      try {
        await check("imports", {});
      } finally {
        await writeFile(webSource, webSourceBytes);
      }
    }
    await check("both");
  }, 180_000);

  it("qualifies the packed runtime-harnesses@5 MCP structure and import boundary", async () => {
    const { check, fixtureRoot, relativeRoot } = runtimeHarnessFixture(5);
    const entry = path.join(fixtureRoot, "mcp/index.ts");
    const entryBytes = await readFile(entry);

    await check("both");
    await rm(entry);
    try {
      // The source inventory infers directories from files. Exercise both levels.
      await check("structure", { code: "missing-required-child", path: relativeRoot });
      const sibling = path.join(fixtureRoot, "mcp/transport.ts");
      await writeFile(sibling, "export {};\n");
      try {
        await check("structure", { code: "missing-required-child", path: `${relativeRoot}/mcp` });
      } finally {
        await rm(sibling);
      }
    } finally {
      await writeFile(entry, entryBytes);
    }
    await writeFile(entry, 'export { mount } from "../../mounting/src/index";\n');
    try {
      await check("imports", { path: `${relativeRoot}/mcp/index.ts` });
    } finally {
      await writeFile(entry, entryBytes);
    }
    await check("both");
  }, 180_000);

  it("qualifies the packed runtime-harnesses@6 local structure and import boundary", async () => {
    const { check, fixtureRoot, relativeRoot } = runtimeHarnessFixture(6);
    const entry = path.join(fixtureRoot, "local/index.ts");
    const driver = path.join(fixtureRoot, "local/driver/loop.ts");
    const [entryBytes, driverBytes] = await Promise.all([readFile(entry), readFile(driver)]);

    await check("both");
    await rm(entry);
    try {
      await check("structure", { code: "missing-required-child", path: `${relativeRoot}/local` });
    } finally {
      await writeFile(entry, entryBytes);
    }
    await writeFile(driver, 'export { startApp } from "@habitat-ai/sdk/app";\n');
    try {
      await check("imports", { path: `${relativeRoot}/local/driver/loop.ts` });
    } finally {
      await writeFile(driver, driverBytes);
    }
    await check("both");
  }, 180_000);

  it("qualifies the packed runtime-harnesses@7 Mac host and trial boundaries", async () => {
    const { check, fixtureRoot, relativeRoot } = runtimeHarnessFixture(7);
    await check("both");
    for (const file of [
      "desktop/index.ts",
      "desktop/macos/Launcher.swift",
      "desktop/macos/MenuBar.swift",
      "desktop/macos/Protocol.swift",
      "desktop/macos/Session.swift",
    ]) {
      const target = path.join(fixtureRoot, file);
      const bytes = await readFile(target);
      await rm(target);
      try {
        await check("structure", {
          code: "missing-required-child",
          path: `${relativeRoot}/${path.posix.dirname(file)}`,
        });
      } finally {
        await writeFile(target, bytes);
      }
    }
    for (const file of [
      "desktop/Launcher.swift",
      "desktop/macos/Trial.swift",
      "desktop/macos/extra.ts",
      "test/macos/Launcher.swift",
      "test/fixtures/web/Trial.swift",
    ]) {
      const target = path.join(fixtureRoot, file);
      await writeFile(target, "");
      try {
        await check("structure", { code: "unexpected-child", path: `${relativeRoot}/${file}` });
      } finally {
        await rm(target);
      }
    }
    const helper = path.join(fixtureRoot, "desktop/menu-host.ts");
    const bytes = await readFile(helper);
    await writeFile(helper, 'export { startApp } from "@habitat-ai/sdk/app";\n');
    try {
      await check("imports", { path: `${relativeRoot}/desktop/menu-host.ts` });
    } finally {
      await writeFile(helper, bytes);
    }
    await check("both");
  }, 180_000);

  // The two workspaces can run together. Each test inherits the changes made by
  // the previous test in its own workspace, so keep the children sequential.
  describe("creates the portable Bun repository", {
    concurrent: true,
    shuffle: false,
    timeout: process.platform === "win32" ? 360_000 : 180_000,
  }, () => {
    // A filtered run prepares each prerequisite once under the first selected test's signal.
    let prepared: ReturnType<typeof preparePortablePreset> | undefined;
    const preset = () => (prepared ??= preparePortablePreset());
    let reviewed: ReturnType<typeof assertRequiredCoverage> | undefined;
    async function reviewedPreset() {
      const { root, fixturePath, owner } = await preset();
      return (reviewed ??= assertRequiredCoverage(root, fixturePath, owner));
    }

    let prerequisiteFailed = false;
    beforeEach(({ onTestFailed, skip }) => {
      if (prerequisiteFailed) skip("An earlier preset check failed in this workspace.");
      onTestFailed(() => {
        prerequisiteFailed = true;
      });
    });

    it("activates hooks after Git initialization and checks the installed tools", {
      concurrent: false,
    }, async () => {
      await preset();
    });
    it("enforces reviewed checks in CI and pre-push hooks", {
      concurrent: false,
    }, async () => {
      await reviewedPreset();
    });
    it("checks private application sources and restores the empty preset", {
      concurrent: false,
    }, async () => {
      const checkPrivateApplications = await reviewedPreset();
      await checkPrivateApplications();
    });
  });

  describe("runs the installed greeting example in an existing Bun workspace", {
    concurrent: true,
    shuffle: false,
    timeout: 180_000,
  }, () => {
    // Start once inside the first selected test so its abort signal covers setup.
    let prepared: ReturnType<typeof prepareInstalledExample> | undefined;
    const exampleRoot = () => path.join(acceptanceRoot, "example-consumer");
    const example = () =>
      (prepared ??= prepareInstalledExample({
        root: exampleRoot(),
        run,
        version: installVersion,
        assertCandidateLockfile,
      }));

    it("routes generated Greeting edits to the installed topic and service guides", {
      concurrent: false,
    }, async () => {
      await example();
      const root = exampleRoot();
      const service = path.join(root, "services/greeting");
      const sdk = path.dirname(
        createRequire(path.join(service, "package.json")).resolve("@habitat-ai/sdk/package.json")
      );
      const [topicNotes, serviceNotes, commands, operations, upgrades] = await Promise.all([
        readFile(path.join(root, "plugins/cli/topics/greeting/AGENTS.md"), "utf8"),
        readFile(path.join(service, "AGENTS.md"), "utf8"),
        readFile(
          path.join(root, "node_modules/@habitat-ai/cli/dist/guides/cli-commands.md"),
          "utf8"
        ),
        readFile(path.join(sdk, "dist/guides/author-service.md"), "utf8"),
        readFile(path.join(sdk, "dist/guides/upgrade-services.md"), "utf8"),
      ]);
      expect(topicNotes).toContain("dist/guides/cli-commands.md");
      expect(topicNotes).toContain("Give Greeting a second command");
      expect(topicNotes).toContain("services/greeting/AGENTS.md");
      const welcome = commands
        .split(/^### Give Greeting a second command\r?$/mu)[1]
        ?.split(/^#{1,3} /mu, 1)[0];
      expect(welcome).toContain("commands: [hello, welcome]");
      expect(welcome).toContain("GREETING_LANGUAGE=ro bun apps/greeting/dist/src/index.js welcome");
      expect(serviceNotes).toContain("dist/guides/author-service.md");
      expect(serviceNotes).toContain("dist/guides/upgrade-services.md");
      const heading = "Select service version 12 for one owner";
      expect(serviceNotes).toContain(heading);
      expect(upgrades).toContain(`## ${heading}`);
      expect(serviceNotes).toContain("service_v12_client_lineage");
      expect(serviceNotes).toContain("service_v12_effect_bridge");
      expect(serviceNotes).toContain("service_v12_source_boundary");
      expect(serviceNotes).toContain("Preview a new operation and its callers");
      expect(serviceNotes).toContain("Give managed callers different operations");
      expect(serviceNotes).toContain(
        "bunx --no-install habitat check --owner @example/greeting-service --json"
      );
      const preview = operations
        .split(/^### Preview a new operation and its callers\r?$/mu)[1]
        ?.split(/^#{1,3} /mu, 1)[0];
      expect(preview).toContain("services/greeting/src/client.ts");
      expect(preview).toContain("service_v12_client_lineage");
    });

    it(
      "checks both service@12 clients while the generated greetingService runs",
      { concurrent: false },
      async () => (await example()).checkLineage()
    );
    it(
      "reports and repairs 101 placement findings across the installed commands",
      { concurrent: false },
      async () => (await example()).checkPlacement()
    );
    it(
      "rejects broken checks and verifies repairs with a warm graph",
      { concurrent: false },
      async () => (await example()).checkGates()
    );
    it(
      "rejects a directory import when Bun switches to test code under the same public declaration",
      { concurrent: false },
      async () => (await example()).checkDirectoryEntry()
    );
    // This last step extends the profile and adds new packages to the workspace.
    it(
      "runs the built command, adds French and consumes the declarations",
      { concurrent: false },
      async () => (await example()).runCommand()
    );
  });

  async function preparePortablePreset() {
    const runPresetStage = timedStages(process.platform === "win32" ? "Windows preset" : undefined);
    const name = "preset-consumer";
    const root = path.join(acceptanceRoot, name);
    const cliSpecifier = `@habitat-ai/cli@${installVersion}`;
    const created = await runPresetStage(
      "create workspace",
      "bunx",
      [
        "--bun",
        "create-nx-workspace@24.2.1",
        name,
        `--preset=${cliSpecifier}`,
        "--packageManager=bun",
        // Agent detection can trigger a separate nx@latest lookup during workspace creation.
        "--aiAgents=none",
        "--nxCloud=skip",
        "--interactive=false",
        "--skipGitHubPush=true",
        "--trustThirdPartyPreset=true",
      ],
      {
        cwd: acceptanceRoot,
        // Exercise automatic detection in CI as well as in agent shells.
        env: {
          PATH: process.env.PATH ?? "",
          CLAUDECODE: undefined,
          CLAUDE_CODE: undefined,
          CURSOR_TRACE_ID: undefined,
          OPENCODE: undefined,
          CODEX_THREAD_ID: "habitat-preset-fixture",
        },
        timeoutMs: 180_000,
      }
    );
    expect(created, `${created.stdout}\n${created.stderr}`).toMatchObject({ exitCode: 0 });

    const packagePath = path.join(root, "package.json");
    const nxPath = path.join(root, "nx.json");
    const projectPath = path.join(root, "scripts/habitat/project.json");
    const firstPackage = await readFile(packagePath, "utf8");
    const firstNx = await readFile(nxPath, "utf8");
    const firstProject = await readFile(projectPath, "utf8");
    const presetPackage = JSON.parse(firstPackage) as {
      readonly name: string;
      readonly scripts?: Readonly<Record<string, string>>;
    };
    expect(presetPackage).toMatchObject({
      private: true,
      type: "module",
      packageManager: expect.stringMatching(/^bun@/u),
      nx: { includedScripts: [] },
      scripts: {
        build: "nx run-many -t build",
        check: "bun scripts/habitat/check.mjs",
        "ci:affected": AFFECTED_CI,
        lint: "nx run habitat:lint",
      },
      devDependencies: {
        "@biomejs/biome": "2.6.12",
        "@nx/eslint": "24.2.1",
        "@nx/eslint-plugin": "24.2.1",
        "@typescript-eslint/parser": "8.76.0",
        "@types/node": "26.6.12",
        eslint: "10.17.0",
        typescript: "5.9.3",
      },
    });
    expect(presetPackage).not.toHaveProperty("scripts.prepare");
    expect(presetPackage).not.toMatchObject({
      trustedDependencies: expect.arrayContaining(["@getgrit/cli"]),
    });
    expect(JSON.parse(firstNx)).toMatchObject({
      plugins: [
        "@habitat-ai/cli/nx-plugin",
        { plugin: "@nx/eslint/plugin", options: { targetName: "check:boundaries" } },
      ],
    });
    expect(JSON.parse(firstProject)).toMatchObject({
      name: "habitat",
      tags: ["type:tool", "role:architecture-policy"],
      targets: { lint: { cache: false, inputs: ["{workspaceRoot}/**/*"] } },
    });
    expect(JSON.parse(firstProject)).not.toHaveProperty("projectType");
    await assert.rejects(lstat(path.join(root, "AGENTS.md")), { code: "ENOENT" });
    await assert.rejects(lstat(path.join(root, ".habitat/blueprints")), { code: "ENOENT" });
    const gitRoot = await runPresetStage(
      "resolve Git root",
      "git",
      ["rev-parse", "--show-toplevel"],
      {
        cwd: root,
      }
    );
    expect(gitRoot.exitCode).toBe(0);
    expect(await realpath(gitRoot.stdout.trim())).toBe(await realpath(root));
    const inactiveHooks = await runPresetStage(
      "inspect inactive Git hooks",
      "git",
      ["config", "--local", "--get", "core.hooksPath"],
      { cwd: root }
    );
    expect(inactiveHooks.exitCode).toBe(1);

    const nx = path.join(root, "node_modules/.bin/nx");
    const fixturePath = `${path.join(root, "node_modules/.bin")}${path.delimiter}${process.env.PATH ?? ""}`;
    const biome = await runPresetStage(
      "check Biome",
      path.join(root, "node_modules/.bin/biome"),
      ["--version"],
      {
        cwd: root,
      }
    );
    expect(biome, biome.stderr || biome.stdout).toMatchObject({ exitCode: 0 });
    expect(biome.stdout).toMatch(/\b2\.6\.12\b/u);
    const initialized = await runPresetStage(
      "initialize workspace",
      nx,
      ["generate", "@habitat-ai/cli:init", "--no-interactive"],
      { cwd: root, env: { PATH: fixturePath }, timeoutMs: 120_000 }
    );
    expect(initialized, initialized.stderr || initialized.stdout).toMatchObject({ exitCode: 0 });
    const activatedPackage = await readFile(packagePath, "utf8");
    const lockPath = path.join(root, "bun.lock");
    const lock = ts.parseConfigFileTextToJson(lockPath, await readFile(lockPath, "utf8"));
    expect(lock.error).toBeUndefined();
    const trust = { trustedDependencies: ["@getgrit/cli"] };
    expect(JSON.parse(activatedPackage)).toMatchObject(trust);
    expect(lock.config).toMatchObject(trust);
    await installedGrit(root);
    const activeHooks = await runPresetStage(
      "inspect active Git hooks",
      "git",
      ["config", "--local", "--get", "core.hooksPath"],
      { cwd: root }
    );
    expect(activeHooks, activeHooks.stderr || activeHooks.stdout).toMatchObject({
      exitCode: 0,
      stdout: ".husky/_\n",
    });

    const projects = await installedProjects(nx, root, { PATH: fixturePath }, 60_000);
    expect(Object.keys(projects).sort()).toEqual([presetPackage.name, "habitat"].sort());
    expect(projects.habitat?.data.targets?.lint?.cache).toBe(false);
    const rootTargets = projects[presetPackage.name]?.data.targets;
    for (const target of [
      "build",
      "check",
      "ci",
      "ci:affected",
      "format",
      "lint",
      "test",
      "typecheck",
    ]) {
      expect(rootTargets).not.toHaveProperty(target);
    }

    const repeated = await runPresetStage(
      "repeat preset",
      nx,
      ["generate", "@habitat-ai/cli:preset", "--packageManager=bun", "--no-interactive"],
      { cwd: root, env: { PATH: fixturePath }, timeoutMs: 120_000 }
    );
    expect(repeated, repeated.stderr || repeated.stdout).toMatchObject({ exitCode: 0 });
    expect(await readFile(nxPath, "utf8")).toBe(firstNx);
    expect(await readFile(projectPath, "utf8")).toBe(firstProject);
    expect(await readFile(packagePath, "utf8")).toBe(activatedPackage);

    const runWorkspaceLint = (stage: string) =>
      runPresetStage(stage, nx, ["run", "habitat:lint", "--outputStyle=static"], {
        cwd: root,
        env: {
          ...consumerNxCache(root),
          PATH: fixturePath,
        },
        timeoutMs: 60_000,
      });
    const mixedCaseSource = path.join(root, "UPPER.Ts");
    const nestedSource = path.join(root, "folder.md/real.ts");
    const ignoredSource = path.join(root, "covered.ts");
    const nxIgnore = path.join(root, ".nxignore");
    const sources = [mixedCaseSource, nestedSource, ignoredSource];
    await mkdir(path.dirname(nestedSource));
    await writeFile(nxIgnore, "covered.ts\n", { flag: "wx" });
    for (const source of sources)
      await writeFile(source, "export const value = true;\n", { flag: "wx" });
    try {
      const firstLint = await runWorkspaceLint("run workspace lint");
      expect(firstLint, firstLint.stderr || firstLint.stdout).toMatchObject({ exitCode: 0 });
      // Only change the Nx-ignored file first. A visible edit could mask a stale hit.
      await writeFile(ignoredSource, "debugger;\n");
      const ignored = await runWorkspaceLint("lint an isolated Nx-ignored edit");
      const ignoredOutput = `${ignored.stdout}\n${ignored.stderr}`;
      expect(ignored.exitCode, ignoredOutput).toBe(1);
      expect(ignoredOutput).toContain("covered.ts:1:1 lint/suspicious/noDebugger");
      await writeFile(ignoredSource, "export const value = true;\n");

      await writeFile(mixedCaseSource, "debugger;\n");
      await writeFile(nestedSource, "debugger;\n");
      const visible = await runWorkspaceLint("lint mixed-case and nested TypeScript");
      const visibleOutput = `${visible.stdout}\n${visible.stderr}`;
      expect(visible.exitCode, visibleOutput).toBe(1);
      expect(visibleOutput).toContain("UPPER.Ts:1:1 lint/suspicious/noDebugger");
      expect(visibleOutput.replaceAll("\\", "/")).toContain(
        "folder.md/real.ts:1:1 lint/suspicious/noDebugger"
      );
    } finally {
      await rm(nxIgnore);
      await rm(mixedCaseSource);
      await rm(ignoredSource);
      await rm(path.dirname(nestedSource), { recursive: true });
    }

    const boundaryRoot = await mkdtemp(path.join(root, "boundary-"));
    try {
      const output = path.join(boundaryRoot, "dist");
      const source = path.join(boundaryRoot, "src", "nested");
      await mkdir(output);
      await mkdir(source, { recursive: true });
      const invalid = "export const broken = ;\n";
      await writeFile(path.join(output, "generated.ts"), invalid);
      await writeFile(path.join(source, "source.ts"), invalid);
      const report = path.join(boundaryRoot, "report.json");
      const boundaries = await runPresetStage(
        "exclude generated output from project boundary checks",
        path.join(root, "node_modules/.bin/eslint"),
        [".", "--format", "json", "--output-file", report],
        { cwd: boundaryRoot, env: { PATH: fixturePath }, timeoutMs: 60_000 }
      );
      expect(boundaries, boundaries.stderr || boundaries.stdout).toMatchObject({ exitCode: 1 });
      expect(JSON.parse(await readFile(report, "utf8"))).toMatchObject([
        { filePath: expect.stringMatching(/[/\\]nested[/\\]source\.ts$/u), fatalErrorCount: 1 },
      ]);
    } finally {
      await rm(boundaryRoot, { recursive: true, force: true });
    }

    const generatedAuthority = [
      await readFile(nxPath, "utf8"),
      await readFile(packagePath, "utf8"),
      await readFile(path.join(root, "biome.json"), "utf8"),
      await readFile(path.join(root, "bunfig.toml"), "utf8"),
      await readFile(path.join(root, "eslint.config.mjs"), "utf8"),
      await readFile(projectPath, "utf8"),
      await readFile(path.join(root, "tsconfig.base.json"), "utf8"),
    ].join("\n");
    expect(generatedAuthority).not.toContain("rawr");
    expect(generatedAuthority).not.toContain("pnpm");
    expect(generatedAuthority).not.toContain(workspaceRoot);
    await assertBunLockVersion(root);
    await assertCandidateLockfile(root);

    // Use one tracked subject from the same rule as the offline integrity controls.
    const blueprint = ".habitat/blueprints/grit-acceptance";
    const owner = "tools/grit-acceptance";
    await cp(path.join(consumerRoot, blueprint), path.join(root, blueprint), { recursive: true });
    await mkdir(path.join(root, owner, "src"), { recursive: true });
    await cp(
      path.join(consumerRoot, owner, "project.json"),
      path.join(root, owner, "project.json")
    );
    await writeFile(
      path.join(root, owner, "habitat.toml"),
      gritAcceptanceInstanceToml(["example"])
    );
    await writeFile(path.join(root, owner, "src/example.ts"), "allowed();\n");
    const staged = await run("git", ["add", "--", blueprint, owner], { cwd: root });
    expect(staged, staged.stderr || staged.stdout).toMatchObject({ exitCode: 0 });
    await assertGritEvaluation(root);
    return { root, fixturePath, owner };
  }

  async function assertRequiredCoverage(root: string, fixturePath: string, owner: string) {
    const script = "scripts/required-policy.mjs";
    const record = path.join(root, "scripts/habitat/required-policy.json");
    const inventory = path.join(acceptanceRoot, "approved.json");
    const project = path.join(root, owner, "project.json");
    const name = "@fixture/grit-acceptance";
    const manifest = JSON.parse(await readFile(project, "utf8"));
    manifest.targets = {
      ...manifest.targets,
      check: { executor: "nx:noop" },
      verify: { command: "bun --version" },
    };
    await writeFile(project, JSON.stringify(manifest, null, 2) + "\n");
    await cp(
      path.join(workspaceRoot, "apps/habitat/test/fixtures/required-policy.mjs"),
      path.join(root, script)
    );
    const selector = `${owner}/**/*.ts`;
    await declareFixtureSources(root, `${owner}/src`, ["example.ts"], [script], selector);
    await appendFile(
      path.join(root, ".habitat/overlays/repository/rules/fixture_sources/structure.toml"),
      `
[[scopes]]
name = "workspace-files"
kind = "directory"
root = "${owner}"
mode = "open"
required = ["project.json"]
forbidden = ["drafts"]
`
    );
    await cp(
      path.join(consumerRoot, ".habitat/index.json"),
      path.join(root, ".habitat/index.json")
    );
    const options = {
      cwd: root,
      env: {
        ...consumerNxCache(root),
        PATH: fixturePath,
        NX_DEFAULT_OUTPUT_STYLE: "static-failures-only",
      },
      timeoutMs: 60_000,
    };
    const check = () => run("bun", [script, inventory], options);
    const review = async (...flags: string[]) => {
      const result = await run(
        "bunx",
        [
          "--no-install",
          "nx",
          "generate",
          "@habitat-ai/cli:review-policy",
          "--no-interactive",
          ...flags,
        ],
        options
      );
      expect(result.exitCode, result.stderr + result.stdout).toBe(0);
      return result.stdout;
    };
    const commit = async (message: string) => {
      const added = await run("git", ["add", "--all"], { cwd: root });
      expect(added, added.stderr).toMatchObject({ exitCode: 0 });
      const saved = await run(
        "git",
        [
          "-c",
          "user.name=Fixture",
          "-c",
          "user.email=fixture@example.invalid",
          "-c",
          "commit.gpgSign=false",
          "commit",
          "-m",
          message,
        ],
        { cwd: root }
      );
      expect(saved, saved.stderr).toMatchObject({ exitCode: 0 });
    };
    const before = await readFile(record, "utf8");
    expect(await review("--dry-run")).toContain(name);
    expect(await readFile(record, "utf8")).toBe(before);
    await review();
    const reviewed = JSON.parse(await readFile(record, "utf8"));
    reviewed.requiredTargets = [{ project: name, target: "verify" }];
    await writeFile(record, JSON.stringify(reviewed, null, 2) + "\n");
    const accepted = await readFile(record, "utf8");
    const rootPackage = path.join(root, "package.json");
    const custom = JSON.parse(await readFile(rootPackage, "utf8"));
    custom.scripts.ci = "bun --version && bun scripts/habitat/check.mjs --ci";
    custom.scripts.check = "nx run-many -t check";
    await writeFile(rootPackage, JSON.stringify(custom, null, 2) + "\n");
    const adopted = await run(
      "bunx",
      [
        "--no-install",
        "nx",
        "generate",
        "@habitat-ai/cli:init",
        "--checks-only",
        "--no-interactive",
      ],
      options
    );
    expect(adopted, adopted.stderr + adopted.stdout).toMatchObject({ exitCode: 0 });
    custom.scripts.check = "bun scripts/habitat/check.mjs";
    expect(JSON.parse(await readFile(rootPackage, "utf8"))).toEqual(custom);
    expect(await readFile(record, "utf8")).toBe(accepted);
    const approved = JSON.parse(accepted);
    expect(approved.owners).toEqual([
      expect.objectContaining({
        owner: name,
        root: owner,
        instance: expect.objectContaining({
          id: "grit-acceptance",
          blueprint: "grit-acceptance",
          version: 1,
          source: "local",
          sha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
        }),
      }),
      {
        owner: "habitat",
        root: "scripts/habitat",
        overlay: expect.stringMatching(/^[a-f0-9]{64}$/u),
      },
    ]);
    await commit("Adopt protected policy job");
    await cp(record, inventory);
    const covered = await check();
    expect(covered, covered.stderr + covered.stdout).toMatchObject({ exitCode: 0 });
    expect(covered.stdout).toContain("Verified Habitat policy at ");
    expect(covered.stdout).toContain("grit_acceptance_no_forbidden");
    const hook = () => run("git", ["hook", "run", "pre-push", "--", "origin"], options);
    const passed = await hook();
    expect(passed.exitCode, passed.stderr + passed.stdout).toBe(0);
    expect(passed.stdout + passed.stderr).toContain(
      "Habitat verified the check graph for 2 reviewed owners"
    );

    // Each selected edit reaches the policy through a different input.
    const toolingPath = path.join(root, "scripts/habitat/project.json");
    const toolingText = await readFile(toolingPath, "utf8");
    const tooling = JSON.parse(toolingText);
    const probe = `${owner}/probe.ts`;
    const child = `${owner}/src/notes`;
    const extra = `${child}/draft.md`;
    const affectedOptions = { ...options, env: { ...options.env, NX_LEGACY_AFFECTED: "false" } };
    tooling.namedInputs = {
      ...tooling.namedInputs,
      [`{workspaceRoot}/${selector}`]: ["{workspaceRoot}/elsewhere/**/*"],
    };
    await writeFile(path.join(root, probe), "export {};\n", { flag: "wx" });
    try {
      await writeFile(toolingPath, JSON.stringify(tooling));
      const forbidden = `${owner}/drafts/note.md`;
      const permitted = `${owner}/docs/note.md`;
      const selection = await run(
        "bunx",
        [
          "--no-install",
          "nx",
          "affected",
          "-t",
          "habitat:rule:fixture_sources,check:policy",
          `--files=${probe},${forbidden},${permitted}`,
          "--explain=stdout",
        ],
        affectedOptions
      );
      expect(selection.exitCode, selection.stderr + selection.stdout).toBe(0);
      const { affected } = JSON.parse(selection.stdout);
      for (const task of ["habitat:habitat:rule:fixture_sources", "habitat:check:policy"]) {
        expect(affected[task]).toContainEqual(expect.objectContaining({ file: probe }));
        expect(affected[task]).toContainEqual(expect.objectContaining({ file: forbidden }));
        expect(affected[task]).not.toContainEqual(expect.objectContaining({ file: permitted }));
      }
    } finally {
      await rm(path.join(root, probe));
      await writeFile(toolingPath, toolingText);
    }

    // Only the closed directory covers a new Markdown file below its first child.
    await mkdir(path.join(root, child));
    try {
      await writeFile(path.join(root, extra), "unexpected\n", { flag: "wx" });
      const affected = await run(
        "bunx",
        ["--no-install", "nx", "affected", "-t", "check:policy", `--files=${extra}`],
        affectedOptions
      );
      const output = affected.stdout + affected.stderr;
      expect(affected.exitCode, output).toBe(1);
      expect(output).toContain(`habitat: fixture_sources failed at "${child}"`);
      expect(output).toContain("unexpected-child");
    } finally {
      await rm(path.join(root, child), { recursive: true });
    }

    const original = await readFile(project, "utf8");
    delete manifest.targets.verify;
    await writeFile(project, JSON.stringify(manifest, null, 2) + "\n");
    const missingTarget = await hook();
    expect(missingTarget.exitCode).not.toBe(0);
    expect(missingTarget.stdout + missingTarget.stderr).toContain(name + ":verify");
    delete reviewed.requiredTargets;
    await writeFile(record, JSON.stringify(reviewed, null, 2) + "\n");
    await commit("Drop both a check and its requirement");
    const unapproved = await check();
    expect(unapproved.exitCode).not.toBe(0);
    expect(unapproved.stderr).toContain("differs from the approved selection");
    await writeFile(project, original);
    await writeFile(record, accepted);
    const pattern = path.join(root, ".habitat/blueprints/grit-acceptance/no-forbidden.md");
    const rule = await readFile(pattern, "utf8");
    await writeFile(pattern, rule.replace("forbidden()", "differentCall()"));
    await commit("Substitute the rule body at the same path");
    const changed = await check();
    expect(changed.exitCode).toBe(1);
    expect(changed.stdout + changed.stderr).toContain("changed selection or rule assets");
    await writeFile(pattern, rule);

    const config = JSON.parse(original);
    config.targets = { ...config.targets, "check:policy": { executor: "nx:noop" } };
    await writeFile(project, JSON.stringify(config, null, 2) + "\n");
    await commit("Substitute a zero-exit policy task");
    const skipped = await check();
    expect(skipped.exitCode, skipped.stdout + skipped.stderr).toBe(1);
    expect(skipped.stdout + skipped.stderr).toContain(name + ":check:policy");
    await writeFile(project, original);
    await rm(path.join(root, owner, "habitat.toml"));
    await commit("Lose the final manifest");
    const missing = await check();
    expect(missing.exitCode).toBe(1);
    expect(missing.stdout + missing.stderr).toContain(name + ": missing owner");
    const refused = await hook();
    expect(refused.exitCode, refused.stdout + refused.stderr).not.toBe(0);
    expect(refused.stdout + refused.stderr).toContain(name + ": missing owner");
    await review();
    await commit("Keep only the repository tools");
    const stale = await check();
    expect(stale.exitCode).not.toBe(0);
    expect(stale.stderr).toContain("differs from the approved selection");
    await cp(record, inventory);
    const tools = await check();
    expect(tools.exitCode, tools.stderr + tools.stdout).toBe(0);
    expect(tools.stdout).toContain("Habitat verified the check graph for 1 reviewed owner.");

    return async () => {
      await assertPrivateApplication(root, options, review);

      // Remove the optional tools and their declared sources before claiming an empty preset.
      await rm(path.join(root, script));
      await rm(path.join(root, owner, "src/example.ts"));
      await rm(path.join(root, ".habitat/overlays"), { recursive: true });
      await rm(path.join(root, ".habitat/index.json"));
      await review();
      await commit("Restore the empty bootstrap");
      const bootstrap = await run("bun", ["run", "check"], options);
      expect(bootstrap.exitCode, bootstrap.stderr + bootstrap.stdout).toBe(0);
      expect(bootstrap.stdout).toContain("Habitat verified the check graph for 0 reviewed owners");
    };
  }

  async function assertPrivateApplication(
    root: string,
    options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number },
    review: () => Promise<string>
  ) {
    // Both native applications share the existing repository checker.
    const app = "extensions/command";
    const directory = path.join(root, app);
    const guest = "native/guest";
    const guestDirectory = path.join(root, guest);
    const source = path.join(guestDirectory, "src");
    const packet = path.join(root, ".habitat/overlays/repository/rules/fixture_sources");
    const rulePath = path.join(packet, "rule.json");
    const structurePath = path.join(packet, "structure.toml");
    const existing = await readFile(structurePath, "utf8");
    const rule = JSON.parse(await readFile(rulePath, "utf8"));
    for (const project of [app, guest]) {
      rule.pathCoverage[0].patterns.push(
        `${project}/src/**`,
        `${project}/package.json`,
        `${project}/project.json`
      );
    }
    await writeFile(rulePath, JSON.stringify(rule));
    const guide = await readFile(
      path.join(root, "node_modules/@habitat-ai/cli/dist/guides/source-placement.md"),
      "utf8"
    );
    const section = guide.split(/^## Declare private application source\r?$/mu)[1];
    if (!section) throw new Error("Missing private source section in source-placement.md.");
    const examples = section
      .split(/^## /mu, 1)[0]
      .split("```toml")
      .slice(1)
      .map((block) => block.split("```")[0]);
    expect(examples).toHaveLength(2);
    await writeFile(structurePath, existing + examples.join("\n"));
    const application = {
      name: "native-command",
      projectType: "application",
      targets: { check: { command: "bun -e 'process.exit(1)'" } },
    };
    const pkg = { name: "command-package", private: true };
    const projectFile = path.join(directory, "project.json");
    const packageFile = path.join(directory, "package.json");
    await mkdir(path.join(directory, "src"), { recursive: true });
    await writeFile(projectFile, JSON.stringify(application));
    await writeFile(packageFile, JSON.stringify(pkg));
    await writeFile(path.join(directory, "src/command.ts"), 'import "./helper";\n');
    await writeFile(path.join(directory, "src/helper.ts"), "export {};\n");
    for (const folder of ["routes", "features/guest", "styles"]) {
      await mkdir(path.join(source, folder), { recursive: true });
    }
    await writeFile(
      path.join(guestDirectory, "project.json"),
      JSON.stringify({
        name: "native-guest",
        projectType: "application",
        targets: { check: { executor: "nx:noop" } },
      })
    );
    await writeFile(
      path.join(guestDirectory, "package.json"),
      JSON.stringify({ name: "guest-package", private: true })
    );
    await writeFile(
      path.join(source, "routes/guest.$id.tsx"),
      'import "../styles/guest.css";\nexport { default } from "../features/guest/card";\n'
    );
    await writeFile(
      path.join(source, "features/guest/card.tsx"),
      'export default function GuestCard() { return "Guest"; }\n'
    );
    await writeFile(path.join(source, "vite-env.d.ts"), 'declare module "*.css";\n');
    await writeFile(path.join(source, "styles/guest.css"), ".guest { display: block; }\n");
    await writeFile(path.join(source, "AGENTS.md"), "# Guest app\n");
    await review();
    const cli = (...args: string[]) =>
      run("bun", ["node_modules/@habitat-ai/cli/bin/run.js", ...args, "--json"], options);
    const placement = await cli("resolve", "--placement");
    expect(placement.exitCode, placement.stderr + placement.stdout).toBe(0);
    const { privateSources } = JSON.parse(placement.stdout);
    expect(privateSources).toHaveLength(2);
    expect(privateSources).toEqual(
      expect.arrayContaining([
        {
          root: app,
          name: application.name,
          members: [`${app}/src/command.ts`, `${app}/src/helper.ts`],
        },
        {
          root: guest,
          name: "native-guest",
          members: [
            `${guest}/src/features/guest/card.tsx`,
            `${guest}/src/routes/guest.$id.tsx`,
            `${guest}/src/vite-env.d.ts`,
          ],
        },
      ])
    );
    const host = async (failure?: string) => {
      const result = await run(
        "bun",
        ["run", "check", "--exclude=native-command", "--parallel=2", "--outputStyle=static"],
        options
      );
      const log = result.stdout + result.stderr;
      expect(result.exitCode, log).toBe(failure ? 1 : 0);
      expect(log, log).toContain(
        failure ?? "Habitat verified the check graph for 1 reviewed owner."
      );
      if (failure) expect(log).not.toContain("Habitat verified the check graph");
      return log;
    };
    await host();
    // A warm check must catch an unimported module in a directory that held only CSS.
    const unused = `${guest}/src/styles/unused.ts`;
    await writeFile(path.join(root, unused), "export {};\n");
    await host(unused);
    await rm(path.join(root, unused));
    expect(await host()).toContain("Nx read the output from the cache");
    // Nx alone loses the application. Static placement still has both canonical manifests.
    const ignore = path.join(root, ".nxignore");
    await writeFile(ignore, app + "/\n", { flag: "wx" });
    const declared = await cli("resolve", "--placement");
    expect(declared.exitCode, declared.stderr).toBe(0);
    expect(JSON.parse(declared.stdout).privateSources).toEqual(privateSources);
    await host("Restore exactly one Nx application named native-command");
    await rm(ignore);
    await rm(rulePath);
    await host("restore the missing overlay rules for scripts/habitat");
    await writeFile(rulePath, JSON.stringify(rule));
    // Catalog reads each manifest before the host compares declarations with live Nx nodes.
    const removeManifest = async (file: string) => {
      await rm(file);
      const result = await cli("resolve", "--placement");
      expect(result.exitCode, result.stderr + result.stdout).toBe(1);
      const report = JSON.parse(result.stdout);
      expect(report).not.toHaveProperty("privateSources");
      expect(report.placementIssues).toContainEqual(
        expect.objectContaining({
          code: "authority-project-placement",
          path: `${app}/${path.basename(file)}`,
        })
      );
    };
    await removeManifest(packageFile);
    await writeFile(packageFile, JSON.stringify({ ...pkg, main: "./dist/command.js" }));
    await host(`${app}/package.json`);
    const focused = await cli("check", "--rule", "fixture_sources");
    expect(focused.exitCode, focused.stderr + focused.stdout).toBe(0);
    expect(JSON.parse(focused.stdout)).toMatchObject({
      ok: true,
      applications: [{ ruleId: "fixture_sources", status: "pass" }],
    });
    await writeFile(packageFile, JSON.stringify(pkg));
    await removeManifest(projectFile);
    await writeFile(projectFile, JSON.stringify({ ...application, projectType: "library" }));
    await host(`${app}/project.json`);
    await writeFile(projectFile, JSON.stringify(application));
    const extra = path.join(directory, "src/sweep.ts");
    await writeFile(extra, "export {};\n");
    await host("sweep.ts");
    const discovery = await cli("resolve");
    expect(discovery.exitCode, discovery.stderr).toBe(0);
    const resolved = JSON.parse(discovery.stdout);
    expect(resolved).not.toHaveProperty("privateSources");
    expect(resolved.catalog.compatibility.rules).toContainEqual(
      expect.objectContaining({ ruleId: "fixture_sources", ownerProject: "habitat" })
    );
    await rm(extra);
    await host();
    await rm(directory, { recursive: true });
    await rm(guestDirectory, { recursive: true });
  }

  it("migrates the 0.28.2 foundation with a Bun catalog and exact generated pins idempotently", async () => {
    // Only the published generator and the initial Nx upgrade plan use the predecessor.
    const previousVersion = "0.28.2";
    const previousNxVersion = "24.1.1";
    const root = path.join(acceptanceRoot, `migration-consumer-foundation-${previousVersion}`);
    const packagePath = path.join(root, "package.json");
    const migrationPath = path.join(root, "migrations.json");
    const historicalEnvironment = {
      ...publicMigrationEnvironment(),
      PATH: migrationFixturePath(root),
    };
    await mkdir(root, { recursive: true });

    const nxPath = path.join(root, "nx.json");
    const baseConfigPath = path.join(root, "tsconfig.base.json");
    const customTarget = { executor: "nx:noop" };
    await writeFile(
      nxPath,
      JSON.stringify({
        plugins: ["@habitat-ai/cli/nx-plugin"],
        targetDefaults: { "fixture:untouched": customTarget },
      })
    );
    await writeFile(
      packagePath,
      JSON.stringify({
        name: "habitat-foundation-migration-consumer",
        private: true,
        type: "module",
        packageManager: "bun@1.5.0",
        workspaces: ["plugins/web/*", "tools/fixture/*"],
        scripts: { report: "bun ./tools/report.ts" },
        devDependencies: {
          "@habitat-ai/cli": previousVersion,
          "@habitat-ai/sdk": previousVersion,
          "@nx/workspace": previousNxVersion,
          nx: previousNxVersion,
        },
      })
    );
    const installedPreviousPair = await run(
      "bun",
      ["install", `--registry=${PUBLIC_NPM_REGISTRY}`],
      { cwd: root, env: historicalEnvironment, timeoutMs: 120_000 }
    );
    expect(
      installedPreviousPair,
      installedPreviousPair.stderr || installedPreviousPair.stdout
    ).toMatchObject({ exitCode: 0 });
    await assertMigrationVersions(root, previousVersion, previousNxVersion);
    const git = await run("git", ["init", "--quiet"], { cwd: root, env: historicalEnvironment });
    expect(git, git.stderr || git.stdout).toMatchObject({ exitCode: 0 });
    await writeFile(path.join(root, ".gitignore"), "node_modules/\ndist/\n.nx/\n.habitat/cache/\n");

    const nx = path.join(root, "node_modules/.bin/nx");
    const initialized = await run(nx, ["generate", "@habitat-ai/cli:init", "--no-interactive"], {
      cwd: root,
      env: historicalEnvironment,
      timeoutMs: 120_000,
    });
    expect(initialized, initialized.stderr || initialized.stdout).toMatchObject({ exitCode: 0 });
    await assertMigrationVersions(root, previousVersion, previousNxVersion);
    expect(JSON.parse(await readFile(packagePath, "utf8")).trustedDependencies).toContain(
      "@getgrit/cli"
    );

    const untouchedApp = "apps/untouched/project.json";
    await mkdir(path.join(root, "apps/untouched"), { recursive: true });
    await writeFile(
      path.join(root, untouchedApp),
      JSON.stringify({
        name: "untouched-app",
        projectType: "application",
        targets: { "fixture:untouched": customTarget },
      })
    );
    const untouchedFiles = [
      untouchedApp,
      "scripts/habitat/project.json",
      "eslint.config.mjs",
      "biome.json",
      "bunfig.toml",
    ];
    const service = { name: "@example/greeting-service", directory: "services/greeting" };
    const priorExampleManifests = new Map<string, { dependencies: Record<string, string> }>();
    const generated = await run(nx, ["generate", "@habitat-ai/cli:example", "--no-interactive"], {
      cwd: root,
      env: historicalEnvironment,
      timeoutMs: 120_000,
    });
    expect(generated, generated.stderr || generated.stdout).toMatchObject({ exitCode: 0 });
    for (const directory of [
      "apps/greeting",
      service.directory,
      "plugins/cli/topics/greeting",
      "resources/words",
    ]) {
      const file = path.join(directory, "package.json");
      const example = JSON.parse(await readFile(path.join(root, file), "utf8"));
      expect(example.dependencies["@habitat-ai/sdk"]).toBe(previousVersion);
      if (directory === "apps/greeting") {
        expect(example.dependencies["@habitat-ai/cli"]).toBe(previousVersion);
      }
      priorExampleManifests.set(file, example);
      untouchedFiles.push(
        ...["project.json", "tsconfig.json", "tsconfig.build.json", "habitat.toml"]
          .filter((name) => directory !== service.directory || name !== "habitat.toml")
          .map((name) => path.join(directory, name))
      );
    }
    const topicSource = "plugins/cli/topics/greeting/src/services.ts";
    const serviceSource = path.join(service.directory, "src");
    const clientSource = path.join(serviceSource, "client.ts");
    const baseSource = path.join(serviceSource, "service/base.ts");
    const policyPath = "scripts/habitat/required-policy.json";
    untouchedFiles.push(
      ...(await listFiles(path.join(root, serviceSource)))
        .map((file) => path.join(serviceSource, file))
        .filter((file) => file !== clientSource && file !== baseSource)
    );
    const guard = await prepublicationMigrationGuardEnvironment(root);
    const guardEnvironment = {
      ...guard,
      // Generated packages still request the public predecessor until migration runs.
      BUN_INSTALL_CACHE_DIR: historicalEnvironment.BUN_INSTALL_CACHE_DIR,
    };
    const migrationEnvironment = {
      ...guardEnvironment,
      NX_USE_LOCAL: "true",
      ...(publishedRegistryVersion === undefined
        ? { NX_SKIP_PROVENANCE_CHECK: "true", NX_MIGRATE_USE_REGISTRY_RESOLUTION: "false" }
        : {}),
    };
    const nxApplyArguments = [
      "migrate",
      "--run-migrations=migrations.json",
      "--interactive=false",
      "--agentic=false",
    ];
    const migrateOptions = { cwd: root, env: migrationEnvironment, timeoutMs: 120_000 };
    const installOptions = { cwd: root, env: guardEnvironment, timeoutMs: 120_000 };
    // All Habitat pins still refer to the public release during the Nx upgrade.
    const nxOptions = {
      ...migrateOptions,
      env: { ...migrationEnvironment, ...publicMigrationEnvironment() },
    };
    const nxPlan = await run(
      nx,
      ["migrate", `nx@${CURRENT_NX_VERSION}`, "--interactive=false"],
      nxOptions
    );
    expect(nxPlan, nxPlan.stderr || nxPlan.stdout).toMatchObject({ exitCode: 0 });
    expect(JSON.parse(await readFile(migrationPath, "utf8")).migrations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ package: "nx", name: "24-2-0-update-ai-agents-to-plugins" }),
      ])
    );
    const nxInstall = await run("bun", ["install"], nxOptions);
    expect(nxInstall, nxInstall.stderr || nxInstall.stdout).toMatchObject({ exitCode: 0 });
    await assertMigrationVersions(root, previousVersion, CURRENT_NX_VERSION);
    await assertInstalledVersions(root, {
      "@nx/eslint": CURRENT_NX_VERSION,
      "@nx/eslint-plugin": CURRENT_NX_VERSION,
    });
    const nxApplied = await run(nx, nxApplyArguments, nxOptions);
    expect(nxApplied, nxApplied.stderr || nxApplied.stdout).toMatchObject({ exitCode: 0 });
    await rm(migrationPath);
    for (const [file, prior] of priorExampleManifests) {
      expect(JSON.parse(await readFile(path.join(root, file), "utf8"))).toEqual(prior);
    }
    const aligned = JSON.parse(await readFile(packagePath, "utf8"));
    expect(aligned.scripts).toMatchObject({
      "ci:affected": "nx affected -t build,check,test",
      report: "bun ./tools/report.ts",
    });
    expect(aligned.devDependencies).toMatchObject({
      "@habitat-ai/cli": previousVersion,
      "@habitat-ai/sdk": previousVersion,
      "@nx/eslint": CURRENT_NX_VERSION,
      "@nx/eslint-plugin": CURRENT_NX_VERSION,
      "@nx/workspace": CURRENT_NX_VERSION,
      nx: CURRENT_NX_VERSION,
    });
    // Nx owns the root catalog. Habitat owns the generated packages' exact pins.
    const originalPackage = {
      ...aligned,
      catalog: { "@habitat-ai/cli": previousVersion },
      catalogs: { tools: { "@habitat-ai/sdk": previousVersion } },
      devDependencies: {
        ...aligned.devDependencies,
        "@habitat-ai/cli": "catalog:",
        "@habitat-ai/sdk": "catalog:tools",
      },
    };
    await writeFile(packagePath, JSON.stringify(originalPackage));
    const catalogInstall = await run("bun", ["install"], nxOptions);
    expect(catalogInstall, catalogInstall.stderr || catalogInstall.stdout).toMatchObject({
      exitCode: 0,
    });
    await assertMigrationVersions(root, previousVersion, CURRENT_NX_VERSION);
    const plannedPackage = {
      ...originalPackage,
      catalog: { "@habitat-ai/cli": installVersion },
      catalogs: { tools: { "@habitat-ai/sdk": installVersion } },
    };
    const originalNx = JSON.parse(await readFile(nxPath, "utf8"));
    const originalBaseConfig = JSON.parse(await readFile(baseConfigPath, "utf8"));
    const untouched = await sha256FileSet(root, untouchedFiles);
    const planArguments = ["nx", "migrate", `@habitat-ai/cli@${installVersion}`];
    const applyArguments = ["nx", "migrate", "--run-migrations=migrations.json", "--agentic=false"];
    const savedPlan = "saved-migrations.json";
    const resumeArguments = ["nx", "migrate", `--run-migrations=${savedPlan}`, "--agentic=false"];
    const planned = await run("bunx", planArguments, migrateOptions);
    expect(planned, planned.stderr || planned.stdout).toMatchObject({ exitCode: 0 });
    expect(JSON.parse(await readFile(packagePath, "utf8"))).toEqual(plannedPackage);
    expect(JSON.parse(await readFile(migrationPath, "utf8")).migrations).toEqual([
      expect.objectContaining({
        name: "0-29-0-generated-pins",
        package: "@habitat-ai/cli",
        version: "0.29.0",
      }),
      expect.objectContaining({
        name: "0-43-0-greeting-service",
        package: "@habitat-ai/cli",
        version: "0.43.0",
      }),
      expect.objectContaining({
        name: "0-43-3-affected-policy",
        package: "@habitat-ai/cli",
        version: "0.43.3",
      }),
      expect.objectContaining({
        name: "0-43-6-nested-boundaries",
        package: "@habitat-ai/cli",
        version: "0.43.6",
      }),
    ]);

    const installed = await run("bun", ["install"], installOptions);
    expect(installed, installed.stderr || installed.stdout).toMatchObject({ exitCode: 0 });
    await assertMigrationVersions(root, installVersion, CURRENT_NX_VERSION);

    const guide = await readFile(
      path.join(root, "node_modules/@habitat-ai/cli/dist/guides/upgrade-workspace.md"),
      "utf8"
    );
    const guideLines = guide.split(/\r?\n/u);
    for (const args of [planArguments, applyArguments, resumeArguments]) {
      expect(guideLines).toContain(
        `NX_USE_LOCAL=${migrationEnvironment.NX_USE_LOCAL} bunx ${args.join(" ")}`
      );
    }
    const stateFiles = [
      "package.json",
      "nx.json",
      "tsconfig.base.json",
      "bun.lock",
      ...untouchedFiles,
      ...priorExampleManifests.keys(),
      path.join(service.directory, "habitat.toml"),
      clientSource,
      baseSource,
      topicSource,
      policyPath,
    ];
    const expectedAppliedPackage = {
      ...plannedPackage,
      scripts: { ...plannedPackage.scripts, "ci:affected": AFFECTED_CI },
    };
    let migratedState: string | undefined;
    for (const repeated of [false, true]) {
      if (repeated) await rename(migrationPath, path.join(root, savedPlan));
      const applied = await run(
        "bunx",
        repeated ? resumeArguments : applyArguments,
        migrateOptions
      );
      expect(applied, applied.stderr || applied.stdout).toMatchObject({ exitCode: 0 });
      expect(JSON.parse(await readFile(packagePath, "utf8"))).toEqual(expectedAppliedPackage);
      if (!repeated) {
        // A root script edit does not trigger Nx to install the changed child dependencies.
        expect(applied.stdout + applied.stderr).toContain("bun install");
        const refreshed = await run("bun", ["install"], installOptions);
        expect(refreshed, refreshed.stderr || refreshed.stdout).toMatchObject({ exitCode: 0 });
      } else {
        expect(applied.stdout + applied.stderr).not.toContain(
          "Run bun install to refresh bun.lock"
        );
      }
      const beforeFrozen = await sha256FileSet(root, stateFiles);
      const frozen = await run("bun", ["install", "--frozen-lockfile"], {
        cwd: root,
        env: guardEnvironment,
        timeoutMs: 120_000,
      });
      expect(frozen, frozen.stderr || frozen.stdout).toMatchObject({ exitCode: 0 });
      await assertMigrationVersions(root, installVersion, CURRENT_NX_VERSION);
      await assertInstalledVersions(root, { "@effect/tsgo": "0.79.0" });
      expect(await sha256FileSet(root, stateFiles)).toBe(beforeFrozen);
      if (repeated) expect(beforeFrozen).toBe(migratedState);
      else migratedState = beforeFrozen;
    }

    await rm(path.join(root, savedPlan));
    const plannedAgain = await run("bunx", planArguments, migrateOptions);
    expect(plannedAgain, plannedAgain.stderr || plannedAgain.stdout).toMatchObject({
      exitCode: 0,
    });
    await expect(readFile(migrationPath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    expect(await sha256FileSet(root, stateFiles)).toBe(migratedState);

    const migratedPackage = JSON.parse(await readFile(packagePath, "utf8"));
    expect(migratedPackage).toEqual(expectedAppliedPackage);
    expect(migratedPackage.workspaces).toContain("plugins/web/*");
    expect(migratedPackage.workspaces).toContain("tools/fixture/*");

    const diagnostics = {
      executor: "nx:run-commands",
      cache: true,
      dependsOn: ["^build"],
      options: {
        cwd: "{projectRoot}",
        command: "effect-tsgo tsc@7.1.2 --checkers 1 --noEmit --pretty false -p tsconfig.json",
      },
    };
    const migratedNx = JSON.parse(await readFile(nxPath, "utf8"));
    const expectedNx = structuredClone(originalNx);
    expectedNx.targetDefaults["check:boundaries"].inputs.push({
      fileset: "{workspaceRoot}/{projectRoot}/**/*",
    });
    expect(migratedNx).toEqual(expectedNx);
    expect(migratedNx.targetDefaults["diagnostics:effect"]).toMatchObject(diagnostics);
    const migratedBaseConfig = JSON.parse(await readFile(baseConfigPath, "utf8"));
    expect(migratedBaseConfig).toEqual(originalBaseConfig);
    expect(await sha256FileSet(root, untouchedFiles)).toBe(untouched);
    for (const [file, previous] of priorExampleManifests) {
      expect(JSON.parse(await readFile(path.join(root, file), "utf8"))).toEqual({
        ...previous,
        dependencies: {
          ...previous.dependencies,
          "@habitat-ai/sdk": installVersion,
          ...(file === path.join(service.directory, "package.json") && {
            "@orpc/client": previous.dependencies["@orpc/contract"],
          }),
          ...(file === path.join("apps/greeting", "package.json") && {
            "@habitat-ai/cli": installVersion,
          }),
        },
      });
    }

    for (const { name } of products) {
      const installedRoot = await realpath(path.join(root, "node_modules", name));
      expect(installedRoot.startsWith(path.join(root, "node_modules"))).toBe(true);
      expect(installedRoot.startsWith(workspaceRoot)).toBe(false);
    }
    const cliRequire = createRequire(path.join(root, "node_modules/@habitat-ai/cli/package.json"));
    const cliSdk = await realpath(path.dirname(cliRequire.resolve("@habitat-ai/sdk/package.json")));
    expect(cliSdk).toBe(await realpath(path.join(root, "node_modules/@habitat-ai/sdk")));
    await assertCandidateLockfile(root);
    const projects = await installedProjects(nx, root, guardEnvironment);
    expect(Object.keys(projects)).toEqual(
      expect.arrayContaining(["habitat", "untouched-app", service.name])
    );
    expect(projects[service.name]?.data).toMatchObject({
      targets: {
        check: {
          dependsOn: [...originalNx.targetDefaults.check.dependsOn, "diagnostics:effect"],
        },
        "diagnostics:effect": {
          ...diagnostics,
          options: { ...diagnostics.options, cwd: service.directory },
        },
        build: {},
      },
    });
    const serviceRequire = createRequire(path.join(root, service.directory, "package.json"));
    expect(
      await realpath(path.dirname(serviceRequire.resolve("@habitat-ai/sdk/package.json")))
    ).toBe(cliSdk);
    expect(await readFile(path.join(root, topicSource), "utf8")).toContain(
      "ServiceUse<typeof greetingService>"
    );
    expect(await readFile(path.join(root, baseSource), "utf8")).not.toContain("os.$context");
    const migratedClient = await readFile(path.join(root, clientSource), "utf8");
    expect(migratedClient).toContain("sealService(definition, { view: router })");
    expect(migratedClient).not.toContain("export { type Contract, contract }");
    const selection = await readFile(path.join(root, service.directory, "habitat.toml"), "utf8");
    expect(parseToml(selection).blueprintVersion).toBe(11);
    expect(JSON.parse(await readFile(path.join(root, policyPath), "utf8")).owners).toContainEqual(
      expect.objectContaining({
        owner: service.name,
        instance: expect.objectContaining({ blueprint: "service", version: 11 }),
      })
    );
    const lineage = await run(
      path.join(root, "node_modules/.bin/habitat"),
      ["check", "--instance", service.name, "--rule", "service_v11_client_lineage"],
      installOptions
    );
    expect(lineage.exitCode, lineage.stderr || lineage.stdout).toBe(0);
    expect(JSON.parse(lineage.stdout)).toMatchObject({
      ok: true,
      applications: [
        { instanceId: service.name, ruleId: "service_v11_client_lineage", status: "pass" },
      ],
    });

    // Reapply the preset to upgrade its generated Biome configuration and shared Nx target.
    await assertInstalledVersions(root, { "@biomejs/biome": "2.5.15" });
    const toolingPath = path.join(root, "scripts/habitat/project.json");
    const tooling = JSON.parse(await readFile(toolingPath, "utf8"));
    tooling.targets.lint.inputs.push({ env: "MY_GUARD" });
    const inputComment = "/* Keep MY_GUARD for local checks. */";
    const withComment = () =>
      JSON.stringify(tooling).replace('"inputs":', `${inputComment}"inputs":`);
    await writeFile(
      toolingPath,
      JSON.stringify(tooling).replace('"inputs":[', `"inputs":[${inputComment}`)
    );
    const refreshPreset = () =>
      run(
        nx,
        ["generate", "@habitat-ai/cli:preset", "--packageManager=bun", "--no-interactive"],
        installOptions
      );
    const beforeRefusal = await sha256FileSet(root, stateFiles);
    const refused = await refreshPreset();
    expect(refused.exitCode).not.toBe(0);
    expect(refused.stderr + refused.stdout).toContain("move comments inside targets.lint.inputs");
    expect(await sha256FileSet(root, stateFiles)).toBe(beforeRefusal);
    const previousTooling = withComment();
    await writeFile(toolingPath, previousTooling);
    // The package migration leaves the root tool selection with the workspace owner.
    const priorTypes = migratedPackage.devDependencies["@types/node"];
    expect(priorTypes).toBe("24.19.5");
    const nextTypes = "26.6.12";
    const expectTypesRefusal = async (reason: string) => {
      const before = await sha256FileSet(root, stateFiles);
      const result = await refreshPreset();
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr + result.stdout).toContain(reason);
      expect(await sha256FileSet(root, stateFiles)).toBe(before);
    };
    await expectTypesRefusal(`Pin @types/node@${nextTypes} in devDependencies`);
    const alignedTypes = {
      ...migratedPackage,
      devDependencies: { ...migratedPackage.devDependencies, "@types/node": nextTypes },
    };
    const conflictingTypes = {
      ...alignedTypes,
      overrides: { ...alignedTypes.overrides, "@types/node": priorTypes },
    };
    await writeFile(packagePath, JSON.stringify(conflictingTypes));
    await expectTypesRefusal("incompatible overrides selection for tool '@types/node'");

    await writeFile(packagePath, JSON.stringify(alignedTypes));
    const typesInstall = await run("bun", ["install"], installOptions);
    expect(typesInstall, typesInstall.stderr || typesInstall.stdout).toMatchObject({ exitCode: 0 });
    await assertInstalledVersions(root, { "@types/node": nextTypes });
    const upgradedPreset = await refreshPreset();
    expect(upgradedPreset, upgradedPreset.stderr || upgradedPreset.stdout).toMatchObject({
      exitCode: 0,
    });
    await assertInstalledVersions(root, { "@biomejs/biome": "2.6.12" });
    tooling.targets.lint.cache = false;
    tooling.targets.lint.inputs = ["{workspaceRoot}/**/*", { env: "MY_GUARD" }];
    expect(await readFile(toolingPath, "utf8")).toBe(withComment());
    const refreshedState = await sha256FileSet(root, stateFiles);
    const repeated = await refreshPreset();
    expect(repeated, repeated.stderr || repeated.stdout).toMatchObject({ exitCode: 0 });
    const frozen = await run("bun", ["install", "--frozen-lockfile"], installOptions);
    expect(frozen, frozen.stderr || frozen.stdout).toMatchObject({ exitCode: 0 });
    expect(await sha256FileSet(root, stateFiles)).toBe(refreshedState);
    await assertInstalledVersions(root, { "@types/node": nextTypes });
    expect(JSON.parse(await readFile(packagePath, "utf8")).devDependencies["@types/node"]).toBe(
      nextTypes
    );
    // With Biome aligned, a custom CI owner can refresh just the stale lint target.
    const custom = JSON.parse(await readFile(packagePath, "utf8"));
    custom.devDependencies["@types/node"] = ">=24.19.0 <=24.19.5";
    custom.scripts.ci = "bun --version && bun scripts/habitat/check.mjs --ci";
    custom.scripts["ci:affected"] = "nx affected -t build,check,test,verify";
    await writeFile(packagePath, JSON.stringify(custom, null, 2) + "\n");
    const ownerInstall = await run("bun", ["install"], installOptions);
    expect(ownerInstall.exitCode, ownerInstall.stderr + ownerInstall.stdout).toBe(0);
    await assertInstalledVersions(root, { "@types/node": "24.19.5" });
    const expected = await sha256FileSet(root, stateFiles);
    await writeFile(toolingPath, previousTooling);
    const check = () =>
      run("bun", ["run", "check", "--parallel=2", "--outputStyle=static"], {
        ...installOptions,
        env: { ...guardEnvironment, ...consumerNxCache(root) },
      });
    const stale = await check();
    expect(stale.exitCode).not.toBe(0);
    const repair = ["--no-install", "nx", "generate", "@habitat-ai/cli:init", "--checks-only"];
    const output = stale.stderr + stale.stdout;
    expect(output).toContain("@biomejs/biome@2.6.12");
    expect(output).toContain(`bunx ${repair.join(" ")} --dry-run`);
    const beforePreview = await sha256FileSet(root, stateFiles);
    const preview = await run("bunx", [...repair, "--dry-run"], installOptions);
    expect(preview.exitCode, preview.stderr + preview.stdout).toBe(0);
    expect(preview.stdout).toContain("scripts/habitat/project.json");
    expect(await sha256FileSet(root, stateFiles)).toBe(beforePreview);
    const repaired = await run("bunx", [...repair, "--no-interactive"], installOptions);
    expect(repaired.exitCode, repaired.stderr + repaired.stdout).toBe(0);
    expect(await sha256FileSet(root, stateFiles)).toBe(expected);
    const checked = await check();
    expect(checked.exitCode, checked.stderr + checked.stdout).toBe(0);
    expect(checked.stdout).toContain("Habitat verified the check graph for 5 reviewed owners.");
    expect(checked.stdout).toContain(`${service.name}:"diagnostics:effect"`);
    const upgraded = JSON.parse(
      await readFile(path.join(root, service.directory, "package.json"), "utf8")
    );
    expect(upgraded.dependencies["@habitat-ai/sdk"]).toBe(installVersion);
    expect(
      JSON.parse(await readFile(path.join(root, service.directory, "tsconfig.json"), "utf8"))
    ).toMatchObject({ include: ["src", "test"] });
    expect(
      JSON.parse(await readFile(path.join(root, service.directory, "tsconfig.build.json"), "utf8"))
    ).toMatchObject({ include: ["src"] });

    // The historical migration stops at 11. Only this owner now opts in to 12.
    const policyFile = path.join(root, policyPath);
    const readSelection = async (): Promise<RequiredPolicy> =>
      JSON.parse(await readFile(policyFile, "utf8"));
    const reviewed = await readSelection();
    const binding = reviewed.owners.find((row) => row.owner === service.name)!.instance!;
    expect(binding.version).toBe(11);
    await writeFile(
      path.join(root, service.directory, "habitat.toml"),
      selection.replace("blueprintVersion = 11", "blueprintVersion = 12")
    );
    const proposed = await sha256FileSet(root, stateFiles);
    const preserved = stateFiles.filter((file) => file !== policyPath);
    const unchanged = await sha256FileSet(root, preserved);
    const unreviewed = await check();
    expect(unreviewed.exitCode).not.toBe(0);
    const diagnostic = unreviewed.stderr + unreviewed.stdout;
    expect(diagnostic).toContain(`${service.name}: changed selection or rule assets`);
    expect(diagnostic).toContain("@habitat-ai/cli:review-policy --dry-run");

    const review = async (...flags: string[]) => {
      const result = await run(
        "bunx",
        [
          "--no-install",
          "nx",
          "generate",
          "@habitat-ai/cli:review-policy",
          "--no-interactive",
          ...flags,
        ],
        installOptions
      );
      expect(result.exitCode, result.stderr + result.stdout).toBe(0);
      return result.stdout;
    };
    const diff = await review("--dry-run");
    const owner = `${service.name} ${service.directory} @habitat-ai/sdk service`;
    expect(diff).toContain(`- ${owner}@11`);
    expect(diff).toContain(`+ ${owner}@12`);
    expect(await sha256FileSet(root, stateFiles)).toBe(proposed);
    await review();
    expect(await sha256FileSet(root, preserved)).toBe(unchanged);
    const adopted = await readSelection();
    const updated = adopted.owners.find((row) => row.owner === service.name)!.instance!;
    expect(updated.sha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(updated.sha256).not.toBe(binding.sha256);
    expect(adopted).toEqual({
      ...reviewed,
      owners: reviewed.owners.map((row) =>
        row.owner === service.name
          ? { ...row, instance: { ...binding, version: 12, sha256: updated.sha256 } }
          : row
      ),
    });
    const selected = await run(
      "bunx",
      ["--no-install", "habitat", "check", "--owner", service.name, "--json"],
      installOptions
    );
    expect(selected.exitCode, selected.stderr + selected.stdout).toBe(0);
    const { applications } = JSON.parse(selected.stdout);
    expect(applications).toHaveLength(9);
    const ids = new Set<string>();
    for (const application of applications) {
      expect(application).toMatchObject({
        instanceId: service.name,
        ruleId: expect.stringMatching(/^service_v12_/u),
        disposition: { kind: "evaluated" },
        status: "pass",
      });
      ids.add(application.ruleId);
    }
    expect(ids.size).toBe(9);
    expect(ids).toContain("service_v12_effect_bridge");
    expect(ids).toContain("service_v12_source_boundary");
    const verified = await check();
    expect(verified.exitCode, verified.stderr + verified.stdout).toBe(0);
    expect(verified.stdout).toContain("Habitat verified the check graph for 5 reviewed owners.");
  }, 360_000);

  it("protects the installed pair's native service and command outcomes across telemetry modes", async () => {
    await assertCandidateLockfile(consumerRoot);
    const fixture = path.join(
      workspaceRoot,
      "apps/habitat/test/fixtures/telemetry-outcomes/verify.mjs"
    );
    const result = await run("node", [fixture], { cwd: consumerRoot, timeoutMs: 60_000 });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ scenario: "handled", mode: "healthy", code: 1 }),
        expect.objectContaining({ scenario: "direct", mode: "healthy", logs: 5 }),
      ])
    );
  }, 70_000);

  it("protects the installed pair's native telemetry wire and diagnostics through bounded release", async () => {
    await assertCandidateLockfile(consumerRoot);
    const fixture = path.join(workspaceRoot, "apps/habitat/test/fixtures/telemetry-privacy.mjs");
    // The fixture's default is the protected contract, including registry acceptance.
    const result = await run("node", [fixture], { cwd: consumerRoot, timeoutMs: 60_000 });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr === "").toBe(true);
    expect(JSON.parse(result.stdout)).toMatchObject({
      policy: "protected",
      reports: [
        "healthy",
        "disabled",
        "unreachable",
        "stalled",
        "rejected",
        "retrying",
        "recovered",
        "response",
      ].map((mode) => ({
        mode,
        wireMarkers: 0,
        diagnosticMarkers: 0,
        naturalExit: true,
      })),
    });
  }, 70_000);

  it("exports a connected agent-plugin native telemetry trace from the installed pair", async () => {
    await withInstalledOperation(async (signal) => {
      const receiver = await receiveAgentPluginTelemetry();
      const selection = {
        commandId: "agent:plugins:check",
        procedure: "releases.releaseInputRecord",
      };
      // Native Windows shell discovery needs platform variables, not the user's state homes.
      const env: NodeJS.ProcessEnv = {
        PATH: process.env.PATH,
        SYSTEMROOT: process.env.SYSTEMROOT,
        COMSPEC: process.env.COMSPEC,
        PATHEXT: process.env.PATHEXT,
        PSModulePath: process.env.PSModulePath,
        WINDIR: process.env.WINDIR,
        SHELL: process.env.SHELL,
        HOME: path.join(acceptanceRoot, "runtime/home"),
        USERPROFILE: path.join(acceptanceRoot, "runtime/home"),
        APPDATA: path.join(acceptanceRoot, "runtime/config"),
        LOCALAPPDATA: path.join(acceptanceRoot, "runtime/cache"),
        XDG_CONFIG_HOME: path.join(acceptanceRoot, "runtime/config"),
        XDG_CACHE_HOME: path.join(acceptanceRoot, "runtime/cache"),
        XDG_DATA_HOME: path.join(acceptanceRoot, "runtime/data"),
        TMPDIR: path.join(acceptanceRoot, "runtime/tmp"),
        TEMP: path.join(acceptanceRoot, "runtime/tmp"),
        TMP: path.join(acceptanceRoot, "runtime/tmp"),
        NO_COLOR: "1",
        NODE_ENV: "production",
        HABITAT_TELEMETRY: receiver.configuration(selection),
      };
      let commandNumber = 0;
      const command = async (
        args: readonly string[],
        stdin?: Uint8Array,
        overrides: NodeJS.ProcessEnv = {}
      ) => {
        const current = ++commandNumber;
        try {
          return await runAgentPluginCommand({
            cliRoot: path.join(consumerRoot, "node_modules/@habitat-ai/cli"),
            cwd: consumerRoot,
            env: { ...env, ...overrides },
            args,
            stdin,
            signal,
          });
        } catch (cause) {
          throw new Error(
            `Connected telemetry command ${current} (${args.join(" ")}) failed after ${receiver.requests.length} OTLP requests.`,
            { cause }
          );
        }
      };
      try {
        const help = await command(["agent", "plugins", "check", "--help"], undefined, {
          HABITAT_TELEMETRY: "not-json",
        });
        expect(help, help.stderr).toMatchObject({ code: 0 });
        expect(help.stdout).not.toContain("--dry-run");
        expect(help.stdout).not.toContain("--yes");
        const refusal = await command(["agent", "plugins", "check", "--unknown-native-flag"]);
        expect(refusal.code).not.toBe(0);
        expect(receiver.requests).toEqual([]);

        const body = new TextEncoder().encode(
          JSON.stringify({
            schemaVersion: 1,
            contentAuthority: "installed-telemetry-proof",
            members: [{ kind: "agent-plugin", pluginId: "alpha", vendor: [], curation: [] }],
            ownershipClaims: [],
            locks: [],
            qualityPolicies: [],
          })
        );
        const args = ["agent", "plugins", "check", "--mode", "release-input-record"];
        const invalidConfiguration = await command(args, body, {
          HABITAT_TELEMETRY: '{"authorization":"fixture-secret',
        });
        expect(invalidConfiguration.code).not.toBe(0);
        expect(invalidConfiguration.stderr).toContain("HABITAT_TELEMETRY must contain valid JSON.");
        expect(invalidConfiguration.stderr).not.toContain("fixture-secret");
        expect(receiver.requests).toEqual([]);
        const encoded = await command(args, body);
        expect(encoded, encoded.stderr || encoded.stdout).toMatchObject({ code: 0 });
        expect(encoded.stdout.endsWith("\n")).toBe(true);
        expect(encoded.stdout.endsWith("\n\n")).toBe(false);
        const first = assertAgentPluginTrace({
          requests: receiver.requests,
          ...selection,
        });
        receiver.requests.length = 0;
        const repeated = await command(args, new TextEncoder().encode(encoded.stdout), {
          HABITAT_TELEMETRY: receiver.configuration(selection, "traces"),
        });
        expect(new Set(receiver.requests.map(({ path }) => path))).toEqual(new Set(["/v1/traces"]));
        expect(repeated, repeated.stderr || repeated.stdout).toMatchObject({
          code: 0,
          stdout: encoded.stdout,
        });
        const second = assertAgentPluginTrace({
          requests: receiver.requests,
          ...selection,
        });
        expect(second).not.toBe(first);
        receiver.requests.length = 0;
        const malformed = await command(
          [...args, "--json"],
          new TextEncoder().encode("{not-json\n")
        );
        expect(malformed).toMatchObject({ code: 1, stderr: "" });
        expect(JSON.parse(malformed.stdout)).toMatchObject({
          operation: "releases.releaseInputRecord",
          result: { ok: false, issues: [{ code: "INVALID_JSON" }] },
        });
        assertAgentPluginTrace({
          requests: receiver.requests,
          ...selection,
        });
        expect(JSON.stringify(receiver.requests)).not.toContain("not-json");
        expect(receiver.errors).toEqual([]);
      } finally {
        await receiver.close();
      }
    });
  });

  it.skipIf(process.platform === "win32")(
    "bounds installed local plugin reports and reaps a stalled native descendant",
    async () => {
      await withInstalledOperation((signal) =>
        verifyInstalledLocalList({
          cliRoot: path.join(consumerRoot, "node_modules/@habitat-ai/cli"),
          root: path.join(acceptanceRoot, "installed-local-list"),
          bun: resolveBunExecutable(),
          signal,
        })
      );
    },
    45_000
  );

  it("converges a host MCP server through the installed Antigravity target", async () => {
    await withInstalledOperation((signal) =>
      verifyInstalledAntigravity({
        cliRoot: path.join(consumerRoot, "node_modules/@habitat-ai/cli"),
        root: path.join(acceptanceRoot, "installed-antigravity"),
        signal,
      })
    );
  });

  it.skipIf(process.env.HABITAT_NATIVE_AGENT_ACCEPTANCE !== "1")(
    "qualifies the real native agent-plugin lifecycle from the installed pair",
    async () => {
      if (process.platform === "win32") {
        throw new Error("Native agent-plugin acceptance requires qualified POSIX executables.");
      }
      const codex = process.env.HABITAT_ACCEPTANCE_CODEX_BIN;
      const claude = process.env.HABITAT_ACCEPTANCE_CLAUDE_BIN;
      const git = process.env.HABITAT_ACCEPTANCE_GIT_BIN;
      if (codex === undefined || claude === undefined || git === undefined) {
        throw new Error(
          "Native agent-plugin acceptance requires explicit Codex, Claude and Git binaries."
        );
      }
      const proof = await withInstalledOperation((signal) =>
        verifyAgentPluginNativeLifecycle({
          cliRoot: path.join(consumerRoot, "node_modules/@habitat-ai/cli"),
          root: path.join(acceptanceRoot, "agent-plugin-native"),
          binaries: { codex, claude, git },
          signal,
        })
      );
      expect(proof.processInstances).toBe(proof.receipts.length);
    }
  );

  it.skipIf(process.env.HABITAT_NATIVE_AGENT_ACCEPTANCE !== "1" || process.platform !== "darwin")(
    "qualifies Codex skill overlap preview from the installed pair",
    async () => {
      const codex = process.env.HABITAT_ACCEPTANCE_CODEX_BIN;
      const git = process.env.HABITAT_ACCEPTANCE_GIT_BIN;
      if (codex === undefined || git === undefined) {
        throw new Error(
          "Native Codex skill preview acceptance requires explicit Codex and Git binaries."
        );
      }
      await withInstalledOperation(async (signal) => {
        const root = path.join(acceptanceRoot, "codex-skill-consumer");
        await mkdir(root);
        await writeFile(
          path.join(root, "package.json"),
          JSON.stringify({
            name: "codex-skill-preview-consumer",
            private: true,
            dependencies: { "@habitat-ai/cli": installVersion, "@habitat-ai/sdk": installVersion },
          })
        );
        const installed = await run("bun", ["install", "--ignore-scripts"], {
          cwd: root,
          timeoutMs: 120_000,
        });
        expect(installed, installed.stderr || installed.stdout).toMatchObject({ exitCode: 0 });
        await assertCandidateLockfile(root);
        await verifyInstalledCodexSkillPreview({
          cliRoot: path.join(root, "node_modules/@habitat-ai/cli"),
          root: path.join(acceptanceRoot, "codex-skill-preview"),
          codex,
          git,
          signal,
        });
      });
    }
  );

  it("qualifies installed developer repository operations against a real local remote", async () => {
    await withInstalledOperation((signal) =>
      verifyDevRepository({
        cliRoot: path.join(consumerRoot, "node_modules/@habitat-ai/cli"),
        root: path.join(acceptanceRoot, "dev-repository"),
        runFixtureCommand: run,
        signal,
      })
    );
  });

  it("qualifies installed developer worktree operations with native refusal and prefix safety", async () => {
    await withInstalledOperation((signal) =>
      verifyDevWorktrees({
        cliRoot: path.join(consumerRoot, "node_modules/@habitat-ai/cli"),
        root: path.join(acceptanceRoot, "dev-worktrees"),
        runFixtureCommand: run,
        signal,
      })
    );
  });

  it.skipIf(process.env.HABITAT_NATIVE_DEV_ACCEPTANCE !== "1")(
    "qualifies installed developer stack inspection through native Graphite",
    async () => {
      const graphiteBinary = process.env.HABITAT_ACCEPTANCE_GRAPHITE_BIN;
      if (process.platform === "win32" || graphiteBinary === undefined) {
        throw new Error("Native Graphite acceptance requires an explicit POSIX executable.");
      }
      await withInstalledOperation((signal) =>
        verifyDevStack({
          cliRoot: path.join(consumerRoot, "node_modules/@habitat-ai/cli"),
          root: path.join(acceptanceRoot, "dev-stack"),
          runFixtureCommand: run,
          graphiteBinary,
          signal,
        })
      );
    }
  );

  it.skipIf(process.platform === "win32")(
    "runs the packaged bin from an isolated Bun global install without implicit update lookups",
    async () => {
      // Paths with spaces cover the global bin link, its target, and the caller's cwd.
      const bunGlobal = path.join(acceptanceRoot, "bun global");
      const globalProject = path.join(bunGlobal, "install", "global");
      const emptyCwd = path.join(acceptanceRoot, "empty cwd");
      await mkdir(globalProject, { recursive: true });
      await mkdir(emptyCwd);
      const bun = resolveBunExecutable();
      // The caller's PATH supplies Bun, the Node for Nx's postinstall, and any npm guard.
      const env = {
        BUN_INSTALL: bunGlobal,
        BUN_INSTALL_GLOBAL_DIR: globalProject,
        BUN_INSTALL_BIN: path.join(bunGlobal, "bin"),
        PATH: globalChildPath(path.join(bunGlobal, "bin"), process.env.PATH),
      };

      const installSpecifier =
        publishedRegistryVersion === undefined
          ? "@habitat-ai/cli@latest"
          : `@habitat-ai/cli@${installVersion}`;
      const candidateRoutes = new Set(
        products.flatMap(({ name, version }) => [
          `/${name}`,
          `/${name}/-/${path.posix.basename(name)}-${version}.tgz`,
        ])
      );
      type CandidateRouteObservation = {
        readonly route: string;
        readonly validator: boolean;
        readonly startedAt: number;
        status: number | undefined;
        finished: boolean;
        closed: boolean;
        settledMs: number | undefined;
      };
      const maxCandidateRouteObservations = 16;
      const candidateRouteObservations: CandidateRouteObservation[] = [];
      let totalCandidateRouteRequests = 0;
      const recordInstallRequest = (request: IncomingMessage, response: ServerResponse) => {
        const route = request.url?.split("?", 1)[0]?.replace(/%2f/giu, "/");
        if (request.method !== "GET" || route === undefined || !candidateRoutes.has(route)) return;
        totalCandidateRouteRequests += 1;
        if (candidateRouteObservations.length >= maxCandidateRouteObservations) return;
        const observation: CandidateRouteObservation = {
          route,
          validator:
            request.headers["if-none-match"] !== undefined ||
            request.headers["if-modified-since"] !== undefined,
          startedAt: performance.now(),
          status: undefined,
          finished: false,
          closed: false,
          settledMs: undefined,
        };
        candidateRouteObservations.push(observation);
        response.once("finish", () => {
          observation.finished = true;
          observation.status = response.statusCode;
          observation.settledMs ??= Math.round(performance.now() - observation.startedAt);
        });
        response.once("close", () => {
          observation.closed = true;
          if (response.headersSent || observation.finished) {
            observation.status ??= response.statusCode;
          }
          observation.settledMs ??= Math.round(performance.now() - observation.startedAt);
        });
      };
      const formatCandidateRouteOutcomes = () => {
        const formatted = candidateRouteObservations.map((entry) => {
          const entryElapsedMs = entry.settledMs ?? Math.round(performance.now() - entry.startedAt);
          return `${entry.route}[validator=${entry.validator ? "yes" : "no"}, status=${entry.status ?? "pending"}, finish=${entry.finished ? "yes" : "no"}, close=${entry.closed ? "yes" : "no"}, elapsedMs=${entryElapsedMs}]`;
        });
        const overflow =
          totalCandidateRouteRequests > candidateRouteObservations.length
            ? ` (+${totalCandidateRouteRequests - candidateRouteObservations.length} more)`
            : "";
        return `${formatted.join(", ") || "none"}${overflow}`;
      };
      let installOutput: CommandResult | undefined;
      const installStartedAt = performance.now();
      localRegistry?.on("request", recordInstallRequest);
      try {
        const installed = await run(bun, globalCliInstallArgs(installSpecifier), {
          cwd: emptyCwd,
          env,
          reportOutput: (result) => {
            installOutput = result;
          },
          timeoutMs: 180_000,
        });
        if (installed.exitCode !== 0)
          throw new Error(`Bun exited with code ${installed.exitCode}.`);
        console.info(
          `Isolated Bun global install (${installSpecifier}) closed after ${Math.round(performance.now() - installStartedAt)}ms (exit ${installed.exitCode}). Candidate routes observed: ${formatCandidateRouteOutcomes()}.`
        );
      } catch (cause) {
        const elapsedMs = Math.round(performance.now() - installStartedAt);
        const stdout = installOutput?.stdout ?? "";
        const stderr = installOutput?.stderr ?? "";
        // Include fixed markers only. Registry or proxy errors can print private URLs.
        const markers = [
          "Resolving dependencies",
          "Resolved, downloaded and extracted",
          "Saved lockfile",
          "postinstall",
          "error: GET",
          "ConnectionRefused",
          "ETIMEDOUT",
          "IntegrityCheckFailed",
        ].filter((marker) => stdout.includes(marker) || stderr.includes(marker));
        throw new Error(
          `Isolated Bun global install (${installSpecifier}) failed after ${elapsedMs}ms. Candidate routes observed: ${formatCandidateRouteOutcomes()}. Bun markers: ${markers.join(", ") || "none"}. Captured bytes: stdout=${Buffer.byteLength(stdout)}, stderr=${Buffer.byteLength(stderr)}.`,
          { cause }
        );
      } finally {
        localRegistry?.off("request", recordInstallRequest);
      }
      const globalBin = await run(bun, ["pm", "bin", "-g"], { cwd: emptyCwd, env });
      expect(globalBin).toMatchObject({ exitCode: 0, stdout: `${path.join(bunGlobal, "bin")}\n` });
      const located = await run("/bin/sh", ["-c", "command -v habitat"], { cwd: emptyCwd, env });
      expect(located).toMatchObject({
        exitCode: 0,
        stdout: `${path.join(bunGlobal, "bin", "habitat")}\n`,
      });
      const cliRoot = await realpath(path.join(globalProject, "node_modules/@habitat-ai/cli"));
      expect(await realpath(path.join(bunGlobal, "bin", "habitat"))).toBe(
        path.join(cliRoot, "bin", "run.js")
      );
      const cliRequire = createRequire(path.join(cliRoot, "package.json"));
      const cliManifest = cliRequire("./package.json");
      expect(cliManifest.dependencies).not.toHaveProperty("typescript");
      expect(cliManifest.peerDependencies.typescript).toBe("5.9.3 || 6.0.3");
      expect(cliManifest.peerDependenciesMeta?.typescript?.optional).not.toBe(true);
      const compiler = await realpath(cliRequire.resolve("typescript/package.json"));
      expect(compiler.startsWith(`${globalProject}${path.sep}`)).toBe(true);
      expect(["5.9.3", "6.0.3"]).toContain(cliRequire(compiler).version);
      const sdkRoot = await realpath(
        path.dirname(cliRequire.resolve("@habitat-ai/sdk/package.json"))
      );
      expect(sdkRoot.startsWith(`${globalProject}${path.sep}`)).toBe(true);
      expect(JSON.parse(await readFile(path.join(sdkRoot, "package.json"), "utf8"))).toMatchObject({
        name: "@habitat-ai/sdk",
        version: installVersion,
      });

      await assertCandidateLockfile(globalProject);
      if (publishedRegistryVersion === undefined) {
        expect(await readFile(path.join(sdkRoot, "habitat-pack.json"))).toEqual(
          await readFile(path.join(workspaceRoot, "packages/core/sdk/habitat-pack.json"))
        );
      }

      const registryAddress = localRegistry?.address();
      const candidateRegistryUrl =
        registryAddress !== undefined &&
        registryAddress !== null &&
        typeof registryAddress !== "string"
          ? `http://127.0.0.1:${registryAddress.port}`
          : undefined;

      // Candidate commands use the loopback registry, which holds only the candidate pair.
      const commandEnv =
        candidateRegistryUrl !== undefined
          ? { ...env, BUN_CONFIG_REGISTRY: `${candidateRegistryUrl}/` }
          : env;
      let registryRequests = 0;
      const countRequest = () => {
        registryRequests += 1;
      };
      localRegistry?.on("request", countRequest);
      try {
        const version = await run("habitat", ["--version"], { cwd: emptyCwd, env: commandEnv });
        expect(version, version.stderr || version.stdout).toMatchObject({ exitCode: 0 });
        expect(version.stdout).toContain(`@habitat-ai/cli/${installVersion}`);
        const help = await run("habitat", ["--help"], { cwd: emptyCwd, env: commandEnv });
        expect(help, help.stderr || help.stdout).toMatchObject({ exitCode: 0 });
        expect(help.stdout).toMatch(/^ {2}version {2,}/mu);

        // Catalog must parse the preset with the global compiler in a repository with no install.
        const cwd = path.join(acceptanceRoot, "global placement");
        await mkdir(cwd);
        const git = await run("git", ["init", "--quiet"], { cwd });
        expect(git, git.stderr).toMatchObject({ exitCode: 0 });
        // The connected preset owns only the ESLint config. A skipped placement check misses the other file.
        await writeFile(path.join(cwd, "eslint.config.mjs"), "export default [];\n");
        await writeFile(path.join(cwd, "unowned.ts"), "export {};\n");
        await writeFile(
          path.join(cwd, "nx.json"),
          JSON.stringify({
            plugins: [
              "@habitat-ai/cli/nx-plugin",
              { plugin: "@nx/eslint/plugin", options: { targetName: "check:boundaries" } },
            ],
            targetDefaults: { check: { dependsOn: ["check:boundaries"] } },
          })
        );
        const placement = await run("habitat", ["resolve", "--placement", "--json"], {
          cwd,
          env: commandEnv,
        });
        expect(placement.exitCode, placement.stderr || placement.stdout).toBe(1);
        expect(JSON.parse(placement.stdout)).toMatchObject({
          _tag: "Resolved",
          placementIssues: [{ path: "unowned.ts", code: "authority-unowned-source" }],
        });
        expect(registryRequests).toBe(0);

        const checked = await run("habitat", ["version", "check"], {
          cwd: emptyCwd,
          env: commandEnv,
          timeoutMs: 60_000,
        });
        expect(checked, checked.stderr || checked.stdout).toMatchObject({ exitCode: 0 });
        expect(checked.stdout).toContain(`Installed: @habitat-ai/cli@${installVersion}\n`);
        expect(checked.stdout).toContain("Latest stable: @habitat-ai/cli@");
        if (publishedRegistryVersion === undefined) {
          // A positive control: the same environment does reach the counted registry.
          expect(registryRequests).toBeGreaterThan(0);
          const json = await run("habitat", ["version", "check", "--json"], {
            cwd: emptyCwd,
            env: commandEnv,
            timeoutMs: 60_000,
          });
          expect(json, json.stderr || json.stdout).toMatchObject({ exitCode: 0 });
          expect(JSON.parse(json.stdout)).toEqual({
            status: "current",
            packageName: "@habitat-ai/cli",
            installed: installVersion,
            latest: installVersion,
          });
        }
      } finally {
        localRegistry?.off("request", countRequest);
      }
    },
    300_000
  );

  describe("native admission through the installed CLI host", () => {
    let nativeRuntimeRoot = "";
    beforeAll(async () => {
      const installedCliRoot = await realpath(
        path.join(consumerRoot, "node_modules/@habitat-ai/cli")
      );
      nativeRuntimeRoot = path.join(acceptanceRoot, "installed-native-runtime");
      await buildNativeRuntimeFixture({
        workspaceRoot,
        outputRoot: nativeRuntimeRoot,
        hostImport: "@habitat-ai/cli/host",
        dependencyPackageJson: path.join(installedCliRoot, "package.json"),
      });
    });
    for (const [index, scenario] of nativeRuntimeScenarios.entries()) {
      it.skipIf(process.platform === "win32" && "signal" in scenario)(
        `settles native scenario ${index}: ${scenario.name}`,
        async () => {
          await verifyNativeRuntimeScenario({
            builtRoot: nativeRuntimeRoot,
            dataRoot: path.join(acceptanceRoot, `installed-native-scenario-${index}`),
            scenario,
          });
        }
      );
    }
  });

  it("installs, executes, and initializes the public SDK and CLI boundary", async () => {
    const consumerBlueprintRoot = path.join(consumerRoot, ".habitat/blueprints");
    const consumerBlueprintInventory = [
      "grit-acceptance/blueprint.toml",
      "grit-acceptance/no-forbidden.md",
      "grit-pattern/require_grit_compatibility_inventory_acceptance/baseline.json",
      "grit-pattern/require_grit_compatibility_inventory_acceptance/pattern.md",
      "grit-pattern/require_grit_compatibility_inventory_acceptance/rule.json",
      "root-pattern-acceptance/blueprint.toml",
      "root-pattern-acceptance/no-forbidden.md",
    ];
    const installedCliRoot = path.join(consumerRoot, "node_modules/@habitat-ai/cli");
    const resolvedInstalledCliRoot = await realpath(installedCliRoot);
    const installedCliRequire = createRequire(path.join(resolvedInstalledCliRoot, "package.json"));
    const installedProductRoots = new Map<PublicProduct["name"], string>([
      ["@habitat-ai/cli", installedCliRoot],
      [
        "@habitat-ai/sdk",
        path.dirname(installedCliRequire.resolve("@habitat-ai/sdk/package.json")),
      ],
    ]);
    const node = await run("node", ["-p", "process.versions.node"], { cwd: consumerRoot });
    expect(node.exitCode, node.stderr).toBe(0);
    const nodeRange = "^26.15.1";
    expect(semver.satisfies(node.stdout.trim(), nodeRange), node.stdout).toBe(true);
    for (const product of products) {
      const packageRoot = installedProductRoots.get(product.name);
      if (packageRoot === undefined) throw new Error(`Missing installed root for ${product.name}.`);
      const stats = await lstat(packageRoot);
      expect(stats.isDirectory() || stats.isSymbolicLink()).toBe(true);
      const installedRoot = await realpath(packageRoot);
      const installedRelativePath = path.relative(
        path.join(consumerRoot, "node_modules"),
        installedRoot
      );
      expect(path.isAbsolute(installedRelativePath)).toBe(false);
      expect(installedRelativePath).not.toBe("..");
      expect(installedRelativePath.startsWith(`..${path.sep}`)).toBe(false);

      const manifestText = await readFile(path.join(packageRoot, "package.json"), "utf8");
      const packedManifest = JSON.parse(manifestText) as PackedProductManifest;
      expect(manifestText).not.toContain("workspace:");
      expect(packedManifest).toMatchObject({
        name: product.name,
        version: product.version,
        engines: { node: nodeRange },
      });
      assertPackedManifestExcludesVendors(packedManifest, product.name);
      expect(publicJavaScriptExportSpecifiers(packedManifest, product.name)).toEqual(
        PUBLIC_JAVASCRIPT_EXPORTS[product.name]
      );
    }

    expect((await readdir(path.join(consumerRoot, "node_modules/@habitat-ai"))).sort()).toEqual([
      "cli",
    ]);

    const cliManifest = JSON.parse(
      await readFile(path.join(installedCliRoot, "package.json"), "utf8")
    ) as { readonly dependencies?: Readonly<Record<string, string>> };
    const habitatDependencies = Object.keys(cliManifest.dependencies ?? {})
      .filter((name) => name.startsWith("@habitat-ai/"))
      .sort();
    expect(habitatDependencies).toEqual(["@habitat-ai/sdk"]);
    expect(cliManifest.dependencies?.["@habitat-ai/sdk"]).toBe(productVersion("@habitat-ai/sdk"));
    expect(cliManifest.dependencies?.semver).toBe("7.8.6");
    expect(installedCliRequire("semver/package.json")).toMatchObject({
      name: "semver",
      version: cliManifest.dependencies?.semver,
    });

    const installedSdkRoot = installedProductRoots.get("@habitat-ai/sdk");
    if (installedSdkRoot === undefined) throw new Error("Missing installed SDK root.");
    for (const [source, installed] of [
      ["docs/product/cli", path.join(installedCliRoot, "dist/guides")],
      ["docs/product/sdk", path.join(installedSdkRoot, "dist/guides")],
    ] as const) {
      const directory = path.join(workspaceRoot, source);
      const files = (await listFiles(directory)).filter((file) => file.endsWith(".md"));
      expect(await listFiles(installed), source).toEqual(files);
      for (const file of files) {
        expect(await readFile(path.join(installed, file)), file).toEqual(
          await readFile(path.join(directory, file))
        );
      }
    }
    const generatedServiceRoot = path.join(consumerRoot, "services/greeting");
    const generatedServiceRequire = createRequire(path.join(generatedServiceRoot, "package.json"));
    expect(
      await realpath(path.dirname(generatedServiceRequire.resolve("@habitat-ai/sdk/package.json")))
    ).toBe(await realpath(installedSdkRoot));
    const sdkManifest = JSON.parse(
      await readFile(path.join(installedSdkRoot, "package.json"), "utf8")
    ) as {
      readonly dependencies?: Readonly<Record<string, string>>;
      readonly exports?: Readonly<
        Record<
          string,
          | {
              readonly default?: string;
              readonly import?: string;
              readonly types?: string;
            }
          | string
        >
      >;
    };
    expect(sdkManifest.dependencies).toMatchObject({
      "@orpc/contract": "2.0.0-beta.54",
      "@orpc/effect": "2.0.0-beta.54",
      "@orpc/server": "2.0.0-beta.54",
      effect: "4.2.2",
      typebox: "1.4.9",
    });
    expect(Object.values(sdkManifest.dependencies ?? {})).not.toContain("2.0.0-beta.20");
    for (const concrete of [
      "@getgrit/cli",
      "@effect/platform-node",
      "@effect/platform-node-shared",
      "picomatch",
      "smol-toml",
    ])
      expect(sdkManifest.dependencies).not.toHaveProperty(concrete);
    expect(cliManifest.dependencies?.["@effect/platform-node"]).toBe("4.2.2");
    expect(
      Object.keys(sdkManifest.dependencies ?? {}).filter((name) => name.startsWith("@habitat-ai/"))
    ).toEqual([]);
    expect(sdkManifest.exports?.["./runtime/bootgraph"]).toBeUndefined();
    expect(() => generatedServiceRequire.resolve("@habitat-ai/sdk/runtime/bootgraph")).toThrow();
    expect(sdkManifest.exports?.["./runtime/providers"]).toEqual({
      types: "./dist/runtime/providers/index.d.ts",
      import: "./dist/runtime/providers/index.js",
      default: "./dist/runtime/providers/index.js",
    });
    expect(sdkManifest.exports?.["./runtime/providers/effect"]).toEqual({
      types: "./dist/runtime/providers/effect/index.d.ts",
      import: "./dist/runtime/providers/effect/index.js",
      default: "./dist/runtime/providers/effect/index.js",
    });
    const derivationExport = sdkManifest.exports?.["./runtime/derivation"];
    if (typeof derivationExport !== "object" || derivationExport.types === undefined) {
      throw new TypeError("Installed SDK derivation export must declare its type entrypoint.");
    }
    expect(
      inspectTypeScriptModuleExports(path.resolve(installedSdkRoot, derivationExport.types))
    ).toEqual({
      graphFields: [
        "app",
        "executionDescriptorRefs",
        "findings",
        "kind",
        "plugins",
        "profile",
        "resourceRequirements",
        "roleSurfaceIndex",
        "semanticDependencies",
        "serviceBindingPlans",
        "serviceDependencies",
        "serviceUses",
        "surfaceRuntimePlans",
        "topology",
        "webRouteModuleRefs",
        "workflowDispatcherDescriptors",
      ],
      resultFields: [
        "cliCommandSources",
        "executionDescriptorTable",
        "graph",
        "portableArtifact",
        "topology",
        "webRouteModuleTable",
      ],
      resultUniqueSymbolFields: 1,
      runtime: RUNTIME_DERIVATION_RUNTIME_EXPORTS,
      types: RUNTIME_DERIVATION_TYPE_EXPORTS,
    });

    const consumerManifest = JSON.parse(
      await readFile(path.join(consumerRoot, "package.json"), "utf8")
    ) as Readonly<
      Record<
        "dependencies" | "devDependencies" | "optionalDependencies" | "peerDependencies",
        Readonly<Record<string, string>> | undefined
      >
    >;
    const directHabitatDependencies = (
      ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"] as const
    ).flatMap((bucket) =>
      Object.entries(consumerManifest[bucket] ?? {})
        .filter(([name]) => name.startsWith("@habitat-ai/"))
        .map(([name, version]) => ({ bucket, name, version }))
    );
    expect(directHabitatDependencies).toEqual([
      { bucket: "devDependencies", name: "@habitat-ai/cli", version: CANDIDATE_VERSION },
    ]);
    const consumerRequire = createRequire(path.join(consumerRoot, "package.json"));
    for (const vendorPackage of ABSENT_VENDOR_PACKAGES) {
      expect(
        resolvePackageIfPresent(consumerRequire, vendorPackage),
        vendorPackage
      ).toBeUndefined();
    }
    await assertInstalledWebProjection(generatedServiceRoot);
    await assertInstalledRuntimeDerivation(generatedServiceRoot);
    await assertInstalledProjectionTypes(generatedServiceRoot);
    await assertInstalledProviderAuthoring(generatedServiceRoot);
    await assertInstalledRuntimeStart(generatedServiceRoot);

    const coldCliEntrypoint = path.join(consumerRoot, "cold-habitat-cli.mjs");
    await writeFile(
      coldCliEntrypoint,
      [
        'const command = await import("@habitat-ai/cli/command");',
        'const plugin = await import("@habitat-ai/cli/nx-plugin");',
        'await import("@habitat-ai/cli/package.json", { with: { type: "json" } });',
        "console.log(JSON.stringify({ command: Object.keys(command), plugin: Object.keys(plugin) }));",
      ].join("\n"),
      "utf8"
    );
    const coldCli = await run("bun", [coldCliEntrypoint], { cwd: consumerRoot });
    await rm(coldCliEntrypoint);
    expect(coldCli, coldCli.stderr || coldCli.stdout).toMatchObject({
      exitCode: 0,
      stderr: "",
    });
    expect(JSON.parse(coldCli.stdout)).toEqual({
      command: ["HabitatCommand"],
      plugin: ["createNodes", "preTasksExecution"],
    });

    const coldSdkEntrypoint = path.join(generatedServiceRoot, "cold-habitat-sdk.mjs");
    await writeFile(
      coldSdkEntrypoint,
      [
        'const serverPlugins = await import("@habitat-ai/sdk/plugins/server");',
        'const { os } = await import("@orpc/server");',
        "const serverEffectBefore = typeof os.effect;",
        'const serverEffect = await import("@habitat-ai/sdk/plugins/server/effect");',
        "const serverEffectAfter = typeof os.effect;",
        'const app = await import("@habitat-ai/sdk/app");',
        'const effect = await import("@habitat-ai/sdk/effect");',
        'const effectContext = await import("@habitat-ai/sdk/effect/context");',
        'const effectWrap = await import("@habitat-ai/sdk/effect/wrap");',
        'const execution = await import("@habitat-ai/sdk/execution");',
        'const service = await import("@habitat-ai/sdk/service");',
        'const schema = await import("@habitat-ai/sdk/service/schema");',
        'const sdk = await import("@habitat-ai/sdk");',
        'const asyncPlugins = await import("@habitat-ai/sdk/plugins/async");',
        'const asyncEffect = await import("@habitat-ai/sdk/plugins/async/effect");',
        'const agent = await import("@habitat-ai/sdk/plugins/agent");',
        'const agentEffect = await import("@habitat-ai/sdk/plugins/agent/effect");',
        'const agentSchema = await import("@habitat-ai/sdk/plugins/agent/schema");',
        'const cli = await import("@habitat-ai/sdk/plugins/cli");',
        'const cliEffect = await import("@habitat-ai/sdk/plugins/cli/effect");',
        'const cliSchema = await import("@habitat-ai/sdk/plugins/cli/schema");',
        'const cliNative = await import("@habitat-ai/sdk/plugins/cli/oclif");',
        'if (Object.keys(cli).sort().join(",") !== "defineCliTopicPlugin,useService" || Object.keys(cliEffect).join() !== "defineCommand" || Object.keys(cliSchema).join() !== "cliSchema" || Object.keys(cliNative).sort().join(",") !== "createOclifCommand,readOclifCommandSource") throw new Error("CLI authoring export drift");',
        'const command = cliNative.createOclifCommand({ id: "cold", args: {}, flags: {}, effect: () => { throw new Error("Cold native command executed"); } });',
        'const topic = cli.defineCliTopicPlugin({ capability: "installed-cli", services: {}, commands: [command] });',
        'if (topic.commands[0] !== command || cliNative.readOclifCommandSource(command.source) !== command.source) throw new Error("Cold native CLI lost identity");',
        'const desktop = await import("@habitat-ai/sdk/plugins/desktop");',
        'const installedMenu = await import("@habitat-ai/sdk/runtime/harnesses/desktop");',
        'if (desktop.desktopMenubar.surface !== "desktop/menubar" || Object.keys(installedMenu).sort().join() !== "macMenuResources,packageMacMenu,runMacMenu") throw new Error("Mac menu export drift");',
        'const desktopEffect = await import("@habitat-ai/sdk/plugins/desktop/effect");',
        'const { Type } = await import("typebox");',
        'if (agentSchema.toolSchema.object !== Type.Object) throw new Error("Tool schema lost native identity");',
        'const tool = agentEffect.defineTool({ id: "cold", description: "cold installed tool", input: agentSchema.toolSchema.object({ id: agentSchema.toolSchema.string() }), effect: () => { throw new Error("Cold tool executed"); } });',
        'const background = desktopEffect.defineDesktopBackground({ id: "cold", cadence: "60 seconds", effect: () => { throw new Error("Cold background executed"); } });',
        'const toolPlugin = agent.defineAgentToolPlugin.factory()({ capability: "installed-tools", services: {}, tools: [tool] })();',
        'const backgroundPlugin = desktop.defineDesktopBackgroundPlugin.factory()({ capability: "installed-background", services: {}, backgrounds: [background] })();',
        'if (toolPlugin.tools[0] !== tool || backgroundPlugin.backgrounds[0] !== background) throw new Error("Cold membership lost identity");',
        'if (!tool.inputSchema.decode({ id: "ok" }).success || tool.inputSchema.decode({ id: 1 }).success) throw new Error("Installed tool schema failed");',
        'const derivation = await import("@habitat-ai/sdk/runtime/derivation");',
        'const resources = await import("@habitat-ai/sdk/runtime/resources");',
        'const providers = await import("@habitat-ai/sdk/runtime/providers");',
        'const providerEffect = await import("@habitat-ai/sdk/runtime/providers/effect");',
        'const profiles = await import("@habitat-ai/sdk/runtime/profiles");',
        'if (Object.keys(await import("@habitat-ai/sdk/runtime/harnesses")).length !== 0) throw new Error("Harness contract exported live values");',
        'const elysia = await import("@habitat-ai/sdk/runtime/harnesses/elysia");',
        'if (Object.keys(elysia).sort().join() !== "createElysiaHarness,createWebRpcHarness") throw new Error("Native companion export drift");',
        'const inngest = await import("@habitat-ai/sdk/runtime/harnesses/inngest");',
        'if (Object.keys(inngest).join() !== "createInngestHarness") throw new Error("Async companion export drift");',
        'const localPlugins = await import("@habitat-ai/sdk/plugins/server/local");',
        'if (Object.keys(localPlugins).sort().join() !== "defineServerLocalPlugin,useService") throw new Error("Local declaration export drift");',
        'const local = await import("@habitat-ai/sdk/runtime/harnesses/local");',
        'if (Object.keys(local).join() !== "createLocalHarness") throw new Error("Local companion export drift");',
        'const localDescriptor = local.createLocalHarness({ id: "cold-local" });',
        'if (localDescriptor.id !== "cold-local" || localDescriptor.roles.join() !== "server" || localDescriptor.surfaces.join() !== "server/local") throw new Error("Cold local descriptor failed");',
        'const mcpPlugins = await import("@habitat-ai/sdk/plugins/server/mcp");',
        'if (Object.keys(mcpPlugins).sort().join() !== "defineServerMcpPlugin,mcpHttpCaller,useService") throw new Error("MCP declaration export drift");',
        'const proxy = await import("@habitat-ai/sdk/testing/mcp");',
        'if (Object.keys(proxy).join() !== "withOpenAiMcpProxy") throw new Error("MCP test export drift");',
        'const mcp = await import("@habitat-ai/sdk/runtime/harnesses/mcp");',
        'if (Object.keys(mcp).join() !== "createMcpHarness") throw new Error("MCP companion export drift");',
        'const asyncClient = resources.defineRuntimeResource({ id: "cold.client", title: "Client", purpose: "Cold native client" });',
        'const asyncDescriptor = inngest.createInngestHarness({ id: "cold-async", client: asyncClient, mode: "connect" });',
        'if (asyncDescriptor.id !== "cold-async" || asyncDescriptor.surfaces.join() !== "async/workflow,async/schedule,async/consumer") throw new Error("Cold async descriptor failed");',
        'const nativeDescriptor = elysia.createElysiaHarness({ id: "cold", hostname: "127.0.0.1", port: 0, publicDocument: { path: "/openapi.json", info: { title: "Cold", version: "1" } } });',
        'if (nativeDescriptor.id !== "cold" || nativeDescriptor.surfaces.join() !== "server/api,server/internal") throw new Error("Cold native descriptor failed");',
        'if (Object.keys(await import("@habitat-ai/sdk/runtime/observation")).length !== 0) throw new Error("Observation contract exported live values");',
        'const runtimeSchema = await import("@habitat-ai/sdk/runtime/schema");',
        'const telemetry = await import("@habitat-ai/sdk/telemetry");',
        'const telemetryProvider = telemetry.defineOpenTelemetryNodeRuntimeProvider({ releaseDeadline: () => { throw new Error("Cold telemetry sampled its release deadline"); } });',
        'if (telemetryProvider.provides !== telemetry.TelemetryRuntimeResource || telemetryProvider.provides.id !== "telemetry") throw new Error("Cold telemetry resource identity drift");',
        'await import("@habitat-ai/sdk/package.json", { with: { type: "json" } });',
        'await import("@habitat-ai/sdk/habitat-pack.json", { with: { type: "json" } });',
        "console.log(JSON.stringify({ app: Object.keys(app).sort(), asyncEffect: Object.keys(asyncEffect).sort(), asyncPlugins: Object.keys(asyncPlugins).sort(), derivation: Object.keys(derivation).sort(), effect: Object.keys(effect).sort(), effectContext: Object.keys(effectContext), effectWrap: Object.keys(effectWrap), execution: Object.keys(execution).sort(), profiles: Object.keys(profiles).sort(), providerEffect: Object.keys(providerEffect).sort(), providers: Object.keys(providers).sort(), resources: Object.keys(resources).sort(), runtimeSchema: Object.keys(runtimeSchema).sort(), sdk: Object.keys(sdk), schema: Object.keys(schema), serverEffect: Object.keys(serverEffect).sort(), serverEffectAfter, serverEffectBefore, serverPlugins: Object.keys(serverPlugins).sort(), service: Object.keys(service).sort(), telemetry: Object.keys(telemetry).sort() }));",
      ].join("\n"),
      "utf8"
    );
    const coldSdk = await run("bun", [coldSdkEntrypoint], { cwd: generatedServiceRoot });
    await rm(coldSdkEntrypoint);
    expect(coldSdk, coldSdk.stderr || coldSdk.stdout).toMatchObject({
      exitCode: 0,
      stderr: "",
    });
    expect(JSON.parse(coldSdk.stdout)).toMatchObject({
      app: [
        "defineApp",
        "defineEntrypoint",
        "defineProcessCatalog",
        "isStartAppAbort",
        "runtimeLaunchIdentity",
        "startApp",
      ],
      asyncEffect: ["defineAsyncStepEffect", "stepEffect"],
      asyncPlugins: [
        "defineAsyncConsumerPlugin",
        "defineAsyncSchedulePlugin",
        "defineAsyncWorkflowPlugin",
        "defineConsumer",
        "defineSchedule",
        "defineWorkflow",
        "useService",
      ],
      derivation: [
        "PortableRuntimePlanArtifactSchema",
        "decodePortableRuntimePlanArtifact",
        "deriveRuntimeArtifacts",
      ],
      effect: ["Effect", "TaggedError"],
      effectContext: [],
      effectWrap: [],
      execution: [],
      profiles: ["defineRuntimeProfile", "providerSelection"],
      providerEffect: ["providerFx"],
      providers: ["defineRuntimeProvider"],
      resources: ["defineRuntimeResource", "requireResource"],
      runtimeSchema: [
        "RuntimeLifecyclePhaseSchema",
        "RuntimeObservationRecordSchema",
        "RuntimeSchema",
      ],
      sdk: [],
      schema: ["standard"],
      serverEffect: [],
      serverEffectAfter: "function",
      serverEffectBefore: "undefined",
      serverPlugins: [
        "defineServerApiPlugin",
        "defineServerInternalPlugin",
        "implementServerApiPlugin",
        "implementServerInternalPlugin",
        "useService",
        "useWorkflowDispatcher",
      ],
      service: [
        "createAnalyticsMiddlewareCallback",
        "createObservabilityMiddlewareCallback",
        "defineService",
        "getProcedureMetadata",
        "procedureMetadata",
        "resourceDep",
        "sealService",
        "semanticDep",
        "serviceDep",
        "useService",
      ],
      telemetry: [
        "DisabledOpenTelemetryNodeConfigSchema",
        "EmitTechnicalLogInputSchema",
        "EnabledOpenTelemetryNodeConfigSchema",
        "FlushTelemetryInputSchema",
        "FlushTelemetryResultSchema",
        "OpenTelemetryNodeConfigSchema",
        "TelemetryAttributeKeySchema",
        "TelemetryAttributesSchema",
        "TelemetryAvailabilitySchema",
        "TelemetryDiagnosticSchema",
        "TelemetryDiagnosticStageSchema",
        "TelemetryDiagnosticsSchema",
        "TelemetryExportCallbackAccountingSchema",
        "TelemetryIdentityTextSchema",
        "TelemetryLogSeveritySchema",
        "TelemetryProcessIdentitySchema",
        "TelemetryRuntimeResource",
        "createRpcFetch",
        "defineOpenTelemetryNodeRuntimeProvider",
      ],
    });

    for (const product of products) {
      const callerRoot = product.name === "@habitat-ai/cli" ? consumerRoot : generatedServiceRoot;
      for (const specifier of PUBLIC_JAVASCRIPT_EXPORTS[product.name]) {
        await assertColdPublicJavaScriptExport(callerRoot, specifier);
      }
    }

    expect(await readFile(path.join(installedCliRoot, "dist/command.js"))).toEqual(
      await readFile(path.join(workspaceRoot, "apps/habitat/dist/command.js"))
    );

    const installedPackPath = generatedServiceRequire.resolve("@habitat-ai/sdk/habitat-pack.json");
    const installedBlueprintPath = generatedServiceRequire.resolve(
      "@habitat-ai/sdk/blueprints/package/blueprint.toml"
    );
    const installedPack = JSON.parse(await readFile(installedPackPath, "utf8")) as {
      readonly blueprints?: unknown;
      readonly protocolVersion?: unknown;
    };
    expect(installedPack).toEqual(
      JSON.parse(
        await readFile(path.join(workspaceRoot, "packages/core/sdk/habitat-pack.json"), "utf8")
      )
    );
    expect(installedPack.protocolVersion).toBe(2);
    expect(installedPack.blueprints).toEqual(EXPECTED_PACK_GROUPS);
    const sdkProject = JSON.parse(
      await readFile(path.join(workspaceRoot, "packages/core/sdk/project.json"), "utf8")
    );
    const blueprintInputs = sdkProject.targets.build.inputs.filter(
      (input: unknown) => typeof input === "string" && input.includes(".habitat/blueprints")
    );
    expect(blueprintInputs.sort()).toEqual(
      PACKED_BLUEPRINT_DIRECTORIES.map(
        (id) => `{workspaceRoot}/.habitat/blueprints/${id}/**/*`
      ).sort()
    );

    const canonicalBlueprintRoot = path.join(workspaceRoot, ".habitat/blueprints");
    const installedBlueprintRoot = path.resolve(path.dirname(installedBlueprintPath), "..");
    const installedBlueprintEntries = await readdir(installedBlueprintRoot, {
      withFileTypes: true,
    });
    expect(installedBlueprintEntries.every((entry) => entry.isDirectory())).toBe(true);
    expect(installedBlueprintEntries.map(({ name }) => name).sort()).toEqual(
      PACKED_BLUEPRINT_DIRECTORIES
    );
    const blueprintInventory = (
      await Promise.all(
        PACKED_BLUEPRINT_DIRECTORIES.map(async (directory) => {
          const directoryInventory = await listFiles(path.join(canonicalBlueprintRoot, directory));
          return directoryInventory.map((relativePath) => path.posix.join(directory, relativePath));
        })
      )
    )
      .flat()
      .sort();
    const nestedStructureFiles = blueprintInventory.filter((relativePath) => {
      const segments = relativePath.split("/");
      const filename = segments.at(-1);
      return segments.length > 2 && filename === "structure.toml";
    });
    expect(nestedStructureFiles).toEqual([
      "app/versions/2/structure.toml",
      "app/versions/3/structure.toml",
      "package/versions/2/structure.toml",
      "package/versions/3/structure.toml",
      "package/versions/4/structure.toml",
      "plugin-cli-topic/versions/2/structure.toml",
      "plugin-cli-topic/versions/3/structure.toml",
      "plugin/versions/2/structure.toml",
      "resource/versions/2/structure.toml",
      "resource/versions/3/structure.toml",
      "runtime-bootgraph/versions/2/structure.toml",
      "runtime-compiler/versions/2/structure.toml",
      "runtime-definition/versions/2/structure.toml",
      "runtime-definition/versions/3/structure.toml",
      "runtime-derivation/versions/2/structure.toml",
      "runtime-derivation/versions/3/structure.toml",
      "runtime-harnesses/versions/2/structure.toml",
      "runtime-harnesses/versions/3/structure.toml",
      "runtime-harnesses/versions/4/structure.toml",
      "runtime-harnesses/versions/5/structure.toml",
      "runtime-harnesses/versions/6/structure.toml",
      "runtime-harnesses/versions/7/structure.toml",
      "runtime-mounting/versions/2/structure.toml",
      "runtime-process-runtime/versions/2/structure.toml",
      "service/versions/10/structure.toml",
      "service/versions/11/structure.toml",
      "service/versions/12/structure.toml",
      "service/versions/2/structure.toml",
      "service/versions/3/structure.toml",
      "service/versions/4/structure.toml",
      "service/versions/5/structure.toml",
      "service/versions/6/structure.toml",
      "service/versions/7/structure.toml",
      "service/versions/8/structure.toml",
      "service/versions/9/structure.toml",
    ]);
    const nestedBlueprintResidue = blueprintInventory.filter((relativePath) => {
      const filename = relativePath.split("/").at(-1);
      return (
        filename === "baseline.json" || filename === "rule.json" || filename === "staged-rule.json"
      );
    });
    expect(nestedBlueprintResidue).toEqual([]);
    expect(await listFiles(installedBlueprintRoot)).toEqual(blueprintInventory);
    for (const relativePath of blueprintInventory) {
      expect(await readFile(path.join(installedBlueprintRoot, relativePath)), relativePath).toEqual(
        await readFile(path.join(canonicalBlueprintRoot, relativePath))
      );
    }
    expect(await listFiles(path.join(installedBlueprintRoot, "plugin/versions/2"))).toEqual([
      "blueprint.toml",
      "skill.md",
      "structure.toml",
    ]);
    for (const [relativePath, expectedSha256] of Object.entries(
      IMMUTABLE_PROJECT_BLUEPRINT_V1_SHA256
    )) {
      expect(await sha256File(path.join(canonicalBlueprintRoot, relativePath)), relativePath).toBe(
        expectedSha256
      );
      expect(await sha256File(path.join(installedBlueprintRoot, relativePath)), relativePath).toBe(
        expectedSha256
      );
    }
    for (const blueprintRoot of [canonicalBlueprintRoot, installedBlueprintRoot]) {
      const bootgraphClosure = (await listFiles(path.join(blueprintRoot, "runtime-bootgraph")))
        .filter((relativePath) => !relativePath.startsWith("versions/"))
        .map((relativePath) => path.posix.join("runtime-bootgraph", relativePath))
        .sort();
      expect(bootgraphClosure, blueprintRoot).toEqual([...RUNTIME_BOOTGRAPH_V1_CLOSURE]);
    }
    for (const relativePath of RUNTIME_BOOTGRAPH_V1_CLOSURE) {
      expect(await readFile(path.join(installedBlueprintRoot, relativePath)), relativePath).toEqual(
        await readFile(path.join(canonicalBlueprintRoot, relativePath))
      );
    }
    for (const blueprintRoot of [canonicalBlueprintRoot, installedBlueprintRoot]) {
      const compilerClosure = (await listFiles(path.join(blueprintRoot, "runtime-compiler")))
        .filter((relativePath) => !relativePath.startsWith("versions/"))
        .map((relativePath) => path.posix.join("runtime-compiler", relativePath))
        .sort();
      expect(compilerClosure, blueprintRoot).toEqual([...RUNTIME_COMPILER_V1_CLOSURE]);
    }
    for (const relativePath of RUNTIME_COMPILER_V1_CLOSURE) {
      expect(await readFile(path.join(installedBlueprintRoot, relativePath)), relativePath).toEqual(
        await readFile(path.join(canonicalBlueprintRoot, relativePath))
      );
    }
    for (const blueprintRoot of [canonicalBlueprintRoot, installedBlueprintRoot]) {
      for (const [relativePath, expectedSha256] of Object.entries(
        IMMUTABLE_RUNTIME_PREDECESSOR_SHA256
      )) {
        expect(await sha256File(path.join(blueprintRoot, relativePath)), relativePath).toBe(
          expectedSha256
        );
      }
      for (const { id, version } of RUNTIME_POLICY_SUCCESSORS) {
        const successorRoot = path.join(blueprintRoot, id, "versions", String(version));
        expect(await listFiles(successorRoot), successorRoot).toEqual([
          "blueprint.toml",
          "skill.md",
          "structure.toml",
        ]);
      }
    }
    for (const closure of Object.values(RUNTIME_DEFINITION_CLOSURES)) {
      for (const blueprintRoot of [canonicalBlueprintRoot, installedBlueprintRoot]) {
        const closureInventory = (await listFiles(path.join(blueprintRoot, closure.inventoryRoot)))
          .filter(
            (relativePath) =>
              !closure.excludedInventoryPrefixes.some((prefix) => relativePath.startsWith(prefix))
          )
          .map((relativePath) => path.posix.join(closure.inventoryRoot, relativePath))
          .sort();
        expect(closureInventory, closure.inventoryRoot).toEqual([...closure.files].sort());
      }
      for (const relativePath of closure.files) {
        expect(
          await readFile(path.join(installedBlueprintRoot, relativePath)),
          relativePath
        ).toEqual(await readFile(path.join(canonicalBlueprintRoot, relativePath)));
      }
      if ("sha256" in closure) {
        for (const [relativePath, expectedSha256] of Object.entries(closure.sha256)) {
          expect(
            await sha256File(path.join(canonicalBlueprintRoot, relativePath)),
            relativePath
          ).toBe(expectedSha256);
          expect(
            await sha256File(path.join(installedBlueprintRoot, relativePath)),
            relativePath
          ).toBe(expectedSha256);
        }
      }
    }
    for (const closure of Object.values(RUNTIME_DERIVATION_CLOSURES)) {
      for (const blueprintRoot of [canonicalBlueprintRoot, installedBlueprintRoot]) {
        const closureInventory = (await listFiles(path.join(blueprintRoot, closure.inventoryRoot)))
          .filter(
            (relativePath) =>
              !closure.excludedInventoryPrefixes.some((prefix) => relativePath.startsWith(prefix))
          )
          .map((relativePath) => path.posix.join(closure.inventoryRoot, relativePath))
          .sort();
        expect(closureInventory, closure.inventoryRoot).toEqual([...closure.files].sort());
      }
      if ("sha256" in closure) {
        for (const [relativePath, expectedSha256] of Object.entries(closure.sha256)) {
          expect(
            await sha256File(path.join(canonicalBlueprintRoot, relativePath)),
            relativePath
          ).toBe(expectedSha256);
          expect(
            await sha256File(path.join(installedBlueprintRoot, relativePath)),
            relativePath
          ).toBe(expectedSha256);
        }
      }
    }
    for (const { excludedInventoryPrefixes, files, inventoryRoot, sha256 } of Object.values({
      ...IMMUTABLE_SERVICE_CLOSURES,
      ...IMMUTABLE_RUNTIME_HARNESS_CLOSURES,
    })) {
      for (const blueprintRoot of [canonicalBlueprintRoot, installedBlueprintRoot]) {
        const closureInventory = (await listFiles(path.join(blueprintRoot, inventoryRoot)))
          .filter(
            (relativePath) =>
              !excludedInventoryPrefixes.some((prefix) => relativePath.startsWith(prefix))
          )
          .map((relativePath) => path.posix.join(inventoryRoot, relativePath))
          .sort();
        expect(closureInventory, inventoryRoot).toEqual([...files].sort());
      }
      expect(await sha256FileSet(canonicalBlueprintRoot, files), files.join(", ")).toBe(sha256);
      expect(await sha256FileSet(installedBlueprintRoot, files), files.join(", ")).toBe(sha256);
    }

    const installedCliPackage = JSON.parse(
      await readFile(path.join(installedCliRoot, "package.json"), "utf8")
    ) as {
      readonly dependencies?: Readonly<Record<string, string>>;
      readonly oclif?: {
        readonly hooks?: Readonly<Record<string, unknown>>;
        readonly plugins?: readonly string[];
      };
    };
    const historicalVendorExternalPlugins =
      publishedRegistryVersion !== undefined &&
      installedCliPackage.dependencies?.["@oclif/plugin-plugins"] !== undefined;
    if (!historicalVendorExternalPlugins) {
      expect(installedCliPackage.dependencies?.["@oclif/plugin-plugins"]).toBeUndefined();
      expect(installedCliPackage.oclif?.plugins).toEqual(["@oclif/plugin-help"]);
      expect(installedCliPackage.oclif?.hooks?.update).toEqual({
        target: "./dist/oclif.js",
        identifier: "UPDATE_HOOK",
      });
      const consumerBins = await readdir(path.join(consumerRoot, "node_modules/.bin"));
      expect(consumerBins).not.toContain("npm");
      expect(consumerBins).not.toContain("npx");
    } else {
      expect(installedCliPackage.oclif?.plugins).toContain("@oclif/plugin-plugins");
    }

    const oclifManifest = JSON.parse(
      await readFile(
        path.join(consumerRoot, "node_modules/@habitat-ai/cli/oclif.manifest.json"),
        "utf8"
      )
    ) as {
      readonly commands?: Readonly<Record<string, { readonly relativePath?: readonly string[] }>>;
      readonly version?: unknown;
    };
    expect(oclifManifest.version).toBe(productVersion("@habitat-ai/cli"));
    expect(oclifManifest.commands).toEqual({
      "agent:plugins:check": expect.objectContaining({
        id: "agent:plugins:check",
        pluginName: "@habitat-ai/cli",
      }),
      "agent:plugins:list": expect.objectContaining({
        id: "agent:plugins:list",
        pluginName: "@habitat-ai/cli",
      }),
      "agent:plugins:package": expect.objectContaining({
        id: "agent:plugins:package",
        pluginName: "@habitat-ai/cli",
      }),
      "agent:plugins:status": expect.objectContaining({
        id: "agent:plugins:status",
        pluginName: "@habitat-ai/cli",
      }),
      "agent:plugins:sync": expect.objectContaining({
        id: "agent:plugins:sync",
        pluginName: "@habitat-ai/cli",
      }),
      "agent:plugins:test": expect.objectContaining({
        id: "agent:plugins:test",
        pluginName: "@habitat-ai/cli",
      }),
      "agent:plugins:vendors:update": expect.objectContaining({
        id: "agent:plugins:vendors:update",
        pluginName: "@habitat-ai/cli",
      }),
      "dev:repo:sync-upstream": expect.objectContaining({
        id: "dev:repo:sync-upstream",
        pluginName: "@habitat-ai/cli",
      }),
      "dev:stack:doctor": expect.objectContaining({
        id: "dev:stack:doctor",
        pluginName: "@habitat-ai/cli",
      }),
      "dev:stack:drain": expect.objectContaining({
        id: "dev:stack:drain",
        pluginName: "@habitat-ai/cli",
      }),
      "dev:worktree:cleanup": expect.objectContaining({
        id: "dev:worktree:cleanup",
        pluginName: "@habitat-ai/cli",
      }),
      check: expect.objectContaining({ id: "check", pluginName: "@habitat-ai/cli" }),
      "cli:command:create": expect.objectContaining({
        id: "cli:command:create",
        pluginName: "@habitat-ai/cli",
      }),
      "cli:extension:create": expect.objectContaining({
        id: "cli:extension:create",
        pluginName: "@habitat-ai/cli",
      }),
      hook: expect.objectContaining({ id: "hook", pluginName: "@habitat-ai/cli" }),
      ...(historicalVendorExternalPlugins
        ? {}
        : {
            plugins: expect.objectContaining({ id: "plugins", pluginName: "@habitat-ai/cli" }),
            "plugins:inspect": expect.objectContaining({
              id: "plugins:inspect",
              pluginName: "@habitat-ai/cli",
            }),
            "plugins:install": expect.objectContaining({
              id: "plugins:install",
              aliases: ["plugins:add"],
              pluginName: "@habitat-ai/cli",
            }),
            "plugins:link": expect.objectContaining({
              id: "plugins:link",
              pluginName: "@habitat-ai/cli",
            }),
            "plugins:reset": expect.objectContaining({
              id: "plugins:reset",
              pluginName: "@habitat-ai/cli",
            }),
            "plugins:uninstall": expect.objectContaining({
              id: "plugins:uninstall",
              aliases: ["plugins:unlink", "plugins:remove"],
              pluginName: "@habitat-ai/cli",
            }),
            "plugins:update": expect.objectContaining({
              id: "plugins:update",
              pluginName: "@habitat-ai/cli",
            }),
          }),
      resolve: expect.objectContaining({ id: "resolve", pluginName: "@habitat-ai/cli" }),
      "version:check": expect.objectContaining({
        id: "version:check",
        pluginName: "@habitat-ai/cli",
      }),
    });
    for (const command of Object.values(oclifManifest.commands ?? {})) {
      expect(command).not.toHaveProperty("relativePath");
    }

    const habitat = path.join(consumerRoot, "node_modules/.bin/habitat");
    const help = await run(habitat, ["--help"], { cwd: consumerRoot });
    expect(help, help.stderr || help.stdout).toMatchObject({ exitCode: 0, stderr: "" });
    expect(help.stdout).toContain("check");
    expect(help.stdout).toContain("hook");
    expect(help.stdout).toContain("resolve");
    expect(help.stdout).toContain("@habitat-ai/cli/README.md");
    expect(help.stdout).toContain(
      `https://www.npmjs.com/package/@habitat-ai/cli/v/${installVersion}`
    );
    const inspectArgs = ["plugins", "inspect", "@habitat-ai/cli"];
    expect(help.stdout.split("\n").map((line) => line.trim())).toContain(
      `habitat ${inspectArgs.join(" ")}`
    );
    const inspected = await run(habitat, inspectArgs, { cwd: consumerRoot });
    expect(inspected, inspected.stderr || inspected.stdout).toMatchObject({
      exitCode: 0,
      stderr: "",
    });
    const location = inspected.stdout.match(/^[ \t]*location (.+)$/mu)?.[1];
    if (!location) throw new Error(`Expected an installed location in ${inspected.stdout}`);
    expect(await realpath(location)).toBe(resolvedInstalledCliRoot);
    const guide = await readFile(path.join(location, "README.md"), "utf8");
    expect(guide).toMatch(/^## Build your first command$/mu);

    expect(await listFiles(consumerBlueprintRoot)).toEqual(consumerBlueprintInventory);
    const gritSubjectCount = process.platform === "win32" ? 64 : 1_815;
    const gritSubjectIds = Array.from({ length: gritSubjectCount }, (_, index) =>
      gritAcceptanceSubjectId(index)
    );
    const gritRelativePaths = gritSubjectIds.map(
      (subjectId) => `tools/grit-acceptance/src/${subjectId}.ts`
    );
    const gritSubjectPaths = gritRelativePaths.map((relativePath) =>
      path.join(consumerRoot, relativePath)
    );
    // The first two subjects exist from consumer setup. Create the rest before selecting them.
    for (let index = 2; index < gritSubjectPaths.length; index += 128) {
      await Promise.all(
        gritSubjectPaths.slice(index, index + 128).map((file) => writeFile(file, "allowed();\n"))
      );
    }
    const gritInstancePath = path.join(consumerRoot, "tools/grit-acceptance/habitat.toml");
    const ordinaryGritInstance = await readFile(gritInstancePath, "utf8");
    const largeGritInstance = gritAcceptanceInstanceToml(gritSubjectIds);
    await writeFile(gritInstancePath, largeGritInstance);
    await declareFixtureSources(
      consumerRoot,
      "tools/grit-acceptance/src",
      gritSubjectIds.map((id) => `${id}.ts`)
    );
    const resolved = await run(habitat, ["resolve"], { cwd: consumerRoot });
    expect(resolved, resolved.stderr || resolved.stdout).toMatchObject({
      exitCode: 0,
      stderr: "",
    });

    const resolvedCatalog = JSON.parse(resolved.stdout);
    expect(resolvedCatalog).toMatchObject({
      _tag: "Resolved",
      catalog: {
        policyPack: {
          name: "@habitat-ai/sdk",
          protocolVersion: 2,
          version: productVersion("@habitat-ai/sdk"),
        },
        instances: expect.arrayContaining([
          expect.objectContaining({
            id: "grit-acceptance",
            ownerProject: "@fixture/grit-acceptance",
            roots: expect.arrayContaining([
              expect.objectContaining({ id: "project", path: "tools/grit-acceptance" }),
            ]),
          }),
          expect.objectContaining({
            id: "installed-package",
            ownerProject: "@fixture/package",
            roots: expect.arrayContaining([
              expect.objectContaining({ id: "project", path: "packages/example" }),
            ]),
          }),
          expect.objectContaining({
            blueprint: "resource",
            blueprintVersion: 2,
            id: "resource-v2-acceptance",
            ownerProject: "@fixture/resource-v2-acceptance",
          }),
          expect.objectContaining({
            blueprint: "runtime-bootgraph",
            blueprintVersion: 1,
            id: "runtime-bootgraph-acceptance",
            ownerProject: "@fixture/runtime-bootgraph-acceptance",
          }),
          expect.objectContaining({
            blueprint: "runtime-compiler",
            blueprintVersion: 1,
            id: "runtime-compiler-acceptance",
            ownerProject: "@fixture/runtime-compiler-acceptance",
          }),
          expect.objectContaining({
            blueprint: "runtime-definition",
            blueprintVersion: 2,
            id: "runtime-definition-acceptance",
            ownerProject: "@fixture/runtime-definition-acceptance",
          }),
          expect.objectContaining({
            blueprint: "runtime-derivation",
            blueprintVersion: 2,
            id: "runtime-derivation-acceptance",
            ownerProject: "@fixture/runtime-derivation-acceptance",
          }),
          expect.objectContaining({
            blueprint: "runtime-harnesses",
            blueprintVersion: 4,
            id: "runtime-harnesses-v4-acceptance",
            ownerProject: "@fixture/runtime-harnesses-v4-acceptance",
          }),
          expect.objectContaining({
            blueprint: "service",
            blueprintVersion: 12,
            id: "@fixture/greeting-service",
            ownerProject: "@fixture/greeting-service",
          }),
        ]),
        applications: expect.arrayContaining([
          expect.objectContaining({
            instanceId: "grit-acceptance",
            ruleId: "grit_acceptance_no_forbidden",
            runner: expect.objectContaining({
              name: "grit",
              acquisition: {
                kind: "check",
                entries: gritSubjectIds.map((member, index) => ({
                  kind: "file",
                  path: gritRelativePaths[index],
                  source: { kind: "selection", id: "subjects", member },
                })),
              },
            }),
          }),
          expect.objectContaining({
            instanceId: "installed-package",
            ruleId: "package_v1_structure",
            provenance: expect.objectContaining({ kind: "policy-pack" }),
            runner: expect.objectContaining({
              structure: expect.objectContaining({
                provenance: expect.objectContaining({ kind: "policy-pack" }),
              }),
            }),
          }),
          expect.objectContaining({
            blueprintVersion: 2,
            instanceId: "resource-v2-acceptance",
            ruleId: "resource_v2_effect_error_authority",
            runner: expect.objectContaining({
              acquisition: {
                entries: [
                  {
                    kind: "file",
                    path: "packages/resource-v2-acceptance/contract.ts",
                    source: {
                      id: "project",
                      kind: "root-pattern",
                      pattern: "contract.ts",
                    },
                  },
                  {
                    kind: "file",
                    path: "packages/resource-v2-acceptance/providers/**/*.ts",
                    source: {
                      id: "project",
                      kind: "root-pattern",
                      pattern: "providers/**/*.ts",
                    },
                  },
                ],
                kind: "check",
              },
              name: "grit",
            }),
          }),
          expect.objectContaining({
            blueprintVersion: 3,
            instanceId: "root-pattern-acceptance",
            ruleId: "root_pattern_acceptance_no_forbidden",
            runner: expect.objectContaining({
              acquisition: {
                entries: [
                  {
                    kind: "file",
                    path: "tools/root-pattern-acceptance/src/**/*.ts",
                    source: {
                      id: "project",
                      kind: "root-pattern",
                      pattern: "src/**/*.ts",
                    },
                  },
                ],
                kind: "check",
              },
              name: "grit",
            }),
          }),
          expect.objectContaining({
            blueprintVersion: 1,
            instanceId: "runtime-bootgraph-acceptance",
            ruleId: "runtime_bootgraph_v1_structure",
            provenance: expect.objectContaining({ kind: "policy-pack" }),
            runner: expect.objectContaining({
              name: "habitat",
              structure: expect.objectContaining({
                provenance: expect.objectContaining({ kind: "policy-pack" }),
              }),
            }),
          }),
          expect.objectContaining({
            blueprintVersion: 1,
            instanceId: "runtime-compiler-acceptance",
            ruleId: "runtime_compiler_v1_structure",
            provenance: expect.objectContaining({ kind: "policy-pack" }),
            runner: expect.objectContaining({
              name: "habitat",
              structure: expect.objectContaining({
                provenance: expect.objectContaining({ kind: "policy-pack" }),
              }),
            }),
          }),
          expect.objectContaining({
            blueprintVersion: 2,
            instanceId: "runtime-definition-acceptance",
            ruleId: "runtime_definition_v2_structure",
            provenance: expect.objectContaining({ kind: "policy-pack" }),
            runner: expect.objectContaining({
              name: "habitat",
              structure: expect.objectContaining({
                provenance: expect.objectContaining({ kind: "policy-pack" }),
              }),
            }),
          }),
          expect.objectContaining({
            blueprintVersion: 2,
            instanceId: "runtime-derivation-acceptance",
            ruleId: "runtime_derivation_v2_structure",
            provenance: expect.objectContaining({ kind: "policy-pack" }),
            runner: expect.objectContaining({ name: "habitat" }),
          }),
          expect.objectContaining({
            blueprintVersion: 4,
            instanceId: "runtime-harnesses-v4-acceptance",
            ruleId: "runtime_harnesses_v4_imports",
            provenance: expect.objectContaining({ kind: "policy-pack" }),
            runner: expect.objectContaining({
              name: "grit",
              acquisition: {
                kind: "check",
                entries: ["elysia/**/*.ts", "inngest/**/*.ts", "src/**/*.ts", "web/**/*.ts"].map(
                  (pattern) => ({
                    kind: "file",
                    path: `packages/runtime-harnesses-v4-acceptance/${pattern}`,
                    source: { id: "project", kind: "root-pattern", pattern },
                  })
                ),
              },
            }),
          }),
          expect.objectContaining({
            blueprintVersion: 4,
            instanceId: "runtime-harnesses-v4-acceptance",
            ruleId: "runtime_harnesses_v4_structure",
            provenance: expect.objectContaining({ kind: "policy-pack" }),
            runner: expect.objectContaining({
              name: "habitat",
              structure: expect.objectContaining({
                provenance: expect.objectContaining({ kind: "policy-pack" }),
              }),
            }),
          }),
        ]),
      },
    });
    expect(resolvedCatalog.catalog.policyPack.blueprints).toEqual(EXPECTED_PACK_GROUPS);
    const packedDefinitions = resolvedCatalog.catalog.blueprints.filter(
      ({ provenance }: { readonly provenance: { readonly kind: string } }) =>
        provenance.kind === "policy-pack"
    );
    expect(packedDefinitions).toHaveLength(EXPECTED_PACK_MEMBERS.length);
    expect(packedDefinitions).toEqual(
      expect.arrayContaining(
        EXPECTED_PACK_MEMBERS.map(({ id, version, path }) =>
          expect.objectContaining({
            definition: expect.objectContaining({ id, version }),
            provenance: expect.objectContaining({
              kind: "policy-pack",
              packageName: "@habitat-ai/sdk",
              packageVersion: productVersion("@habitat-ai/sdk"),
              packageRelativePath: path,
            }),
          })
        )
      )
    );
    expect(resolvedCatalog.catalog.blueprints).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          definition: expect.objectContaining({
            id: "app",
            version: 1,
            rules: [expect.objectContaining({ id: "app_v1_structure" })],
          }),
          provenance: expect.objectContaining({
            kind: "policy-pack",
            packageRelativePath: "dist/blueprints/app/blueprint.toml",
          }),
        }),
        expect.objectContaining({
          definition: expect.objectContaining({
            id: "app",
            version: 2,
            rules: [
              expect.objectContaining({ id: "app_v2_selection" }),
              expect.objectContaining({ id: "app_v2_structure" }),
            ],
          }),
          provenance: expect.objectContaining({
            kind: "policy-pack",
            packageRelativePath: "dist/blueprints/app/versions/2/blueprint.toml",
          }),
        }),
        expect.objectContaining({
          definition: expect.objectContaining({
            id: "app",
            version: 3,
            rules: [
              expect.objectContaining({ id: "app_v3_selection" }),
              expect.objectContaining({ id: "app_v3_structure" }),
            ],
          }),
          provenance: expect.objectContaining({
            kind: "policy-pack",
            packageRelativePath: "dist/blueprints/app/versions/3/blueprint.toml",
          }),
        }),
        expect.objectContaining({
          definition: expect.objectContaining({ id: "root-pattern-acceptance", version: 3 }),
          provenance: expect.objectContaining({ kind: "local" }),
        }),
        expect.objectContaining({
          definition: expect.objectContaining({ id: "package", version: 1 }),
          provenance: expect.objectContaining({ kind: "policy-pack" }),
        }),
        expect.objectContaining({
          definition: expect.objectContaining({
            id: "package",
            version: 4,
            rules: [expect.objectContaining({ id: "package_v4_structure" })],
          }),
          provenance: expect.objectContaining({
            kind: "policy-pack",
            packageRelativePath: "dist/blueprints/package/versions/4/blueprint.toml",
          }),
        }),
        expect.objectContaining({
          definition: expect.objectContaining({ id: "resource", version: 2 }),
          provenance: expect.objectContaining({ kind: "policy-pack" }),
        }),
        expect.objectContaining({
          definition: expect.objectContaining({ id: "resource", version: 3 }),
          provenance: expect.objectContaining({ kind: "policy-pack" }),
        }),
        expect.objectContaining({
          definition: expect.objectContaining({ id: "runtime-bootgraph", version: 1 }),
          provenance: expect.objectContaining({ kind: "policy-pack" }),
        }),
        expect.objectContaining({
          definition: expect.objectContaining({ id: "runtime-compiler", version: 1 }),
          provenance: expect.objectContaining({ kind: "policy-pack" }),
        }),
        expect.objectContaining({
          definition: expect.objectContaining({ id: "runtime-definition", version: 1 }),
          provenance: expect.objectContaining({ kind: "policy-pack" }),
        }),
        expect.objectContaining({
          definition: expect.objectContaining({ id: "runtime-definition", version: 2 }),
          provenance: expect.objectContaining({ kind: "policy-pack" }),
        }),
        expect.objectContaining({
          definition: expect.objectContaining({ id: "runtime-derivation", version: 2 }),
          provenance: expect.objectContaining({ kind: "policy-pack" }),
        }),
        expect.objectContaining({
          definition: expect.objectContaining({ id: "service", version: 2 }),
          provenance: expect.objectContaining({ kind: "policy-pack" }),
        }),
        expect.objectContaining({
          definition: expect.objectContaining({
            id: "service",
            version: 7,
            rules: expect.arrayContaining([
              expect.objectContaining({ id: "service_v7_structure" }),
            ]),
          }),
          provenance: expect.objectContaining({
            kind: "policy-pack",
            packageRelativePath: "dist/blueprints/service/versions/7/blueprint.toml",
          }),
        }),
        expect.objectContaining({
          definition: expect.objectContaining({
            id: "service",
            version: 8,
            rules: expect.arrayContaining([
              expect.objectContaining({ id: "service_v8_structure" }),
            ]),
          }),
          provenance: expect.objectContaining({
            kind: "policy-pack",
            packageRelativePath: "dist/blueprints/service/versions/8/blueprint.toml",
          }),
        }),
        expect.objectContaining({
          definition: expect.objectContaining({
            id: "service",
            version: 9,
            rules: expect.arrayContaining([
              expect.objectContaining({ id: "service_v9_structure" }),
            ]),
          }),
          provenance: expect.objectContaining({
            kind: "policy-pack",
            packageRelativePath: "dist/blueprints/service/versions/9/blueprint.toml",
          }),
        }),
        ...[10, 11, 12].map((version) =>
          expect.objectContaining({
            definition: expect.objectContaining({
              id: "service",
              version,
              rules: expect.arrayContaining([
                expect.objectContaining({ id: `service_v${version}_structure` }),
                expect.objectContaining({ id: `service_v${version}_client_lineage` }),
              ]),
            }),
            provenance: expect.objectContaining({
              kind: "policy-pack",
              packageRelativePath: `dist/blueprints/service/versions/${version}/blueprint.toml`,
            }),
          })
        ),
      ])
    );
    expect(resolvedCatalog.catalog.compatibility.rules).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ownerProject: "habitat",
          ruleId: "require_grit_compatibility_inventory_acceptance",
          runner: expect.objectContaining({ name: "grit" }),
        }),
      ])
    );
    expect(resolvedCatalog.catalog.compatibility.ownerRoots).toEqual({
      habitat: "scripts/habitat",
    });

    const checked = await run(habitat, ["check"], { cwd: consumerRoot });
    expect(checked, checked.stderr || checked.stdout).toMatchObject({
      exitCode: 1,
      stderr: "",
    });
    const mixedReport = JSON.parse(checked.stdout);
    expectFixturePlacements(mixedReport);
    expectPassingApplications(mixedReport);
    expect(mixedReport).toMatchObject({
      _tag: "Completed",
      applications: expect.arrayContaining([
        expect.objectContaining({
          instanceId: null,
          ownerProject: "habitat",
          ruleId: "require_grit_compatibility_inventory_acceptance",
          runner: "grit",
          status: "pass",
          disposition: { kind: "evaluated" },
        }),
        expect.objectContaining({
          instanceId: "grit-acceptance",
          ruleId: "grit_acceptance_no_forbidden",
          runner: "grit",
          disposition: { kind: "evaluated" },
          findings: [],
          status: "pass",
        }),
        expect.objectContaining({
          instanceId: "root-pattern-acceptance",
          ruleId: "root_pattern_acceptance_no_forbidden",
          runner: "grit",
          disposition: { kind: "evaluated" },
          findings: [],
          status: "pass",
        }),
        expect.objectContaining({
          instanceId: "installed-package",
          ruleId: "package_v1_structure",
          runner: "habitat",
          status: "pass",
        }),
        expect.objectContaining({
          disposition: { kind: "evaluated" },
          instanceId: "runtime-bootgraph-acceptance",
          ownerProject: "@fixture/runtime-bootgraph-acceptance",
          ruleId: "runtime_bootgraph_v1_structure",
          runner: "habitat",
          status: "pass",
        }),
        expect.objectContaining({
          disposition: { kind: "evaluated" },
          instanceId: "runtime-compiler-acceptance",
          ownerProject: "@fixture/runtime-compiler-acceptance",
          ruleId: "runtime_compiler_v1_structure",
          runner: "habitat",
          status: "pass",
        }),
        expect.objectContaining({
          disposition: { kind: "evaluated" },
          instanceId: "runtime-definition-acceptance",
          ownerProject: "@fixture/runtime-definition-acceptance",
          ruleId: "runtime_definition_v2_structure",
          runner: "habitat",
          status: "pass",
        }),
        expect.objectContaining({
          disposition: { kind: "evaluated" },
          instanceId: "runtime-derivation-acceptance",
          ownerProject: "@fixture/runtime-derivation-acceptance",
          ruleId: "runtime_derivation_v2_structure",
          runner: "habitat",
          status: "pass",
        }),
        expect.objectContaining({
          instanceId: "resource-v2-acceptance",
          ruleId: "resource_v2_effect_error_authority",
          runner: "grit",
          status: "pass",
        }),
        expect.objectContaining({
          instanceId: "resource-v3-acceptance",
          ruleId: "resource_v3_structure",
          runner: "habitat",
          status: "pass",
        }),
        expect.objectContaining({
          instanceId: "resource-v3-acceptance",
          ruleId: "resource_v3_effect_error_authority",
          runner: "grit",
          status: "pass",
        }),
        expect.objectContaining({
          instanceId: "@fixture/greeting-service",
          ruleId: "service_v12_client_lineage",
          runner: "grit",
          status: "pass",
        }),
        expect.objectContaining({
          instanceId: "@fixture/greeting-service",
          ruleId: "service_v12_effect_bridge",
          runner: "grit",
          status: "pass",
          findings: [],
        }),
      ]),
      ok: false,
    });

    const edges = gritRelativePaths
      .filter((_, index) => index === 0 || index === gritSubjectCount - 1)
      .map((relativePath) => ({ relativePath, file: path.join(consumerRoot, relativePath) }));
    const originals = await Promise.all(edges.map(({ file }) => readFile(file, "utf8")));
    try {
      for (const { file } of edges) await writeFile(file, "forbidden();\n");
      const selected = await run(habitat, ["check", "--instance", "grit-acceptance"], {
        cwd: consumerRoot,
      });
      expect(selected, selected.stderr || selected.stdout).toMatchObject({
        exitCode: 1,
        stderr: "",
      });
      expect(JSON.parse(selected.stdout)).toMatchObject({
        _tag: "Completed",
        ok: false,
        applications: [
          {
            instanceId: "grit-acceptance",
            ruleId: "grit_acceptance_no_forbidden",
            runner: "grit",
            status: "fail",
            disposition: { kind: "evaluated" },
            findings: edges.map(({ relativePath }) => ({ path: relativePath })),
          },
        ],
      });
    } finally {
      await Promise.all(edges.map(({ file }, index) => writeFile(file, originals[index])));
    }

    // Targeted policy checks below only need the original subjects.
    await writeFile(gritInstancePath, ordinaryGritInstance);

    const serviceImplPath = "services/greeting/src/service/impl.ts";
    const serviceRoutePath = "services/greeting/src/service/modules/greeting/router/greet.ts";
    const serviceInstancePath = path.join(consumerRoot, "services/greeting/habitat.toml");
    const originalInstance = await readFile(serviceInstancePath, "utf8");
    const generatedInstance = parseToml(originalInstance);
    expect(generatedInstance.blueprintVersion).toBe(12);
    const selectBridge = (version: number) =>
      writeFile(
        serviceInstancePath,
        stringifyToml({ ...generatedInstance, blueprintVersion: version })
      );
    const originalImpl = await readFile(path.join(consumerRoot, serviceImplPath), "utf8");
    const originalRoute = await readFile(path.join(consumerRoot, serviceRoutePath), "utf8");
    const currentRawBridge = 'import "@orpc/effect/extensions/effect";';
    const officialImpl = `import "@habitat-ai/sdk/plugins/server/effect";\n${originalImpl}`;
    const officialRoute = originalRoute.replace(
      ".handler(({ context }) => {",
      ".effect(function* ({ context }) {"
    );
    expect(officialRoute).not.toBe(originalRoute);
    const checkBridge = async (version: number, rejectedReach?: string) => {
      const ruleId = `service_v${version}_effect_bridge`;
      const expectedRefusal = rejectedReach !== undefined;
      const result = await run(
        habitat,
        ["check", "--owner", "@fixture/greeting-service", "--rule", ruleId],
        { cwd: consumerRoot }
      );
      expect(result, result.stderr || result.stdout).toMatchObject({
        exitCode: expectedRefusal ? 1 : 0,
      });
      const report = JSON.parse(result.stdout);
      expect(report, rejectedReach ?? ruleId).toMatchObject({
        _tag: "Completed",
        ok: !expectedRefusal,
        applications: [
          {
            ruleId,
            runner: "grit",
            status: expectedRefusal ? "fail" : "pass",
            disposition: { kind: "evaluated" },
            ...(version >= 5 && {
              remediate: expect.stringContaining(
                "import @habitat-ai/sdk/plugins/server/effect only in src/service/impl.ts"
              ),
            }),
            findings: expectedRefusal ? [expect.objectContaining({ path: serviceRoutePath })] : [],
          },
        ],
      });
      expect(report.applications).toHaveLength(1);
      expect(report.applications[0].findings).toHaveLength(expectedRefusal ? 1 : 0);
    };
    try {
      const forbiddenBridgeReaches = [
        'import "@habitat-ai/sdk/plugins/server/effect";',
        ...["@orpc/effect", "@orpc/experimental-effect"].flatMap((bridge) => [
          `import "${bridge}/extensions/effect";`,
          `import { handlerGen } from "${bridge}";`,
        ]),
      ];
      for (const version of [5, 6, 7, 8]) {
        await selectBridge(version);
        if (version === 6) {
          await writeFile(path.join(consumerRoot, serviceRoutePath), originalRoute);
          await checkBridge(version);
        }
        await writeFile(path.join(consumerRoot, serviceImplPath), officialImpl);
        await writeFile(path.join(consumerRoot, serviceRoutePath), officialRoute);
        await checkBridge(version);
        await writeFile(path.join(consumerRoot, serviceImplPath), originalImpl);
        if (version === 8) {
          const terminal = 'import { Effect as Native } from "effect"; void Native.runSync;';
          await writeFile(
            path.join(consumerRoot, serviceRoutePath),
            `${terminal}\n${originalRoute}`
          );
          await checkBridge(version, terminal);
        }
        for (const reach of version === 5 ? forbiddenBridgeReaches : [currentRawBridge]) {
          await writeFile(path.join(consumerRoot, serviceRoutePath), `${reach}\n${originalRoute}`);
          await checkBridge(version, reach);
        }
      }
      // The same forbidden current import escapes the frozen predecessors; this is not compliance.
      for (const version of [3, 4]) {
        await selectBridge(version);
        await checkBridge(version);
      }
    } finally {
      await Promise.all([
        writeFile(serviceInstancePath, originalInstance),
        writeFile(path.join(consumerRoot, serviceImplPath), originalImpl),
        writeFile(path.join(consumerRoot, serviceRoutePath), originalRoute),
      ]);
    }

    const invalidResourceHelper = path.join(
      consumerRoot,
      "packages/resource-v3-acceptance/helper.ts"
    );
    await mkdir(invalidResourceHelper);
    await writeFile(path.join(invalidResourceHelper, "entry.ts"), "export {};\n");
    try {
      const checkedResource = await run(
        habitat,
        ["check", "--instance", "resource-v3-acceptance", "--rule", "resource_v3_structure"],
        { cwd: consumerRoot }
      );
      expect(checkedResource.exitCode).not.toBe(0);
      expect(JSON.parse(checkedResource.stdout)).toMatchObject({
        _tag: "Completed",
        ok: false,
        applications: [
          expect.objectContaining({ ruleId: "resource_v3_structure", status: "fail" }),
        ],
      });
    } finally {
      await rm(invalidResourceHelper, { recursive: true, force: true });
    }

    const resourceHelper = path.join(consumerRoot, "packages/resource-v3-acceptance/runtime.ts");
    const originalResourceHelper = await readFile(resourceHelper, "utf8");
    await writeFile(
      resourceHelper,
      'import type { Effect } from "effect";\nexport type InvalidFailure = Effect.Effect<void, Error>;\n'
    );
    try {
      const checkedHelper = await run(
        habitat,
        [
          "check",
          "--instance",
          "resource-v3-acceptance",
          "--rule",
          "resource_v3_effect_error_authority",
        ],
        { cwd: consumerRoot }
      );
      expect(checkedHelper.exitCode).not.toBe(0);
      expect(JSON.parse(checkedHelper.stdout)).toMatchObject({
        _tag: "Completed",
        ok: false,
        applications: [
          expect.objectContaining({ ruleId: "resource_v3_effect_error_authority", status: "fail" }),
        ],
      });
    } finally {
      await writeFile(resourceHelper, originalResourceHelper);
    }

    const checkedRuntimeDefinition = await run(
      habitat,
      [
        "check",
        "--instance",
        "runtime-definition-acceptance",
        "--rule",
        "runtime_definition_v2_structure",
      ],
      { cwd: consumerRoot }
    );
    expect(
      checkedRuntimeDefinition,
      checkedRuntimeDefinition.stderr || checkedRuntimeDefinition.stdout
    ).toMatchObject({ exitCode: 0, stderr: "" });
    expect(JSON.parse(checkedRuntimeDefinition.stdout)).toMatchObject({
      _tag: "Completed",
      applications: [
        expect.objectContaining({
          disposition: { kind: "evaluated" },
          instanceId: "runtime-definition-acceptance",
          ownerProject: "@fixture/runtime-definition-acceptance",
          ruleId: "runtime_definition_v2_structure",
          runner: "habitat",
          status: "pass",
        }),
      ],
      ok: true,
    });

    const runtimeBootgraphCheckArgs = [
      "check",
      "--instance",
      "runtime-bootgraph-acceptance",
      "--rule",
      "runtime_bootgraph_v1_structure",
    ] as const;
    const checkedRuntimeBootgraph = await run(habitat, runtimeBootgraphCheckArgs, {
      cwd: consumerRoot,
    });
    expect(
      checkedRuntimeBootgraph,
      checkedRuntimeBootgraph.stderr || checkedRuntimeBootgraph.stdout
    ).toMatchObject({ exitCode: 0, stderr: "" });
    expect(JSON.parse(checkedRuntimeBootgraph.stdout)).toMatchObject({
      _tag: "Completed",
      applications: [
        expect.objectContaining({
          disposition: { kind: "evaluated" },
          findings: [],
          instanceId: "runtime-bootgraph-acceptance",
          ownerProject: "@fixture/runtime-bootgraph-acceptance",
          ruleId: "runtime_bootgraph_v1_structure",
          runner: "habitat",
          status: "pass",
        }),
      ],
      ok: true,
    });

    const runtimeBootgraphFixtureRoot = path.join(
      consumerRoot,
      "packages/runtime-bootgraph-acceptance"
    );
    const bootResourceModulePath = path.join(
      runtimeBootgraphFixtureRoot,
      "src/boot-resource-module.ts"
    );
    const bootResourceModuleBytes = await readFile(bootResourceModulePath);
    await rm(bootResourceModulePath);
    try {
      const missingBootResourceModule = await run(habitat, runtimeBootgraphCheckArgs, {
        cwd: consumerRoot,
      });
      expect(
        missingBootResourceModule,
        missingBootResourceModule.stderr || missingBootResourceModule.stdout
      ).toMatchObject({ exitCode: 1, stderr: "" });
      expect(JSON.parse(missingBootResourceModule.stdout)).toMatchObject({
        _tag: "Completed",
        applications: [
          expect.objectContaining({
            findings: [
              expect.objectContaining({
                code: "missing-required-child",
                path: "packages/runtime-bootgraph-acceptance/src",
              }),
            ],
            instanceId: "runtime-bootgraph-acceptance",
            ownerProject: "@fixture/runtime-bootgraph-acceptance",
            ruleId: "runtime_bootgraph_v1_structure",
            runner: "habitat",
            status: "fail",
          }),
        ],
        ok: false,
      });
    } finally {
      await writeFile(bootResourceModulePath, bootResourceModuleBytes);
    }

    const forbiddenBootgraphPackagePath = path.join(runtimeBootgraphFixtureRoot, "package.json");
    await writeFile(forbiddenBootgraphPackagePath, '{"private":true}\n');
    try {
      const unexpectedBootgraphPackage = await run(habitat, runtimeBootgraphCheckArgs, {
        cwd: consumerRoot,
      });
      expect(
        unexpectedBootgraphPackage,
        unexpectedBootgraphPackage.stderr || unexpectedBootgraphPackage.stdout
      ).toMatchObject({ exitCode: 1, stderr: "" });
      expect(JSON.parse(unexpectedBootgraphPackage.stdout)).toMatchObject({
        _tag: "Completed",
        applications: [
          expect.objectContaining({
            findings: [
              expect.objectContaining({
                code: "unexpected-child",
                path: "packages/runtime-bootgraph-acceptance/package.json",
              }),
            ],
            instanceId: "runtime-bootgraph-acceptance",
            ownerProject: "@fixture/runtime-bootgraph-acceptance",
            ruleId: "runtime_bootgraph_v1_structure",
            runner: "habitat",
            status: "fail",
          }),
        ],
        ok: false,
      });
    } finally {
      await rm(forbiddenBootgraphPackagePath, { force: true });
    }

    const restoredRuntimeBootgraph = await run(habitat, runtimeBootgraphCheckArgs, {
      cwd: consumerRoot,
    });
    expect(
      restoredRuntimeBootgraph,
      restoredRuntimeBootgraph.stderr || restoredRuntimeBootgraph.stdout
    ).toMatchObject({ exitCode: 0, stderr: "" });
    expect(JSON.parse(restoredRuntimeBootgraph.stdout)).toMatchObject({
      _tag: "Completed",
      applications: [
        expect.objectContaining({
          findings: [],
          instanceId: "runtime-bootgraph-acceptance",
          ruleId: "runtime_bootgraph_v1_structure",
          runner: "habitat",
          status: "pass",
        }),
      ],
      ok: true,
    });

    const runtimeCompilerCheckArgs = [
      "check",
      "--instance",
      "runtime-compiler-acceptance",
      "--rule",
      "runtime_compiler_v1_structure",
    ] as const;
    const checkedRuntimeCompiler = await run(habitat, runtimeCompilerCheckArgs, {
      cwd: consumerRoot,
    });
    expect(
      checkedRuntimeCompiler,
      checkedRuntimeCompiler.stderr || checkedRuntimeCompiler.stdout
    ).toMatchObject({ exitCode: 0, stderr: "" });
    expect(JSON.parse(checkedRuntimeCompiler.stdout)).toMatchObject({
      _tag: "Completed",
      applications: [
        expect.objectContaining({
          disposition: { kind: "evaluated" },
          findings: [],
          instanceId: "runtime-compiler-acceptance",
          ownerProject: "@fixture/runtime-compiler-acceptance",
          ruleId: "runtime_compiler_v1_structure",
          runner: "habitat",
          status: "pass",
        }),
      ],
      ok: true,
    });

    const runtimeCompilerFixtureRoot = path.join(
      consumerRoot,
      "packages/runtime-compiler-acceptance"
    );
    const compiledPlanPath = path.join(runtimeCompilerFixtureRoot, "src/compiled-process-plan.ts");
    const compiledPlanBytes = await readFile(compiledPlanPath);
    await rm(compiledPlanPath);
    try {
      const missingCompiledPlan = await run(habitat, runtimeCompilerCheckArgs, {
        cwd: consumerRoot,
      });
      expect(
        missingCompiledPlan,
        missingCompiledPlan.stderr || missingCompiledPlan.stdout
      ).toMatchObject({ exitCode: 1, stderr: "" });
      expect(JSON.parse(missingCompiledPlan.stdout)).toMatchObject({
        _tag: "Completed",
        applications: [
          expect.objectContaining({
            findings: [
              expect.objectContaining({
                code: "missing-required-child",
                path: "packages/runtime-compiler-acceptance/src",
              }),
            ],
            instanceId: "runtime-compiler-acceptance",
            ownerProject: "@fixture/runtime-compiler-acceptance",
            ruleId: "runtime_compiler_v1_structure",
            runner: "habitat",
            status: "fail",
          }),
        ],
        ok: false,
      });
    } finally {
      await writeFile(compiledPlanPath, compiledPlanBytes);
    }

    const forbiddenPackagePath = path.join(runtimeCompilerFixtureRoot, "package.json");
    await writeFile(forbiddenPackagePath, '{"private":true}\n');
    try {
      const unexpectedPackage = await run(habitat, runtimeCompilerCheckArgs, {
        cwd: consumerRoot,
      });
      expect(unexpectedPackage, unexpectedPackage.stderr || unexpectedPackage.stdout).toMatchObject(
        { exitCode: 1, stderr: "" }
      );
      expect(JSON.parse(unexpectedPackage.stdout)).toMatchObject({
        _tag: "Completed",
        applications: [
          expect.objectContaining({
            findings: [
              expect.objectContaining({
                code: "unexpected-child",
                path: "packages/runtime-compiler-acceptance/package.json",
              }),
            ],
            instanceId: "runtime-compiler-acceptance",
            ownerProject: "@fixture/runtime-compiler-acceptance",
            ruleId: "runtime_compiler_v1_structure",
            runner: "habitat",
            status: "fail",
          }),
        ],
        ok: false,
      });
    } finally {
      await rm(forbiddenPackagePath, { force: true });
    }

    const restoredRuntimeCompiler = await run(habitat, runtimeCompilerCheckArgs, {
      cwd: consumerRoot,
    });
    expect(
      restoredRuntimeCompiler,
      restoredRuntimeCompiler.stderr || restoredRuntimeCompiler.stdout
    ).toMatchObject({ exitCode: 0, stderr: "" });
    expect(JSON.parse(restoredRuntimeCompiler.stdout)).toMatchObject({
      _tag: "Completed",
      applications: [
        expect.objectContaining({
          findings: [],
          instanceId: "runtime-compiler-acceptance",
          ruleId: "runtime_compiler_v1_structure",
          runner: "habitat",
          status: "pass",
        }),
      ],
      ok: true,
    });

    const checkedRuntimeDerivation = await run(
      habitat,
      [
        "check",
        "--instance",
        "runtime-derivation-acceptance",
        "--rule",
        "runtime_derivation_v2_structure",
      ],
      { cwd: consumerRoot }
    );
    expect(
      checkedRuntimeDerivation,
      checkedRuntimeDerivation.stderr || checkedRuntimeDerivation.stdout
    ).toMatchObject({ exitCode: 0, stderr: "" });
    expect(JSON.parse(checkedRuntimeDerivation.stdout)).toMatchObject({
      _tag: "Completed",
      applications: [
        expect.objectContaining({
          disposition: { kind: "evaluated" },
          instanceId: "runtime-derivation-acceptance",
          ownerProject: "@fixture/runtime-derivation-acceptance",
          ruleId: "runtime_derivation_v2_structure",
          runner: "habitat",
          status: "pass",
        }),
      ],
      ok: true,
    });

    await writeFile(gritInstancePath, largeGritInstance);
    if (process.platform !== "win32") {
      const encodedPaths = JSON.stringify(gritSubjectPaths);
      expect(Buffer.byteLength(encodedPaths, "utf8")).toBeGreaterThan(256 * 1_024);
    }

    const installedEntrypoint = path.join(consumerRoot, "node_modules/@habitat-ai/cli/bin/run.js");
    const [nodeChecked, bunChecked] = await Promise.all([
      run("node", [installedEntrypoint, "check"], { cwd: consumerRoot }),
      run("bun", [installedEntrypoint, "check"], { cwd: consumerRoot }),
    ]);
    expect(nodeChecked, nodeChecked.stderr || nodeChecked.stdout).toMatchObject({
      exitCode: 1,
      stderr: "",
    });
    expect(bunChecked, bunChecked.stderr || bunChecked.stdout).toMatchObject({
      exitCode: 1,
      stderr: "",
    });
    const nodeReport = JSON.parse(nodeChecked.stdout);
    expectFixturePlacements(nodeReport);
    expectPassingApplications(nodeReport);
    expect(nodeReport).toMatchObject({
      _tag: "Completed",
      ok: false,
      applications: expect.arrayContaining([
        expect.objectContaining({
          instanceId: "grit-acceptance",
          ruleId: "grit_acceptance_no_forbidden",
          runner: "grit",
          disposition: { kind: "evaluated" },
          findings: [],
          status: "pass",
        }),
      ]),
    });
    expect(JSON.parse(bunChecked.stdout)).toEqual(nodeReport);

    const nx = path.join(consumerRoot, "node_modules/.bin/nx");
    const nxPath = path.join(consumerRoot, "nx.json");
    const hooksPath = path.join(consumerRoot, ".codex/hooks.json");
    const prePushPath = path.join(consumerRoot, ".husky/pre-push");
    const packagePath = path.join(consumerRoot, "package.json");
    const lockPath = path.join(consumerRoot, "bun.lock");
    const instancePath = path.join(consumerRoot, "packages/example/habitat.toml");
    const firstNx = await readFile(nxPath, "utf8");
    const firstHooks = await readFile(hooksPath, "utf8");
    const firstPrePush = await readFile(prePushPath, "utf8");
    const firstPackage = await readFile(packagePath, "utf8");
    const firstLock = await readFile(lockPath, "utf8");
    const firstInstance = await readFile(instancePath, "utf8");
    expect(await listFiles(consumerBlueprintRoot)).toEqual(consumerBlueprintInventory);
    expect(firstInstance).not.toContain("source =");
    expect(JSON.parse(firstNx)).toMatchObject({
      plugins: [
        "@habitat-ai/cli/nx-plugin",
        { plugin: "@nx/eslint/plugin", options: { targetName: "check:boundaries" } },
      ],
    });
    expect(JSON.parse(firstPackage)).toMatchObject({
      scripts: { check: "bun scripts/habitat/check.mjs", prepare: "husky" },
      devDependencies: { "@habitat-ai/cli": CANDIDATE_VERSION, husky: "9.1.7" },
      trustedDependencies: ["@getgrit/cli"],
    });
    const huskyManifest = JSON.parse(
      await readFile(path.join(consumerRoot, "node_modules/husky/package.json"), "utf8")
    ) as { readonly version?: string };
    expect(huskyManifest.version).toBe("9.1.7");
    expect(firstLock).toContain('"husky": ["husky@9.1.7"');
    expect(firstLock).toContain(`"@habitat-ai/cli": "${CANDIDATE_VERSION}"`);
    expect(firstLock).toContain(`"@habitat-ai/sdk": "${CANDIDATE_VERSION}"`);
    expect(firstLock).not.toMatch(/@habitat-ai\/(?:cli|sdk)@(?:file|link|workspace):/u);
    expect(firstPrePush).toBe(
      "# Nested Git work must discover its own repository.\n" +
        "unset $(git rev-parse --local-env-vars)\n" +
        "bun run check\n"
    );
    const hookConfig = await run("git", ["config", "--local", "--get", "core.hooksPath"], {
      cwd: consumerRoot,
    });
    expect(hookConfig, hookConfig.stderr || hookConfig.stdout).toMatchObject({
      exitCode: 0,
      stdout: ".husky/_\n",
    });
    expect(JSON.parse(firstHooks)).toMatchObject({
      hooks: {
        Stop: [
          {
            _habitat: { identity: "@habitat-ai/cli:agent-stop", revision: 1 },
            hooks: [
              {
                command: expect.stringContaining("habitat hook agent-stop"),
                type: "command",
              },
            ],
          },
        ],
      },
    });

    const prePush = await run("git", ["hook", "run", "pre-push", "--", "origin"], {
      cwd: consumerRoot,
      env: { GIT_DIR: path.join(consumerRoot, ".git") },
      timeoutMs: 60_000,
    });
    // The fixture came with manual selections. Setup cannot approve them for the author.
    expect(prePush.exitCode, prePush.stdout + prePush.stderr).not.toBe(0);
    expect(prePush.stdout + prePush.stderr).toContain(
      "@fixture/grit-acceptance: unreviewed selection"
    );
    expect(prePush.stdout + prePush.stderr).toContain(
      "packages/resource-v3-acceptance/habitat.toml"
    );
    const outerIdentity = await run("git", ["config", "--local", "--get", "user.name"], {
      cwd: consumerRoot,
    });
    expect(outerIdentity.stdout).toBe("outer-fixture\n");
    const nestedIdentity = await run("git", ["config", "--local", "--get", "user.name"], {
      cwd: path.join(consumerRoot, ".hook-check-repository"),
    });
    expect(nestedIdentity.stdout).toBe("nested-fixture\n");

    const projects = await installedProjects(nx, consumerRoot);
    const gritTarget = "habitat:application:grit-acceptance:grit_acceptance_no_forbidden";
    const gritTargets = projects["@fixture/grit-acceptance"]?.data.targets;
    const expectedGritInputs = [
      ...policyRuntimeInputs,
      gritExecutableInput,
      ...policyCatalogInputs,
      ...[
        ".habitat/blueprints/grit-acceptance/blueprint.toml",
        ".habitat/blueprints/grit-acceptance/no-forbidden.md",
        ...gritRelativePaths,
      ].map((relativePath) => ({
        fileset: `{workspaceRoot}/${relativePath}`,
        includeIgnored: true,
      })),
      subjectObservationInput,
    ];
    expect(gritTargets?.[gritTarget]?.inputs).toEqual(expectedGritInputs);
    expect(gritTargets?.["check:policy"]?.inputs).toEqual(expectedGritInputs);

    const project = projects["@fixture/package"]?.data;
    const targets = Object.keys(project?.targets ?? {})
      .filter((name) => name.startsWith("habitat:application:"))
      .sort();
    expect(targets).toEqual(["habitat:application:installed-package:package_v1_structure"]);
    const target = "habitat:application:installed-package:package_v1_structure";
    expect(project?.targets?.[target]?.inputs).toEqual([
      ...policyRuntimeInputs,
      ...policyCatalogInputs,
      { fileset: "{workspaceRoot}/packages/example" },
      { fileset: "{workspaceRoot}/packages/example/**/*" },
      subjectObservationInput,
    ]);

    const rootPatternTarget =
      "habitat:application:root-pattern-acceptance:root_pattern_acceptance_no_forbidden";
    const rootPatternProject = projects["@fixture/root-pattern-acceptance"]?.data;
    expect(rootPatternProject?.targets?.[rootPatternTarget]).toMatchObject({
      cache: true,
      executor: "nx:run-commands",
      options: {
        command:
          "habitat check --instance root-pattern-acceptance --rule root_pattern_acceptance_no_forbidden",
      },
      parallelism: false,
    });
    expect(rootPatternProject?.targets?.[rootPatternTarget]?.inputs).toEqual([
      ...policyRuntimeInputs,
      gritExecutableInput,
      ...policyCatalogInputs,
      { fileset: "{workspaceRoot}/tools/root-pattern-acceptance/src/**/*.ts" },
      {
        fileset: "{workspaceRoot}/.habitat/blueprints/root-pattern-acceptance/blueprint.toml",
        includeIgnored: true,
      },
      {
        fileset: "{workspaceRoot}/.habitat/blueprints/root-pattern-acceptance/no-forbidden.md",
        includeIgnored: true,
      },
      subjectObservationInput,
    ]);

    const includedSubjectPath = path.join(
      consumerRoot,
      "tools/root-pattern-acceptance/src/included.ts"
    );
    if (process.platform !== "win32") {
      // Keep the violation last. Repeating even a short checkout prefix for this
      // many files would exceed the 28,672-unit limit before Grit could run.
      await Promise.all(
        Array.from({ length: 128 }, (_, index) =>
          writeFile(
            path.join(path.dirname(includedSubjectPath), `a${index}-${"x".repeat(174)}.ts`),
            "allowed();\n"
          )
        )
      );
    }
    await writeFile(includedSubjectPath, "forbidden();\n");
    const evaluatedRootPattern = await run(
      habitat,
      [
        "check",
        "--instance",
        "root-pattern-acceptance",
        "--rule",
        "root_pattern_acceptance_no_forbidden",
      ],
      { cwd: consumerRoot, timeoutMs: 120_000 }
    );
    await writeFile(includedSubjectPath, "allowed();\n");
    expect(
      evaluatedRootPattern,
      evaluatedRootPattern.stderr || evaluatedRootPattern.stdout
    ).toMatchObject({ exitCode: 1, stderr: "" });
    const rootPatternEvaluation = JSON.parse(evaluatedRootPattern.stdout);
    expect(rootPatternEvaluation).toMatchObject({
      _tag: "Completed",
      applications: [
        {
          disposition: { kind: "evaluated" },
          findings: [
            expect.objectContaining({
              path: "tools/root-pattern-acceptance/src/included.ts",
            }),
          ],
          instanceId: "root-pattern-acceptance",
          ruleId: "root_pattern_acceptance_no_forbidden",
          runner: "grit",
          status: "fail",
        },
      ],
      ok: false,
    });
    expect(
      rootPatternEvaluation.applications.flatMap(
        (application: { readonly findings: readonly { readonly path: string }[] }) =>
          application.findings.map((finding) => finding.path)
      )
    ).toEqual(["tools/root-pattern-acceptance/src/included.ts"]);

    const executedRootPattern = await run(
      nx,
      [
        "run",
        `@fixture/root-pattern-acceptance:${rootPatternTarget}`,
        "--outputStyle=static",
        "--skip-nx-cache",
      ],
      { cwd: consumerRoot, timeoutMs: 120_000 }
    );
    expect(
      executedRootPattern,
      executedRootPattern.stderr || executedRootPattern.stdout
    ).toMatchObject({ exitCode: 0, stderr: "" });
    expect(executedRootPattern.stdout).toContain('"status": "pass"');

    const executed = await run(
      nx,
      ["run", `@fixture/package:${target}`, "--outputStyle=static", "--skip-nx-cache"],
      { cwd: consumerRoot, timeoutMs: 120_000 }
    );
    expect(executed, executed.stderr || executed.stdout).toMatchObject({
      exitCode: 0,
      stderr: "",
    });
    expect(executed.stdout).toContain('"status": "pass"');
  }, 360_000);
});

function assertPackedManifestExcludesVendors(
  manifest: PackedProductManifest,
  productName: PublicProduct["name"]
): void {
  if (productName === "@habitat-ai/sdk") {
    expect(manifest.peerDependencies).toMatchObject({ "@oclif/core": "^5.1.18" });
    expect(manifest.peerDependenciesMeta).toMatchObject({ "@oclif/core": { optional: true } });
    expect(isRecord(manifest.peerDependencies) ? manifest.peerDependencies.elysia : undefined).toBe(
      "1.4.34"
    );
    expect(
      isRecord(manifest.peerDependenciesMeta) ? manifest.peerDependenciesMeta.elysia : undefined
    ).toEqual({ optional: true });
    expect(
      isRecord(manifest.peerDependencies) ? manifest.peerDependencies.inngest : undefined
    ).toBe("4.28.0");
    expect(
      isRecord(manifest.peerDependenciesMeta) ? manifest.peerDependenciesMeta.inngest : undefined
    ).toEqual({ optional: true });
  }
  for (const field of PACKAGE_DEPENDENCY_FIELDS) {
    const declarations = manifest[field];
    if (declarations === undefined) continue;
    const declaredPackages = Array.isArray(declarations)
      ? declarations
      : isRecord(declarations)
        ? Object.keys(declarations)
        : undefined;
    if (
      declaredPackages === undefined ||
      !declaredPackages.every((dependency) => typeof dependency === "string")
    ) {
      throw new Error(`${productName} packed manifest has an invalid ${field} field.`);
    }
    for (const vendorPackage of ABSENT_VENDOR_PACKAGES) {
      if (
        productName === "@habitat-ai/sdk" &&
        (field === "peerDependencies" || field === "peerDependenciesMeta")
      ) {
        expect(isRecord(declarations) ? declarations[vendorPackage] : undefined).toEqual(
          field === "peerDependencies"
            ? vendorPackage === "elysia"
              ? "1.4.34"
              : "4.28.0"
            : { optional: true }
        );
        continue;
      }
      expect(declaredPackages, `${productName} ${field}`).not.toContain(vendorPackage);
    }
  }

  for (const field of PACKAGE_LOAD_PATH_FIELDS) {
    const declarations = manifest[field];
    if (declarations === undefined) continue;
    const loadPathStrings = collectManifestStrings(declarations);
    for (const vendorPackage of ABSENT_VENDOR_PACKAGES) {
      expect(
        loadPathStrings.filter(
          (candidate) =>
            candidate.includes(vendorPackage) &&
            !(
              productName === "@habitat-ai/sdk" &&
              field === "exports" &&
              [
                "./runtime/harnesses/elysia",
                "./dist/runtime/harnesses/elysia.d.ts",
                "./dist/runtime/harnesses/elysia.js",
                "./runtime/harnesses/inngest",
                "./dist/runtime/harnesses/inngest.d.ts",
                "./dist/runtime/harnesses/inngest.js",
              ].includes(candidate)
            )
        ),
        `${productName} ${field}`
      ).toEqual([]);
    }
  }
}

function collectManifestStrings(value: unknown): readonly string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(collectManifestStrings);
  if (!isRecord(value)) return [];
  return Object.entries(value).flatMap(([key, child]) => [key, ...collectManifestStrings(child)]);
}

function publicJavaScriptExportSpecifiers(
  manifest: PackedProductManifest,
  productName: PublicProduct["name"]
): readonly string[] {
  if (!isRecord(manifest.exports)) {
    throw new Error(`${productName} packed manifest has no public exports map.`);
  }

  return Object.entries(manifest.exports)
    .filter(([, target]) => hasJavaScriptExportTarget(target))
    .map(([subpath]) => {
      if (subpath === ".") return productName;
      if (!subpath.startsWith("./") || subpath.includes("*")) {
        throw new Error(`${productName} has an unsupported public JavaScript export: ${subpath}`);
      }
      return `${productName}/${subpath.slice(2)}`;
    });
}

function hasJavaScriptExportTarget(target: unknown): boolean {
  if (typeof target === "string") return /\.[cm]?js$/u.test(target);
  if (Array.isArray(target)) return target.some(hasJavaScriptExportTarget);
  if (isRecord(target)) return Object.values(target).some(hasJavaScriptExportTarget);
  return false;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function resolvePackageIfPresent(
  requireFromConsumer: NodeJS.Require,
  specifier: string
): string | undefined {
  try {
    return requireFromConsumer.resolve(specifier);
  } catch (error) {
    if (isRecord(error) && error.code === "MODULE_NOT_FOUND") return undefined;
    throw error;
  }
}

async function assertColdPublicJavaScriptExport(
  callerRoot: string,
  specifier: string
): Promise<void> {
  const coldEntrypoint = path.join(callerRoot, "cold-public-javascript-export.mjs");
  await writeFile(
    coldEntrypoint,
    [
      'import { createRequire } from "node:module";',
      "const specifier = process.argv[2];",
      'if (specifier === undefined) throw new Error("Missing public export specifier.");',
      "const require = createRequire(import.meta.url);",
      `for (const name of ${JSON.stringify(ABSENT_VENDOR_PACKAGES)}) {`,
      "  try {",
      "    const resolved = require.resolve(name);",
      "    throw new Error(`${name} unexpectedly resolved to ${resolved}`);",
      "  } catch (error) {",
      '    if (error?.code !== "MODULE_NOT_FOUND") throw error;',
      "  }",
      "}",
      "await import(specifier);",
      "console.log(specifier);",
      "",
    ].join("\n"),
    "utf8"
  );

  try {
    const imported = await run("bun", [coldEntrypoint, specifier], {
      cwd: callerRoot,
      timeoutMs: 30_000,
    });
    expect(imported, `${specifier}\n${imported.stderr || imported.stdout}`).toMatchObject({
      exitCode: 0,
      stderr: "",
      stdout: `${specifier}\n`,
    });
  } finally {
    await rm(coldEntrypoint, { force: true });
  }
}

function inspectTypeScriptModuleExports(declarationPath: string): {
  readonly graphFields: readonly string[];
  readonly resultFields: readonly string[];
  readonly resultUniqueSymbolFields: number;
  readonly runtime: readonly string[];
  readonly types: readonly string[];
} {
  const program = ts.createProgram({
    rootNames: [declarationPath],
    options: {
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      skipLibCheck: true,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const sourceFile = program.getSourceFile(declarationPath);
  if (sourceFile === undefined) {
    throw new TypeError(`TypeScript did not load ${declarationPath}.`);
  }
  const checker = program.getTypeChecker();
  const moduleSymbol = checker.getSymbolAtLocation(sourceFile);
  if (moduleSymbol === undefined) {
    throw new TypeError(`TypeScript did not resolve module ${declarationPath}.`);
  }
  const runtime: string[] = [];
  const types: string[] = [];
  const moduleExports = checker.getExportsOfModule(moduleSymbol);

  for (const exportedSymbol of moduleExports) {
    const target =
      (exportedSymbol.flags & ts.SymbolFlags.Alias) === 0
        ? exportedSymbol
        : checker.getAliasedSymbol(exportedSymbol);
    if ((target.flags & ts.SymbolFlags.Value) !== 0) {
      runtime.push(exportedSymbol.name);
    } else if ((target.flags & ts.SymbolFlags.Type) !== 0) {
      types.push(exportedSymbol.name);
    }
  }

  const deriveExport = moduleExports.find((symbol) => symbol.name === "deriveRuntimeArtifacts");
  if (deriveExport === undefined) {
    throw new TypeError("Installed SDK derivation declaration has no derivation operation.");
  }
  const deriveTarget =
    (deriveExport.flags & ts.SymbolFlags.Alias) === 0
      ? deriveExport
      : checker.getAliasedSymbol(deriveExport);
  const deriveDeclaration = deriveTarget.valueDeclaration ?? deriveTarget.declarations?.[0];
  if (deriveDeclaration === undefined) {
    throw new TypeError("Installed SDK derivation operation has no declaration.");
  }
  const signature = checker
    .getTypeOfSymbolAtLocation(deriveTarget, deriveDeclaration)
    .getCallSignatures()[0];
  if (signature === undefined) {
    throw new TypeError("Installed SDK derivation operation has no call signature.");
  }
  const resultType = signature.getReturnType();
  const graphSymbol = resultType.getProperty("graph");
  const graphDeclaration = graphSymbol?.valueDeclaration ?? graphSymbol?.declarations?.[0];
  if (graphSymbol === undefined || graphDeclaration === undefined) {
    throw new TypeError("Installed SDK derivation result has no structural graph contract.");
  }
  const graphType = checker.getTypeOfSymbolAtLocation(graphSymbol, graphDeclaration);
  const resultFields: string[] = [];
  let resultUniqueSymbolFields = 0;
  for (const property of resultType.getProperties()) {
    const declaration = property.valueDeclaration ?? property.declarations?.[0];
    const name =
      declaration !== undefined && ts.isPropertySignature(declaration)
        ? declaration.name
        : undefined;
    if (
      name !== undefined &&
      ts.isComputedPropertyName(name) &&
      (checker.getTypeAtLocation(name.expression).flags & ts.TypeFlags.UniqueESSymbol) !== 0
    ) {
      resultUniqueSymbolFields++;
    } else {
      resultFields.push(property.name);
    }
  }

  return {
    graphFields: graphType
      .getProperties()
      .map(({ name }) => name)
      .sort(),
    resultFields: resultFields.sort(),
    resultUniqueSymbolFields,
    runtime: runtime.sort(),
    types: types.sort(),
  };
}

async function assertInstalledProjectionTypes(callerRoot: string): Promise<void> {
  const file = path.join(callerRoot, "installed-projection-types.ts");
  try {
    // Direct runtime resource or provider imports can mask nonportable telemetry declarations.
    await writeFile(
      file,
      [
        'import { resourceDep } from "@habitat-ai/sdk/service";',
        'import { TelemetryRuntimeResource, defineOpenTelemetryNodeRuntimeProvider } from "@habitat-ai/sdk/telemetry";',
        "export const deps = { telemetry: resourceDep(TelemetryRuntimeResource) };",
        "export const provider = defineOpenTelemetryNodeRuntimeProvider({",
        "  releaseDeadline: () => ({ deadlineMonotonicMilliseconds: 1000 }),",
        "});",
        'import { Type } from "typebox";',
        'import { standard, type TypeBoxStandardSchema } from "@habitat-ai/sdk/service/schema";',
        'import { RuntimeSchema, type RuntimeSchemaContract } from "@habitat-ai/sdk/runtime/schema";',
        "const field = Type.String();",
        "standard(field) satisfies TypeBoxStandardSchema<typeof field>;",
        "RuntimeSchema.fromTypeBox(field) satisfies RuntimeSchemaContract<string>;",
        "// @ts-expect-error Only runtime/schema exposes the runtime adapter.",
        'import { RuntimeSchema as ServiceRuntimeSchema } from "@habitat-ai/sdk/service/schema";',
        "// @ts-expect-error The runtime contract also stays on runtime/schema.",
        'import type { RuntimeSchemaContract as ServiceRuntimeContract } from "@habitat-ai/sdk/service/schema";',
        'import { defineAgentToolPlugin } from "@habitat-ai/sdk/plugins/agent";',
        'import { defineTool, type ToolDescriptor } from "@habitat-ai/sdk/plugins/agent/effect";',
        'import { toolSchema } from "@habitat-ai/sdk/plugins/agent/schema";',
        'import { defineDesktopBackgroundPlugin } from "@habitat-ai/sdk/plugins/desktop";',
        'import { defineDesktopBackground, type DesktopBackgroundDescriptor } from "@habitat-ai/sdk/plugins/desktop/effect";',
        'import type { HarnessDescriptor, HarnessMountInput, NativeHarnessHandle, RuntimeLaunchIdentity, ProcessRuntimeAccess, AppRole } from "@habitat-ai/sdk/runtime/harnesses";',
        'import { createElysiaHarness } from "@habitat-ai/sdk/runtime/harnesses/elysia";',
        'import type { ElysiaHarnessConfig, ElysiaRoutePayload, ServerMountRecord } from "@habitat-ai/sdk/runtime/harnesses/elysia";',
        'const nativeConfig: ElysiaHarnessConfig = { id: "installed", hostname: "127.0.0.1", port: 0, publicDocument: { path: "/openapi.json", info: { title: "Installed", version: "1" } } };',
        "const nativeDescriptor: HarnessDescriptor<ServerMountRecord> = createElysiaHarness(nativeConfig);",
        'createElysiaHarness({ ...nativeConfig, webSocket: { origin: "https://example.com", maxInFlight: 2 } });',
        'createElysiaHarness({ ...nativeConfig, publicDocument: false, admitHttp: (request, signal) => request.method === "GET" && !signal.aborted ? true : new Response(null, { status: 403 }), webSocket: { origin: "listener", maxPayloadLength: 2048, maxReplyBytes: 4096 } });',
        'const nativePayload: Equal<ServerMountRecord["payload"], ElysiaRoutePayload> = true;',
        "void [nativeDescriptor, nativePayload];",
        'import type { RuntimeLaunchIdentity as AppIdentity } from "@habitat-ai/sdk/app";',
        'import { isStartAppAbort, startApp, type NativeIntegration, type StartedProcess, type StartAppOptions } from "@habitat-ai/sdk/app";',
        'import { providerFx, type ProviderFx } from "@habitat-ai/sdk/runtime/providers/effect";',
        'import type { AgentToolMountRecord, NativeIntegrationHarness } from "@habitat-ai/sdk/runtime/harnesses";',
        'import type { RuntimeCatalog, RuntimeTelemetry, RuntimeDiagnostic } from "@habitat-ai/sdk/runtime/observation";',
        "// @ts-expect-error Observation construction remains private terminal composition.",
        'import { createRuntimeObservation } from "@habitat-ai/sdk/runtime/observation";',
        "// @ts-expect-error StartedHarness is private mounting state, never a companion contract.",
        'import type { StartedHarness } from "@habitat-ai/sdk/runtime/harnesses";',
        'const tool = defineTool({ id: "installed", description: "Typed installed tool", input: toolSchema.object({ id: toolSchema.string() }), effect: function* (context) {',
        "  const id: string = context.input.id;",
        "  // @ts-expect-error Unannotated context grants no undeclared clients.",
        "  context.clients.notDeclared;",
        "  return id;",
        "} });",
        'const background = defineDesktopBackground({ id: "installed", cadence: "60 seconds", effect: function* () { return 1; } });',
        'defineAgentToolPlugin.factory()({ capability: "installed", services: {}, tools: [tool] });',
        'defineDesktopBackgroundPlugin.factory()({ capability: "installed", services: {}, backgrounds: [background] });',
        'defineAgentToolPlugin.factory()({ capability: "inline", services: {}, tools: [defineTool({ id: "inline", description: "Inline", input: toolSchema.object({ id: toolSchema.string() }), effect: function* (context) { const id: string = context.input.id; return id; } })] });',
        'defineDesktopBackgroundPlugin.factory()({ capability: "inline", services: {}, backgrounds: [defineDesktopBackground({ id: "inline", cadence: "1 seconds", effect: function* (context) { void context.resources; return 1; } })] });',
        "type ToolChannels<T> = T extends ToolDescriptor<infer I, infer A, infer E, infer R, infer _C> ? [I, A, E, R] : never;",
        "type BackgroundChannels<T> = T extends DesktopBackgroundDescriptor<infer A, infer E, infer R, infer _C> ? [A, E, R] : never;",
        "type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;",
        "const toolTypes: Equal<ToolChannels<typeof tool>, [{ id: string }, string, never, never]> = true;",
        "const backgroundTypes: Equal<BackgroundChannels<typeof background>, [number, never, never]> = true;",
        "const harnessIdentity: Equal<RuntimeLaunchIdentity, AppIdentity> = true;",
        "const harnessAccess: Equal<HarnessMountInput['processAccess'], ProcessRuntimeAccess> = true;",
        "const harnessRoles: Equal<HarnessMountInput['roles'], readonly AppRole[]> = true;",
        "const observationPhase: Equal<RuntimeDiagnostic['phase'], 'definition' | 'selection' | 'derivation' | 'compilation' | 'provisioning' | 'mounting' | 'observation'> = true;",
        "const observationRoles: Equal<RuntimeCatalog['roles'], readonly AppRole[]> = true;",
        "const startResult: Equal<Awaited<ReturnType<typeof startApp>>, StartedProcess> = true;",
        "const startOptions: Equal<Parameters<typeof startApp>[1], StartAppOptions> = true;",
        "const startSignal: Equal<StartAppOptions['signal'], AbortSignal | undefined> = true;",
        "declare const failure: unknown;",
        "if (isStartAppAbort(failure)) {",
        '  const code: "HABITAT_START_ABORTED" = failure.code;',
        "  const other: boolean = failure.additionalFailure;",
        "  // @ts-expect-error The owner cannot change the outcome.",
        "  failure.additionalFailure = false;",
        "  void [code, other];",
        "}",
        "const read = providerFx.tryPromise({",
        "  try: async signal => {",
        "    const native: Equal<typeof signal, AbortSignal> = true;",
        "    return native ? 1 : 0;",
        "  },",
        "  catch: () => 'offline' as const,",
        "});",
        "const typedRead: ProviderFx<number, 'offline'> = read;",
        "// @ts-expect-error The read can fail.",
        "const infallibleRead: ProviderFx<number> = read;",
        "void [startSignal, typedRead, infallibleRead];",
        'const publicProcess: Equal<keyof StartedProcess, "identity" | "roles" | "stop" | "health" | "finalization" | "catalog" | "telemetry"> = true;',
        'const native: NativeIntegrationHarness<AgentToolMountRecord> = { id: "installed", roles: ["agent"], surfaces: ["agent/tools"], async mount(input) { const call: Promise<unknown> = input.mountReadyPayloads[0].payload[0].invoke({}); void call; return { stop: async () => {} }; } };',
        'const registration: NativeIntegration = { surface: "agent/tools", harness: native };',
        'const narrow: HarnessDescriptor<AgentToolMountRecord & { privateExtra: true }> = { id: "narrow", roles: ["agent"], surfaces: ["agent/tools"], async mount() { return { stop: async () => {} }; } };',
        "// @ts-expect-error A narrower consumer cannot exploit method bivariance in the registration.",
        'const rejected: NativeIntegration = { surface: "agent/tools", harness: narrow };',
        "void [startResult, startOptions, publicProcess, registration, rejected];",
        "async function trace<T>(telemetry: RuntimeTelemetry, run: () => Promise<T>): Promise<T> { return telemetry.span({ name: 'installed', phase: 'observation', boundary: 'sdk' }, run); }",
        "const companion: HarnessDescriptor<{ invoke(): Promise<string> }> = {",
        '  id: "installed-companion", roles: ["server"], surfaces: ["internal"],',
        "  async mount(input) {",
        "    const identity: AppIdentity = input.launchIdentity;",
        "    const invoke: () => Promise<string> = input.mountReadyPayloads[0].invoke;",
        "    let stopped: Promise<void> | undefined;",
        "    const handle: NativeHarnessHandle = { stop: () => stopped ??= Promise.resolve(), readiness: async () => ({ launchIdentity: identity, harnessId: 'installed-companion', kind: 'readiness', status: 'not-applicable', findings: [] }) };",
        "    void invoke; return handle;",
        "  },",
        "};",
        "void [toolTypes, backgroundTypes, harnessIdentity, harnessAccess, harnessRoles, observationPhase, observationRoles, trace, companion];",
      ].join("\n")
    );
    const program = ts.createProgram({
      rootNames: [file],
      options: {
        module: ts.ModuleKind.NodeNext,
        moduleResolution: ts.ModuleResolutionKind.NodeNext,
        target: ts.ScriptTarget.ES2022,
        strict: true,
        skipLibCheck: true,
        declaration: true,
        emitDeclarationOnly: true,
      },
    });
    const diagnostics = ts
      .getPreEmitDiagnostics(program)
      .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"));
    expect(diagnostics).toEqual([]);
    let declarations = "";
    const emitted = program.emit(undefined, (_path, text) => {
      declarations += text;
    });
    expect(emitted.emitSkipped).toBe(false);
    expect(emitted.diagnostics).toEqual([]);
    const source = ts.createSourceFile("consumer.d.ts", declarations, ts.ScriptTarget.ES2022);
    const imports = new Map<string, Set<string>>();
    for (const statement of source.statements.filter(ts.isVariableStatement)) {
      for (const binding of statement.declarationList.declarations) {
        const { importedFiles } = ts.preProcessFile(binding.getText(source));
        imports.set(
          binding.name.getText(source),
          new Set(importedFiles.map((ref) => ref.fileName))
        );
      }
    }
    const resources = ["@habitat-ai/sdk/runtime/resources", "@habitat-ai/sdk/telemetry"];
    expect(imports.get("deps")).toEqual(new Set([...resources, "@habitat-ai/sdk/service"]));
    expect(imports.get("provider")).toEqual(
      new Set([...resources, "@habitat-ai/sdk/runtime/providers"])
    );
  } finally {
    await rm(file, { force: true });
  }
}

async function assertInstalledOptionalHostIsolation(callerRoot: string): Promise<void> {
  const file = path.join(callerRoot, "installed-optional-host-isolation.ts");
  try {
    await writeFile(
      file,
      [
        'import { defineApp, startApp, type NativeIntegration } from "@habitat-ai/sdk/app";',
        'import { defineService } from "@habitat-ai/sdk/service";',
        'import { defineServerApiPlugin, defineServerInternalPlugin, useWorkflowDispatcher, type ServerPluginContext, type WorkflowAdmissionDefinition, type WorkflowAdmissionPayload, type WorkflowDispatcher, type WorkflowDispatcherTarget, type WorkflowDispatchOptions, type WorkflowDispatchResult, type WorkflowEventSender, type WorkflowDispatcherClientRequirement, type WorkflowDispatchers, type WorkflowDispatcherUse, type WorkflowDispatcherUses } from "@habitat-ai/sdk/plugins/server";',
        'import { defineRuntimeResource, requireResource } from "@habitat-ai/sdk/runtime/resources";',
        'import { defineWebAppPlugin, type WebAppPluginDefinition, type WebRouteProjection } from "@habitat-ai/sdk/plugins/web";',
        'import { defineWebEffect, type WebEffectDescriptor, type WebEffectExecutionContext } from "@habitat-ai/sdk/plugins/web/effect";',
        'import { createBunWebHarness, type BunWebHarnessConfig, type WebHostPayload } from "@habitat-ai/sdk/runtime/harnesses/web";',
        'import { withOpenAiMcpProxy } from "@habitat-ai/sdk/testing/mcp";',
        "export const checkProxy = (executable: string, endpoint: URL): Promise<string> => withOpenAiMcpProxy({ executable, endpoint }, async (remote, pid) => remote.href + pid.toFixed());",
        'import { createMcpHarness, type McpHarnessConfig, type McpMountPayload, type McpMountRecord } from "@habitat-ai/sdk/runtime/harnesses/mcp";',
        'import { Context, Effect } from "effect";',
        'import { deriveRuntimeArtifacts } from "@habitat-ai/sdk/runtime/derivation";',
        'import type { HarnessDescriptor } from "@habitat-ai/sdk/runtime/harnesses";',
        'import type { RuntimeCatalog } from "@habitat-ai/sdk/runtime/observation";',
        'export const makeApi = defineServerApiPlugin.factory()({ capability: "calendar", services: {}, routeBase: "/api", api: () => ({}) });',
        "export const publicApi = defineServerApiPlugin.factory()({",
        '  capability: "inbox", services: {}, routeBase: "/api", api: () => ({}),',
        "  webSocket: {",
        '    path: "/live",',
        '    admit: request => request.headers.has("cookie") ? { caller: { id: "actor" }, handoff: "verified" } : new Response(null, { status: 401 }),',
        '    open: ({ caller, signal, handoff }) => Effect.succeed({ owner: caller.id, live: !signal.aborted && handoff === "verified" }),',
        "    canSend: connection => connection.live,",
        "    router: rpc => ({",
        "      who: rpc.handler(({ context, signal }) => {",
        "        const id: string = context.connection.owner;",
        "        const live: boolean = context.connection.live;",
        "        // @ts-expect-error Only connection setup receives private admission evidence.",
        "        void context.handoff;",
        "        // @ts-expect-error Only fields returned by open exist on the connection.",
        "        void context.connection.withdraw;",
        "        // @ts-expect-error Withdrawal belongs to the connection owner.",
        "        void context.withdraw;",
        "        const cancel: AbortSignal | undefined = signal;",
        "        // @ts-expect-error An upgrade request must not leak into an invocation.",
        "        void context.request;",
        "        // @ts-expect-error Caller data comes from admission.",
        '        context.caller.id = "other";',
        "        void cancel;",
        "        return live ? id : context.caller.id;",
        "      }),",
        "    }),",
        "  },",
        "})();",
        'type SocketClient = import("@orpc/server").RouterClient<ReturnType<typeof publicApi.webSocket.router>>;',
        "declare const socketClient: SocketClient;",
        "const socketResult: Promise<string> = socketClient.who();",
        "// @ts-expect-error Only the explicit socket router is callable.",
        "socketClient.unknown();",
        "void socketResult;",
        "export const makeInternal = defineServerInternalPlugin.factory<{ status: number }>()(({ status }) => ({",
        '  capability: "records", services: {}, routeBase: "/rpc", internal: () => ({}),',
        "  errorStatuses: { UPSTREAM_UNAVAILABLE: status },",
        "}));",
        'const rpcId: "server.internal.records" = makeInternal({ status: 502 }).id;',
        "// @ts-expect-error The configured server plugin still requires its options.",
        "makeInternal();",
        "void rpcId;",
        'type AsyncRegistration = Extract<NativeIntegration, { surface: "async/workflow" | "async/schedule" | "async/consumer" }>;',
        "declare const registration: AsyncRegistration;",
        "declare const descriptor: HarnessDescriptor;",
        "declare const catalog: RuntimeCatalog;",
        "export type AdmissionIsolation = readonly [ServerPluginContext<{}, WorkflowDispatcherUses>, WorkflowAdmissionPayload<WorkflowAdmissionDefinition>, WorkflowDispatcher, WorkflowDispatcherTarget, WorkflowDispatchOptions, WorkflowDispatchResult, WorkflowEventSender, WorkflowDispatcherClientRequirement, WorkflowDispatchers<WorkflowDispatcherUses>, WorkflowDispatcherUse];",
        'const webResource = defineRuntimeResource<"installed.web", { readonly title: string }>({ id: "installed.web", title: "Web", purpose: "Installed declaration proof" });',
        'const webRequirement = requireResource({ resource: webResource, reason: "Render response" });',
        "interface WebDependency { readonly suffix: string }",
        'const WebDependency = Context.Service<WebDependency>("installed-web-dependency");',
        'const webFailure = { _tag: "InstalledWebFailure" as const };',
        'class InstalledResponse extends Response { readonly variant = "installed" as const; }',
        "const webEffect = defineWebEffect({ *effect(context) {",
        "  const request: Request = context.input;",
        "  const resource: { readonly title: string } = context.context.resources.get(webRequirement);",
        "  const dependency = yield* Effect.service(WebDependency);",
        "  const title = yield* Effect.try({ try: () => resource.title, catch: () => webFailure });",
        '  yield* context.telemetry.event("installed.web");',
        "  void context.execution.executionId;",
        "  // @ts-expect-error Web authors receive no undeclared service clients.",
        "  context.context.clients;",
        "  // @ts-expect-error Native Request has one location, input.",
        "  context.request;",
        "  return new InstalledResponse(`${request.method}:${title}:${dependency.suffix}`);",
        "} });",
        "const nativeWebEffect = defineWebEffect({ effect: () => Effect.succeed(new InstalledResponse()) });",
        'const webLoader = async () => ({ default: "native-module" as const });',
        'const webPlugin = defineWebAppPlugin.factory()({ capability: "installed-web", routes: [{ id: "page", path: "/", module: webLoader }, { id: "response", path: "/response", effect: webEffect }], resourceRequirements: [webRequirement] })();',
        'const webConfig: BunWebHarnessConfig = { id: "installed-web", hostname: "127.0.0.1", port: 0 };',
        "const webHarness = createBunWebHarness(webConfig);",
        'const webRegistration: NativeIntegration = { surface: "web/app", harness: webHarness };',
        "type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;",
        "type WebChannels<T> = T extends WebEffectDescriptor<infer A, infer E, infer R> ? [A, E, R] : never;",
        "const webChannels: Equal<WebChannels<typeof webEffect>, [InstalledResponse, typeof webFailure, WebDependency]> = true;",
        "const nativeWebChannels: Equal<WebChannels<typeof nativeWebEffect>, [InstalledResponse, never, never]> = true;",
        "const webContext: Equal<keyof WebEffectExecutionContext, 'input' | 'context' | 'execution' | 'telemetry'> = true;",
        'const webPayload: Equal<Parameters<typeof webHarness.mount>[0]["mountReadyPayloads"][number]["payload"], WebHostPayload> = true;',
        'const webLoaderIdentity: Equal<(typeof webPlugin.routes)[0]["module"], typeof webLoader> = true;',
        'const webEffectIdentity: Equal<(typeof webPlugin.routes)[1]["effect"], typeof webEffect> = true;',
        'const webRouteUnion: Equal<WebAppPluginDefinition["routes"][number] extends never ? true : false, false> = true;',
        'const moduleRoute: WebRouteProjection<Awaited<ReturnType<typeof webLoader>>> = { id: "page", path: "/", module: webLoader };',
        "// @ts-expect-error Raw promises are not cold web Effect programs.",
        "defineWebEffect({ effect: async () => new Response() });",
        "// @ts-expect-error Web Effects must produce native Response values.",
        'defineWebEffect({ effect: () => Effect.succeed("not-a-response") });',
        "// @ts-expect-error A route cannot admit both contribution arms.",
        'defineWebAppPlugin.factory()({ capability: "both", routes: [{ id: "both", path: "/", module: webLoader, effect: webEffect }] });',
        "// @ts-expect-error A route must admit one contribution arm.",
        'defineWebAppPlugin.factory()({ capability: "neither", routes: [{ id: "neither", path: "/" }] });',
        "// @ts-expect-error Native functions do not replace web Effect descriptors.",
        'defineWebAppPlugin.factory()({ capability: "callback", routes: [{ id: "callback", path: "/", effect: () => Promise.resolve(new Response()) }] });',
        "// @ts-expect-error Web resource requirements do not admit direct service bindings.",
        'defineWebAppPlugin.factory()({ capability: "services", routes: [], services: {} });',
        "// @ts-expect-error Web harnesses cannot register for another native lane.",
        'const wrongWebRegistration: NativeIntegration = { surface: "server/api", harness: webHarness };',
        "// @ts-expect-error Frozen route membership is immutable.",
        'webPlugin.routes[1].id = "changed";',
        "// @ts-expect-error This strict consumer has no optional Bun ambient typing peer.",
        "Bun.serve;",
        "void [webRegistration, webChannels, nativeWebChannels, webContext, webPayload, webLoaderIdentity, webEffectIdentity, webRouteUnion, moduleRoute, wrongWebRegistration];",
        'import { defineServerMcpPlugin, mcpHttpCaller } from "@habitat-ai/sdk/plugins/server/mcp";',
        'import { Layer } from "effect";',
        'export class Caller extends Context.Service<Caller, { readonly actor: string }>()("test/Caller") {}',
        'class Other extends Context.Service<Other, { readonly actor: string }>()("test/Other") {}',
        "export const http = mcpHttpCaller(Caller);",
        'type Admit = Extract<McpHarnessConfig["transport"], { kind: "http" }>["admit"];',
        'export const admit = http.admit(async (request, signal) => signal.aborted || !request.headers.has("authorization") ? new Response(null, { status: 401 }) : Caller.context({ actor: "verified" }));',
        "const protectedRoute: Admit = admit;",
        "const publicRoute: Admit = () => true;",
        "// @ts-expect-error A verifier must return the selected service key.",
        'http.admit(() => Other.context({ actor: "unrelated" }));',
        "// @ts-expect-error A bare success cannot supply the selected caller.",
        "http.admit(() => true);",
        'export const catalogue = defineServerMcpPlugin({ capability: "installed", instance: "reader", services: {}, register: () => Layer.empty });',
        'const mcpId: "server.mcp.installed" = catalogue.id;',
        'const mcpInstance: "reader" | undefined = catalogue.instance;',
        "void [mcpId, mcpInstance, protectedRoute, publicRoute];",
        "export type McpCompanion = readonly [typeof createMcpHarness, McpHarnessConfig, McpMountPayload, McpMountRecord];",
        "void useWorkflowDispatcher;",
        "void [defineApp, startApp, defineService, defineRuntimeResource, deriveRuntimeArtifacts, registration, descriptor, catalog];",
      ].join("\n")
    );
    const program = ts.createProgram({
      rootNames: [file],
      options: {
        module: ts.ModuleKind.NodeNext,
        moduleResolution: ts.ModuleResolutionKind.NodeNext,
        target: ts.ScriptTarget.ES2022,
        strict: true,
        skipLibCheck: false,
        types: ["node"],
        lib: ["lib.es2022.d.ts", "lib.dom.d.ts"],
        declaration: true,
        emitDeclarationOnly: true,
      },
    });
    const diagnostics = ts
      .getPreEmitDiagnostics(program)
      .map(
        (diagnostic) =>
          `${diagnostic.file?.fileName ?? ""}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")}`
      );
    expect(diagnostics).toEqual([]);
    let declarations = "";
    const emitted = program.emit(undefined, (_name, contents) => {
      declarations += contents;
    });
    expect(emitted.emitSkipped).toBe(false);
    expect(emitted.diagnostics).toEqual([]);
    expect(declarations).toContain("@habitat-ai/sdk/plugins/server/mcp");
    expect(declarations).toContain('import("@habitat-ai/sdk/plugins/server").PluginFactory');
    expect(declarations).not.toMatch(/node_modules|@habitat-ai\/sdk\/dist/);
    expect(
      program
        .getSourceFiles()
        .map(({ fileName }) => fileName.replaceAll(path.sep, "/"))
        .filter((fileName) =>
          /\/node_modules\/(?:elysia|inngest|bun-types|@types\/bun)(?:\/|$)/.test(fileName)
        )
    ).toEqual([]);
  } finally {
    await rm(file, { force: true });
  }
}

async function assertInstalledRuntimeDerivation(callerRoot: string): Promise<void> {
  const entrypointPath = path.join(callerRoot, "cold-installed-runtime-derivation.mjs");

  try {
    await writeFile(
      entrypointPath,
      [
        'import { defineApp, defineEntrypoint, defineProcessCatalog } from "@habitat-ai/sdk/app";',
        'import { Effect } from "@habitat-ai/sdk/effect";',
        'import { defineAsyncWorkflowPlugin, defineWorkflow } from "@habitat-ai/sdk/plugins/async";',
        'import { defineAsyncStepEffect } from "@habitat-ai/sdk/plugins/async/effect";',
        'import { defineWebAppPlugin } from "@habitat-ai/sdk/plugins/web";',
        'import { deriveRuntimeArtifacts, decodePortableRuntimePlanArtifact } from "@habitat-ai/sdk/runtime/derivation";',
        'import { defineRuntimeProfile } from "@habitat-ai/sdk/runtime/profiles";',
        'import { RuntimeSchema } from "@habitat-ai/sdk/runtime/schema";',
        'import { Type } from "typebox";',
        "let effectCalls = 0;",
        "let loaderCalls = 0;",
        "const authoredStep = defineAsyncStepEffect({",
        '  id: "deliver",',
        "  policy: {},",
        "  effect: () => {",
        "    effectCalls += 1;",
        '    return Effect.succeed("delivered");',
        "  },",
        "});",
        "const workflow = defineWorkflow({",
        '  id: "delivery",',
        '  eventName: "delivery/requested",',
        "  inputSchema: RuntimeSchema.fromTypeBox(Type.Object({ id: Type.String() })),",
        "  steps: [authoredStep],",
        "  run: () => undefined,",
        "});",
        "const asyncPlugin = defineAsyncWorkflowPlugin.factory()({",
        '  capability: "delivery",',
        "  services: {},",
        "  workflows: [workflow],",
        "})();",
        "const loadRouteModule = async () => {",
        "  loaderCalls += 1;",
        '  return { page: "delivery" };',
        "};",
        "const webPlugin = defineWebAppPlugin.factory()({",
        '  capability: "delivery",',
        "  routes: [",
        '    { id: "delivery.index", path: "/delivery", module: loadRouteModule },',
        "  ],",
        "})();",
        'const app = defineApp({ id: "installed-candidate", plugins: [asyncPlugin, webPlugin] });',
        "const process = defineProcessCatalog({",
        '  application: { id: "application", roles: ["async", "web"] },',
        "}).application;",
        'const profile = defineRuntimeProfile({ id: "installed", providers: [] });',
        "const entrypoint = defineEntrypoint({",
        '  id: "installed",',
        "  app,",
        "  profile,",
        "  process,",
        "  identity: {",
        '    app: "installed-candidate",',
        '    process: "application",',
        '    entrypoint: "installed",',
        '    deployment: "acceptance",',
        '    source: "installed-package",',
        "  },",
        "});",
        'const result = deriveRuntimeArtifacts({ entrypoint, profileId: "installed" });',
        "const executionEntries = result.executionDescriptorTable.entries();",
        "const webEntries = result.webRouteModuleTable.entries();",
        "const decoded = decodePortableRuntimePlanArtifact(result.portableArtifact);",
        "let surplusRejected = false;",
        "try {",
        "  decodePortableRuntimePlanArtifact({ ...result.portableArtifact, surplus: true });",
        "} catch (error) {",
        "  surplusRejected = error instanceof TypeError;",
        "}",
        "console.log(JSON.stringify({",
        "  artifactJson: JSON.stringify(result.portableArtifact),",
        "  artifactIdPattern: /^sha256:[0-9a-f]{64}$/.test(result.portableArtifact.artifactId),",
        "  artifactKeys: Object.keys(result.portableArtifact).sort(),",
        "  decodedEqual: JSON.stringify(decoded) === JSON.stringify(result.portableArtifact),",
        "  effectCalls,",
        "  executionBoundary: executionEntries[0]?.[0].boundary,",
        "  executionCount: executionEntries.length,",
        "  executionIdentity: result.executionDescriptorTable.get(executionEntries[0][0]) === executionEntries[0][1],",
        "  graphTopologyIdentity: result.graph.topology === result.topology,",
        "  loaderCalls,",
        "  resultKeys: Object.keys(result).sort(),",
        "  surplusRejected,",
        "  webCount: webEntries.length,",
        "  webLoaderIdentity: result.webRouteModuleTable.get(webEntries[0].ref) === loadRouteModule,",
        "}));",
      ].join("\n"),
      "utf8"
    );
    const firstDerived = await run("bun", [entrypointPath], {
      cwd: callerRoot,
      timeoutMs: 30_000,
    });
    const secondDerived = await run("bun", [entrypointPath], {
      cwd: callerRoot,
      timeoutMs: 30_000,
    });
    expect(firstDerived, firstDerived.stderr || firstDerived.stdout).toMatchObject({
      exitCode: 0,
      stderr: "",
    });
    expect(secondDerived, secondDerived.stderr || secondDerived.stdout).toMatchObject({
      exitCode: 0,
      stderr: "",
    });
    const firstOutput = JSON.parse(firstDerived.stdout) as Record<string, unknown>;
    const secondOutput = JSON.parse(secondDerived.stdout) as Record<string, unknown>;
    expect(secondOutput.artifactJson).toBe(firstOutput.artifactJson);
    const { artifactJson, ...summary } = firstOutput;
    expect(typeof artifactJson).toBe("string");
    expect(summary).toEqual({
      artifactIdPattern: true,
      artifactKeys: [
        "artifactId",
        "executionDescriptorRefs",
        "identity",
        "kind",
        "profileId",
        "roles",
        "surfaces",
      ],
      decodedEqual: true,
      effectCalls: 0,
      executionBoundary: "plugin.async-step",
      executionCount: 1,
      executionIdentity: true,
      graphTopologyIdentity: true,
      loaderCalls: 0,
      resultKeys: [
        "cliCommandSources",
        "executionDescriptorTable",
        "graph",
        "portableArtifact",
        "topology",
        "webRouteModuleTable",
      ],
      surplusRejected: true,
      webCount: 1,
      webLoaderIdentity: true,
    });
  } finally {
    await rm(entrypointPath, { force: true });
  }
}

async function assertInstalledRuntimeStart(callerRoot: string): Promise<void> {
  const entrypointPath = path.join(callerRoot, "installed-runtime-start.mjs");
  try {
    await writeFile(
      entrypointPath,
      [
        'import assert from "node:assert/strict";',
        'import { openSync, closeSync, fstatSync, unlinkSync } from "node:fs";',
        'import { join } from "node:path";',
        'import { defineApp, defineEntrypoint, defineProcessCatalog, isStartAppAbort, startApp } from "@habitat-ai/sdk/app";',
        'import { Effect } from "@habitat-ai/sdk/effect";',
        'import { defineAgentToolPlugin } from "@habitat-ai/sdk/plugins/agent";',
        'import { defineTool } from "@habitat-ai/sdk/plugins/agent/effect";',
        'import { toolSchema } from "@habitat-ai/sdk/plugins/agent/schema";',
        'import { defineRuntimeProfile, providerSelection } from "@habitat-ai/sdk/runtime/profiles";',
        'import { defineRuntimeProvider } from "@habitat-ai/sdk/runtime/providers";',
        'import { providerFx } from "@habitat-ai/sdk/runtime/providers/effect";',
        'import { defineRuntimeResource, requireResource } from "@habitat-ai/sdk/runtime/resources";',
        'const resource = defineRuntimeResource({ id: "installed.lease", title: "Lease", purpose: "Real installed startup" });',
        'const required = requireResource({ resource, reason: "Real file lease" });',
        "let acquired = 0; let released = 0; const paths = []; const tools = []; const started = [];",
        'const provider = defineRuntimeProvider({ id: "installed.provider", title: "Provider", provides: resource, requires: [], build: () => providerFx.acquireRelease({',
        '  acquire: providerFx.tryPromise({ try: () => { const file = join(process.cwd(), `start-lease-${++acquired}`); paths.push(file); return openSync(file, "wx"); }, catch: () => ({ _tag: "AcquireFailure" }) }),',
        "  release: (fd) => Effect.gen(function* () { closeSync(fd); released++; }),",
        "}) });",
        "let calls = 0;",
        'const tool = defineTool({ id: "read", description: "Read actual lease", input: toolSchema.object({}), effect: function* (context) { calls++; return fstatSync(context.resources.get(required)).isFile(); } });',
        'const plugin = defineAgentToolPlugin.factory()({ capability: "installed", services: {}, resourceRequirements: [required], tools: [tool] })();',
        'const app = defineApp({ id: "installed.app", plugins: [plugin] });',
        'const profile = defineRuntimeProfile({ id: "test", providers: [providerSelection({ resource, provider })], harnesses: ["installed.host"] });',
        'const selected = defineProcessCatalog({ main: { id: "main", roles: ["agent"] } }).main;',
        'const entrypoint = defineEntrypoint({ id: "installed", app, profile, process: selected, identity: { app: app.id, process: selected.id, entrypoint: "installed", deployment: "test", source: "installed-sdk" } });',
        'const harness = { id: "installed.host", roles: ["agent"], surfaces: ["agent/tools"], async mount(input) { tools.push(input.mountReadyPayloads[0].payload[0]); let stop; return { stop: () => stop ??= Promise.resolve(), readiness: async () => ({ launchIdentity: input.launchIdentity, harnessId: "installed.host", kind: "readiness", status: "passing", findings: [] }) }; } };',
        'const options = { sources: { appRoot: process.cwd() }, integrations: [{ surface: "agent/tools", harness }], finalization: { policy: "waitForNativeStop", deadlineMs: 1000 } };',
        "try {",
        "  started.push(await startApp(entrypoint, options));",
        "  const reason = new Error('private owner reason');",
        "  assert(!isStartAppAbort(Object.assign(reason, { name: 'AbortError', code: 'HABITAT_START_ABORTED' })));",
        "  await assert.rejects(startApp(entrypoint, { ...options, signal: AbortSignal.abort(reason) }),",
        "    error => isStartAppAbort(error) && error.additionalFailure === false && error.cause === undefined);",
        "  assert.equal(acquired, 1);",
        "  started.push(await startApp(entrypoint, options));",
        "  const first = started[0].stop(); const shared = started[0].stop() === first; await first;",
        "  const closed = await tools[0].invoke({}).then(() => false, () => true);",
        '  const parentSpan = { traceId: "1".repeat(32), spanId: "2".repeat(16), sampled: false };',
        "  const extended = { ...parentSpan, traceFlags: 0 };",
        "  await assert.rejects(tools[1].invoke({}, { parentSpan: extended }), {",
        '    name: "TypeError", message: "Execution received an invalid native trace parent.",',
        "  });",
        "  assert.equal(calls, 0);",
        "  const sibling = await tools[1].invoke({}, { parentSpan });",
        "  assert.equal(calls, 1);",
        "  const releasedBeforeSibling = released;",
        '  const health = await started[1].health("readiness");',
        "  await started[1].stop();",
        "  console.log(JSON.stringify({ acquired, released, releasedBeforeSibling, shared, closed, sibling, identity: started[1].identity === entrypoint.identity, health: health.status, finalization: started[1].finalization().state, publicKeys: Object.keys(started[1]).sort(), resources: started[1].catalog().resources.length }));",
        "} finally { for (const runtime of started) await runtime.stop(); for (const file of paths) unlinkSync(file); }",
      ].join("\n")
    );
    const result = await run("node", [entrypointPath], { cwd: callerRoot, timeoutMs: 30_000 });
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(JSON.parse(result.stdout)).toEqual({
      acquired: 2,
      released: 2,
      releasedBeforeSibling: 1,
      shared: true,
      closed: true,
      sibling: true,
      identity: true,
      health: "passing",
      finalization: "settled",
      resources: 1,
      publicKeys: ["catalog", "finalization", "health", "identity", "roles", "stop", "telemetry"],
    });
  } finally {
    await rm(entrypointPath, { force: true });
  }
}

async function assertInstalledProviderAuthoring(callerRoot: string): Promise<void> {
  const entrypointPath = path.join(callerRoot, "cold-installed-provider-authoring.mjs");

  try {
    await writeFile(
      entrypointPath,
      [
        'const sdk = await import("@habitat-ai/sdk");',
        'const providers = await import("@habitat-ai/sdk/runtime/providers");',
        'const providerEffect = await import("@habitat-ai/sdk/runtime/providers/effect");',
        'const resources = await import("@habitat-ai/sdk/runtime/resources");',
        'const providersAgain = await import("@habitat-ai/sdk/runtime/providers");',
        'const providerEffectAgain = await import("@habitat-ai/sdk/runtime/providers/effect");',
        "let acquireCalls = 0;",
        "let buildCalls = 0;",
        "let releaseCalls = 0;",
        "const resource = resources.defineRuntimeResource({",
        '  id: "installed.provider",',
        '  title: "Installed provider",',
        '  purpose: "Prove cold installed provider authoring.",',
        "});",
        "const build = () => {",
        "  buildCalls += 1;",
        "  return providerEffect.providerFx.acquireRelease({",
        "    acquire: providerEffect.providerFx.tryPromise({",
        "      try: () => {",
        "        acquireCalls += 1;",
        "        return { ready: true };",
        "      },",
        '      catch: () => ({ _tag: "InstalledAcquireFailure" }),',
        "    }),",
        "    release: () => {",
        "      releaseCalls += 1;",
        "      return providerEffect.providerFx.succeed(undefined);",
        "    },",
        "  });",
        "};",
        "const provider = providers.defineRuntimeProvider({",
        '  id: "installed.provider",',
        '  title: "Installed provider",',
        "  provides: resource,",
        "  requires: [],",
        "  build,",
        "});",
        "const forbiddenNames = [",
        '  "Effect",',
        '  "Exit",',
        '  "Layer",',
        '  "ManagedRuntime",',
        '  "ProviderScope",',
        '  "Scope",',
        '  "acquireRelease",',
        '  "readProviderEffectPlan",',
        '  "runPromise",',
        '  "runPromiseExit",',
        "];",
        "console.log(JSON.stringify({",
        "  callbackCalls: { acquireCalls, buildCalls, releaseCalls },",
        "  excludedProviderEffectNames: forbiddenNames.filter((name) => Object.hasOwn(providerEffect, name)),",
        "  excludedProviderNames: forbiddenNames.filter((name) => Object.hasOwn(providers, name)),",
        "  facadeFrozen: Object.isFrozen(providerEffect.providerFx),",
        "  facadeKeys: Object.keys(providerEffect.providerFx).sort(),",
        "  providerBuildIdentity: provider.build === build,",
        "  providerEffectExports: Object.keys(providerEffect).sort(),",
        "  providerEffectIdentity: providerEffect.providerFx === providerEffectAgain.providerFx,",
        "  providerExports: Object.keys(providers).sort(),",
        "  providerFrozen: Object.isFrozen(provider),",
        "  providerIdentity: providers.defineRuntimeProvider === providersAgain.defineRuntimeProvider,",
        '  rootProviderExports: Object.keys(sdk).filter((name) => name === "defineRuntimeProvider" || name === "providerFx"),',
        '  serviceSchemaExports: Object.keys(await import("@habitat-ai/sdk/service/schema")),',
        "}));",
      ].join("\n"),
      "utf8"
    );
    const authored = await run("node", [entrypointPath], {
      cwd: callerRoot,
      timeoutMs: 30_000,
    });
    expect(authored, authored.stderr || authored.stdout).toMatchObject({
      exitCode: 0,
      stderr: "",
    });
    expect(JSON.parse(authored.stdout)).toEqual({
      callbackCalls: { acquireCalls: 0, buildCalls: 0, releaseCalls: 0 },
      excludedProviderEffectNames: [],
      excludedProviderNames: [],
      facadeFrozen: true,
      facadeKeys: ["acquireRelease", "succeed", "tryPromise"],
      providerBuildIdentity: true,
      providerEffectExports: ["providerFx"],
      providerEffectIdentity: true,
      providerExports: ["defineRuntimeProvider"],
      providerFrozen: true,
      providerIdentity: true,
      rootProviderExports: [],
      serviceSchemaExports: ["standard"],
    });
  } finally {
    await rm(entrypointPath, { force: true });
  }
}

async function assertInstalledWebProjection(callerRoot: string): Promise<void> {
  const entrypoint = path.join(callerRoot, "cold-installed-web-projection.mjs");

  try {
    await writeFile(
      entrypoint,
      [
        'import { registerHooks } from "node:module";',
        "let routerVendorResolutions = 0;",
        "let optionalHostResolutions = 0;",
        "let nativeHostReads = 0;",
        'Object.defineProperty(globalThis, "Bun", { get() { nativeHostReads += 1; throw new Error("Cold web authoring must not read the native host."); } });',
        "registerHooks({",
        "  resolve(specifier, context, nextResolve) {",
        '    if (specifier === "@orpc/server" || specifier.startsWith("@orpc/server/")) {',
        "      routerVendorResolutions += 1;",
        '      throw new Error("The cold web face must not resolve the server router vendor.");',
        "    }",
        '    if (["bun", "elysia", "inngest"].some((host) => specifier === host || specifier.startsWith(`${host}/`) || specifier.startsWith(`${host}:`))) {',
        "      optionalHostResolutions += 1;",
        '      throw new Error("Cold web authoring must not import an optional native host.");',
        "    }",
        "    return nextResolve(specifier, context);",
        "  },",
        "});",
        'const web = await import("@habitat-ai/sdk/plugins/web");',
        'const webEffect = await import("@habitat-ai/sdk/plugins/web/effect");',
        'const nativeWeb = await import("@habitat-ai/sdk/runtime/harnesses/web");',
        "let bodyCalls = 0;",
        'const effectBody = () => { bodyCalls += 1; throw new Error("Installed web Effect must remain cold."); };',
        "const effect = webEffect.defineWebEffect({ policy: { retry: { times: 1 } }, effect: effectBody });",
        'const hostConfig = { id: "installed-web", hostname: "127.0.0.1", port: 0 };',
        "const harness = nativeWeb.createBunWebHarness(hostConfig);",
        "let loaderCalls = 0;",
        "const loadRouteModule = async () => {",
        "  loaderCalls += 1;",
        '  throw new Error("Installed web route loader must remain cold.");',
        "};",
        "const definition = web.defineWebAppPlugin.factory()({",
        '  capability: "installed-candidate",',
        "  routes: [",
        "    {",
        '      id: "installed-candidate.index",',
        '      path: "/installed-candidate",',
        "      module: loadRouteModule,",
        "    },",
        '    { id: "installed-candidate.response", path: "/installed-response", effect },',
        "  ],",
        "})();",
        "const projection = definition.project({ pluginId: definition.id });",
        "const projectedRoutes = projection.facts.routes;",
        "const forbiddenRuntimeKeys = [",
        '  "adapter",',
        '  "browser",',
        '  "harness",',
        '  "host",',
        '  "live",',
        '  "mount",',
        '  "runtime",',
        "];",
        "console.log(",
        "  JSON.stringify({",
        "    definition: {",
        "      capability: definition.capability,",
        "      frozen: Object.isFrozen(definition),",
        "      id: definition.id,",
        "      keys: Object.keys(definition).sort(),",
        "      kind: definition.kind,",
        "      resourceRequirements: definition.resourceRequirements,",
        "      resourceRequirementsFrozen: Object.isFrozen(definition.resourceRequirements),",
        "      role: definition.role,",
        "      routeFrozen: Object.isFrozen(definition.routes[0]),",
        "      routeLoaderIdentity: definition.routes[0]?.module === loadRouteModule,",
        "      routeEffectIdentity: definition.routes[1]?.effect === effect,",
        "      effectRouteFrozen: Object.isFrozen(definition.routes[1]),",
        "      routesFrozen: Object.isFrozen(definition.routes),",
        "      services: definition.services,",
        "      servicesFrozen: Object.isFrozen(definition.services),",
        "      surface: definition.surface,",
        "    },",
        "    exports: Object.keys(web).sort(),",
        "    effect: { exports: Object.keys(webEffect).sort(), kind: effect.kind, keys: Object.keys(effect).sort(), frozen: Object.isFrozen(effect), bodyIdentity: effect.effect === effectBody, policyFrozen: Object.isFrozen(effect.policy), retryFrozen: Object.isFrozen(effect.policy.retry) },",
        "    native: { exports: Object.keys(nativeWeb).sort(), id: harness.id, roles: harness.roles, surfaces: harness.surfaces, frozen: Object.isFrozen(harness), rolesFrozen: Object.isFrozen(harness.roles), surfacesFrozen: Object.isFrozen(harness.surfaces), configFrozen: Object.isFrozen(hostConfig), mount: typeof harness.mount },",
        "    forbiddenRuntimeKeysPresent: forbiddenRuntimeKeys.filter((key) =>",
        "      [web, definition, projection, projection.facts].some((value) =>",
        "        Object.hasOwn(value, key)",
        "      )",
        "    ),",
        "    loaderCalls,",
        "    bodyCalls,",
        "    nativeHostReads,",
        "    optionalHostResolutions,",
        "    routerVendorResolutions,",
        "    projection: {",
        "      factsFrozen: Object.isFrozen(projection.facts),",
        "      frozen: Object.isFrozen(projection),",
        "      projectedRouteFrozen: Object.isFrozen(projectedRoutes[0]),",
        "      projectedRoutesFrozen: Object.isFrozen(projectedRoutes),",
        "      snapshot: JSON.parse(JSON.stringify(projection)),",
        "    },",
        "  })",
        ");",
        "",
      ].join("\n"),
      "utf8"
    );

    const projected = await run("node", [entrypoint], {
      cwd: callerRoot,
      timeoutMs: 30_000,
    });
    expect(projected, projected.stderr || projected.stdout).toMatchObject({
      exitCode: 0,
      stderr: "",
    });
    expect(JSON.parse(projected.stdout)).toEqual({
      definition: {
        capability: "installed-candidate",
        frozen: true,
        id: "web.app.installed-candidate",
        keys: [
          "capability",
          "id",
          "kind",
          "project",
          "resourceRequirements",
          "role",
          "routes",
          "services",
          "surface",
        ],
        kind: "plugin.definition",
        resourceRequirements: [],
        resourceRequirementsFrozen: true,
        role: "web",
        routeFrozen: true,
        routeLoaderIdentity: true,
        routeEffectIdentity: true,
        effectRouteFrozen: true,
        routesFrozen: true,
        services: {},
        servicesFrozen: true,
        surface: "web/app",
      },
      exports: ["defineWebAppPlugin"],
      effect: {
        exports: ["defineWebEffect"],
        kind: "web.effect",
        keys: ["effect", "kind", "policy"],
        frozen: true,
        bodyIdentity: true,
        policyFrozen: true,
        retryFrozen: true,
      },
      native: {
        exports: ["createBunWebHarness"],
        id: "installed-web",
        roles: ["web"],
        surfaces: ["web/app"],
        frozen: true,
        rolesFrozen: true,
        surfacesFrozen: true,
        configFrozen: false,
        mount: "function",
      },
      forbiddenRuntimeKeysPresent: [],
      loaderCalls: 0,
      bodyCalls: 0,
      nativeHostReads: 0,
      optionalHostResolutions: 0,
      routerVendorResolutions: 0,
      projection: {
        factsFrozen: true,
        frozen: true,
        projectedRouteFrozen: true,
        projectedRoutesFrozen: true,
        snapshot: {
          kind: "plugin.projection",
          facts: {
            pluginId: "web.app.installed-candidate",
            lane: "web/app",
            routes: [
              {
                id: "installed-candidate.index",
                path: "/installed-candidate",
              },
              {
                id: "installed-candidate.response",
                path: "/installed-response",
              },
            ],
          },
        },
      },
    });
  } finally {
    await rm(entrypoint, { force: true });
  }
}

function productVersion(name: PublicProduct["name"]): string {
  return publicProduct(name).version;
}

function publicProduct(name: PublicProduct["name"]): PublicProduct {
  const product = products.find((candidate) => candidate.name === name);
  if (product === undefined) throw new Error(`Unknown public Habitat product: ${name}`);
  return product;
}

async function checkSelectedServiceClients(nx: string, fixturePath: string) {
  const instanceId = "@fixture/greeting-service";
  const ruleId = "service_v12_client_lineage";
  const file = "services/greeting/src/client.ts";
  const clientPath = path.join(consumerRoot, file);
  const original = await readFile(clientPath, "utf8");
  // Packing builds and typechecks this source. The restored generator output
  // below also exercises the full project check.
  const checked = await run(nx, ["run", `${instanceId}:check:policy`, "--outputStyle=static"], {
    cwd: consumerRoot,
    env: { PATH: fixturePath },
    timeoutMs: 120_000,
  });
  expect(checked, checked.stdout + checked.stderr).toMatchObject({ exitCode: 0 });

  // Both procedures have the same signature. Only the selected source path changes.
  const wrongPath = "preview: router.greeting.inspect";
  const swapped = original.replace("preview: router.greeting.preview", wrongPath);
  const start = swapped.indexOf(wrongPath);
  expect(start).toBeGreaterThan(0);
  const checkLineage = async (ok: boolean, span?: { start: number; end: number }) => {
    const result = await run(
      path.join(consumerRoot, "node_modules/.bin/habitat"),
      ["check", "--instance", instanceId, "--rule", ruleId],
      { cwd: consumerRoot }
    );
    expect(result.exitCode, result.stdout + result.stderr).toBe(ok ? 0 : 1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok,
      applications: [
        {
          instanceId,
          ruleId,
          runner: "grit",
          status: ok ? "pass" : "fail",
          disposition: { kind: "evaluated" },
          findings: ok
            ? []
            : [
                {
                  path: file,
                  severity: "error",
                  baselined: false,
                  ...(span && { start: { offset: span.start }, end: { offset: span.end } }),
                },
              ],
        },
      ],
    });
  };
  try {
    await writeFile(clientPath, swapped);
    await checkLineage(false, { start, end: start + wrongPath.length });

    // The public greeter must not conceal a second, private service's indirect selection.
    const privateChild = original.replace("export const previewer =", "const previewer =");
    expect(privateChild).not.toBe(original);
    await writeFile(clientPath, privateChild);
    await checkLineage(true);
    const indirect = privateChild
      .replace(
        "const previewer =",
        `const alternate = { greeting: { ${wrongPath} } };\nconst previewer =`
      )
      .replace("view: { greeting: { preview: router.greeting.preview } }", "view: alternate");
    expect(indirect).toContain("view: alternate");
    await writeFile(clientPath, indirect);
    await checkLineage(false);
  } finally {
    await writeFile(clientPath, original);
  }
  await checkLineage(true);
}

async function assertInstalledServiceConsumer(nx: string, fixturePath: string): Promise<void> {
  // A composite base can use mapRoot with declaration maps alone and direct
  // declarations outside the package. The installed client must still resolve.
  const configPath = path.join(consumerRoot, "tsconfig.base.json");
  const original = await readFile(configPath, "utf8");
  const config = JSON.parse(original);
  const composite = `${JSON.stringify(
    {
      ...config,
      compilerOptions: {
        ...config.compilerOptions,
        composite: true,
        declarationMap: true,
        mapRoot: "maps",
        declarationDir: "shared-types",
      },
    },
    null,
    2
  )}\n`;
  try {
    await writeFile(configPath, composite);
    await exerciseInstalledService(nx, fixturePath);
    expect(await readFile(configPath, "utf8")).toBe(composite);
  } finally {
    await writeFile(configPath, original);
  }
}

async function exerciseInstalledService(nx: string, fixturePath: string): Promise<void> {
  const generatorArguments = [
    "generate",
    "@habitat-ai/cli:service",
    "--name=@fixture/greeting-service",
    "--directory=services/greeting",
    "--module=greeting",
    "--operation=greet",
    "--no-interactive",
  ] as const;
  const generated = await run(nx, generatorArguments, {
    cwd: consumerRoot,
    env: { PATH: fixturePath },
    timeoutMs: 120_000,
  });
  expect(generated, generated.stderr || generated.stdout).toMatchObject({ exitCode: 0 });

  const serviceRoot = path.join(consumerRoot, "services/greeting");
  expect(await listGeneratedServiceFiles(serviceRoot)).toEqual(GENERATED_SERVICE_INVENTORY);
  const generatedBeforeRefusal = await Promise.all(
    GENERATED_SERVICE_INVENTORY.map((relativePath) =>
      readFile(path.join(serviceRoot, relativePath), "utf8")
    )
  );
  const servicePackagePath = path.join(serviceRoot, "package.json");
  const generatedServiceManifest = await readFile(servicePackagePath, "utf8");
  const servicePackage = JSON.parse(generatedServiceManifest) as {
    readonly dependencies?: Readonly<Record<string, string>>;
  };
  expect(servicePackage.dependencies).toEqual({
    "@habitat-ai/sdk": installVersion,
    "@orpc/contract": "2.0.0-beta.54",
    "@orpc/server": "2.0.0-beta.54",
    typebox: "1.4.9",
  });

  const callerRoot = path.join(consumerRoot, "apps/caller");
  const callerSourcePath = path.join(callerRoot, "src/index.ts");
  const publicClientImport =
    'import { createClient } from "@fixture/greeting-service/client";\n\nvoid createClient;\n';
  await mkdir(path.dirname(callerSourcePath), { recursive: true });
  await writeFile(
    path.join(callerRoot, "package.json"),
    `${JSON.stringify(
      {
        name: "@fixture/caller",
        private: true,
        dependencies: {
          "@fixture/greeting-service": "workspace:*",
          "@fixture/package": "workspace:*",
        },
      },
      null,
      2
    )}\n`
  );
  await writeFile(
    path.join(callerRoot, "project.json"),
    `${JSON.stringify(
      {
        name: "@fixture/caller",
        root: "apps/caller",
        sourceRoot: "apps/caller/src",
        tags: ["npm:private", "type:app", "role:consumer"],
        targets: { check: { executor: "nx:noop" } },
      },
      null,
      2
    )}\n`
  );
  await writeFile(callerSourcePath, publicClientImport);

  const linkedCaller = await run("bun", ["install", "--ignore-scripts"], {
    cwd: consumerRoot,
    timeoutMs: 120_000,
  });
  expect(linkedCaller, linkedCaller.stderr || linkedCaller.stdout).toMatchObject({ exitCode: 0 });

  const refused = await run(nx, generatorArguments, {
    cwd: consumerRoot,
    env: { PATH: fixturePath },
    timeoutMs: 120_000,
  });
  expect(refused.exitCode).not.toBe(0);
  expect(await listGeneratedServiceFiles(serviceRoot)).toEqual(GENERATED_SERVICE_INVENTORY);
  expect(
    await Promise.all(
      GENERATED_SERVICE_INVENTORY.map((relativePath) =>
        readFile(path.join(serviceRoot, relativePath), "utf8")
      )
    )
  ).toEqual(generatedBeforeRefusal);

  const projected = await run(nx, ["show", "project", "@fixture/greeting-service", "--json"], {
    cwd: consumerRoot,
    env: { PATH: fixturePath },
    timeoutMs: 60_000,
  });
  expect(projected, projected.stderr || projected.stdout).toMatchObject({ exitCode: 0 });
  const project = JSON.parse(projected.stdout) as {
    readonly targets?: Readonly<
      Record<
        string,
        {
          readonly inputs?: readonly unknown[];
          readonly parallelism?: boolean;
        }
      >
    >;
  };
  expect(project.targets).toMatchObject({
    build: expect.any(Object),
    check: { dependsOn: expect.arrayContaining(["check:policy"]) },
    "check:boundaries": expect.any(Object),
    "check:policy": { parallelism: false },
    typecheck: expect.any(Object),
  });
  const serviceRootInput = "{workspaceRoot}/services/greeting";
  const serviceTargetPrefix = "habitat:application:@fixture/greeting-service:";
  const expectedServiceInputsByRule = {
    service_v12_client_lineage: [`${serviceRootInput}/src/client.ts`],
    service_v12_context_funnel: [
      `${serviceRootInput}/src/service/base.ts`,
      `${serviceRootInput}/src/service/impl.ts`,
      `${serviceRootInput}/src/service/middleware/*.ts`,
      `${serviceRootInput}/src/service/modules/*/module.ts`,
      `${serviceRootInput}/src/service/modules/*/router/*.ts`,
    ],
    service_v12_contract_authority: [`${serviceRootInput}/src/service/modules/*/contract/*.ts`],
    service_v12_contract_composition: [
      `${serviceRootInput}/src/service/contract.ts`,
      `${serviceRootInput}/src/service/modules/*/contract/index.ts`,
    ],
    service_v12_effect_bridge: [
      `${serviceRootInput}/src/client.ts`,
      `${serviceRootInput}/src/service/**/*.ts`,
    ],
    service_v12_public_face: [`${serviceRootInput}/package.json`],
    service_v12_router_composition: [
      `${serviceRootInput}/src/service/modules/*/router.ts`,
      `${serviceRootInput}/src/service/modules/*/router/*.ts`,
      `${serviceRootInput}/src/service/router.ts`,
    ],
    service_v12_source_boundary: [
      `${serviceRootInput}/src/client.ts`,
      `${serviceRootInput}/src/service/**/*.ts`,
    ],
  } as const;
  const serviceRules = [...Object.keys(expectedServiceInputsByRule), "service_v12_structure"];
  const expectedServiceTargets = serviceRules.map((id) => `${serviceTargetPrefix}${id}`).sort();
  const habitatLeafTargets = Object.entries(project.targets ?? {}).filter(([target]) =>
    target.startsWith("habitat:")
  );
  expect(habitatLeafTargets.map(([target]) => target).sort()).toEqual(expectedServiceTargets);
  expect(habitatLeafTargets.every(([, target]) => target.parallelism === false)).toBe(true);
  for (const [ruleId, expectedInputs] of Object.entries(expectedServiceInputsByRule)) {
    expect(project.targets?.[`${serviceTargetPrefix}${ruleId}`]?.inputs, ruleId).toEqual([
      ...policyRuntimeInputs,
      gritExecutableInput,
      ...policyCatalogInputs,
      ...expectedInputs.map((fileset) => ({ fileset })),
      subjectObservationInput,
    ]);
  }
  expect(project.targets?.[`${serviceTargetPrefix}service_v12_structure`]?.inputs).toEqual([
    ...policyRuntimeInputs,
    ...policyCatalogInputs,
    { fileset: serviceRootInput },
    { fileset: `${serviceRootInput}/**/*` },
    subjectObservationInput,
  ]);

  await writeFile(
    servicePackagePath,
    `${JSON.stringify(
      {
        ...servicePackage,
        dependencies: {
          ...servicePackage.dependencies,
          "@orpc/client": "2.0.0-beta.54",
          "@orpc/effect": "2.0.0-beta.54",
          effect: "4.2.2",
        },
      },
      null,
      2
    )}\n`
  );
  const installedEffectImplementationOwner = await run("bun", ["install", "--ignore-scripts"], {
    cwd: consumerRoot,
    timeoutMs: 120_000,
  });
  expect(
    installedEffectImplementationOwner,
    installedEffectImplementationOwner.stderr || installedEffectImplementationOwner.stdout
  ).toMatchObject({ exitCode: 0 });

  const generatedServiceRequire = createRequire(servicePackagePath);
  const consumerRequire = createRequire(path.join(consumerRoot, "package.json"));
  const cliHostRequire = createRequire(
    await realpath(consumerRequire.resolve("@habitat-ai/cli/host"))
  );
  const sdkFacadePath = await realpath(
    generatedServiceRequire.resolve("@habitat-ai/sdk/plugins/server/effect")
  );
  const installedSdkRequire = createRequire(sdkFacadePath);
  const installedEffectExtensionPath = await realpath(
    installedSdkRequire.resolve("@orpc/effect/extensions/effect")
  );
  const installedEffectExtensionRequire = createRequire(installedEffectExtensionPath);
  const installedServerManifestPath = await realpath(
    generatedServiceRequire.resolve("@orpc/server/package.json")
  );
  const installedEffectManifestPath = await realpath(
    generatedServiceRequire.resolve("effect/package.json")
  );
  expect(await realpath(cliHostRequire.resolve("@habitat-ai/sdk/plugins/server/effect"))).toBe(
    sdkFacadePath
  );
  for (const owner of [generatedServiceRequire, cliHostRequire]) {
    expect(await realpath(owner.resolve("@orpc/effect/extensions/effect"))).toBe(
      installedEffectExtensionPath
    );
  }
  for (const owner of [installedSdkRequire, installedEffectExtensionRequire, cliHostRequire]) {
    expect(await realpath(owner.resolve("@orpc/server/package.json"))).toBe(
      installedServerManifestPath
    );
    expect(await realpath(owner.resolve("effect/package.json"))).toBe(installedEffectManifestPath);
  }

  expect(JSON.parse(await readFile(installedEffectManifestPath, "utf8"))).toMatchObject({
    name: "effect",
    version: "4.2.2",
  });
  const platformNodeRequire = createRequire(
    await realpath(cliHostRequire.resolve("@effect/platform-node"))
  );
  const platformNodeSharedRequire = createRequire(
    await realpath(platformNodeRequire.resolve("@effect/platform-node-shared/package.json"))
  );
  const telemetryRequire = createRequire(
    await realpath(installedSdkRequire.resolve("@effect/opentelemetry/OtelTracer"))
  );
  for (const [name, version, owner] of [
    ["@effect/platform-node", "4.2.2", platformNodeRequire],
    ["@effect/platform-node-shared", "4.2.2", platformNodeSharedRequire],
    ["@effect/opentelemetry", "4.1.7", telemetryRequire],
  ] as const) {
    const manifest = owner.resolve(`${name}/package.json`);
    expect(JSON.parse(await readFile(manifest, "utf8"))).toMatchObject({ name, version });
    expect(await realpath(owner.resolve("effect/package.json")), name).toBe(
      installedEffectManifestPath
    );
  }

  // This strict caller imports Effect directly. Compile it while the fixture
  // declares Effect, before restoring the generated service's smaller manifest.
  await assertInstalledOptionalHostIsolation(serviceRoot);

  const telemetryTypeConsumerPath = path.join(serviceRoot, "src/telemetry-type-consumer.ts");
  const runtimeTypeConsumerPath = path.join(serviceRoot, "src/runtime-type-consumer.ts");
  const installedSdkRoot = path.dirname(
    generatedServiceRequire.resolve("@habitat-ai/sdk/package.json")
  );
  const [serviceGuide, lifecycleGuide] = await Promise.all([
    readFile(path.join(installedSdkRoot, "dist/guides/author-service.md"), "utf8"),
    readFile(path.join(installedSdkRoot, "dist/guides/lifecycle.md"), "utf8"),
  ]);
  const cleanupSection = lifecycleGuide
    .split(/^## Decide who owns cleanup\r?$/mu)[1]
    ?.split(/^## /mu, 1)[0];
  const providerCleanupExample = cleanupSection?.match(/^```ts\r?\n([\s\S]+?)^```\r?$/mu)?.[1];
  if (providerCleanupExample === undefined) {
    throw new Error("Expected the provider cleanup helper in the installed lifecycle.md.");
  }
  const serviceImplementationPath = path.join(serviceRoot, "src/service/impl.ts");
  const generatedServiceImplementation = await readFile(serviceImplementationPath, "utf8");
  const pluginImplementationConsumerPath = path.join(
    serviceRoot,
    "src/installed-plugin-implementation-consumer.ts"
  );
  await writeFile(
    serviceImplementationPath,
    `${generatedServiceImplementation.trimEnd()}\n\nimport "@habitat-ai/sdk/plugins/server/effect";\n`
  );
  await writeFile(
    telemetryTypeConsumerPath,
    [
      'import { TelemetryAvailabilitySchema, type TelemetryAvailability } from "@habitat-ai/sdk/telemetry";',
      'export const telemetryAvailability: TelemetryAvailability = "disabled";',
      "void TelemetryAvailabilitySchema;",
      'import type { OpenTelemetryNodeConfig, EnabledOpenTelemetryNodeConfig } from "@habitat-ai/sdk/telemetry";',
      'const processIdentity = { serviceName: "calendar", processRole: "server", processInstanceId: "local" };',
      "const enabled = { enabled: true, processIdentity, defaultAttributes: {}, exportedAttributePaths: [], constructionCleanupTimeoutMilliseconds: 500 } as const;",
      'const destination = { url: "http://127.0.0.1:4318/v1/traces", headers: {}, timeoutMilliseconds: 500 };',
      "const traceOnly = { ...enabled, traces: destination } satisfies OpenTelemetryNodeConfig;",
      "const logOnly = { ...enabled, logs: destination } satisfies OpenTelemetryNodeConfig;",
      "const metricOnly = { ...enabled, metrics: destination, metricExportIntervalMilliseconds: 1000 } satisfies OpenTelemetryNodeConfig;",
      "export const valid: readonly OpenTelemetryNodeConfig[] = [",
      "  { enabled: false, processIdentity }, traceOnly, logOnly, metricOnly,",
      "  { ...traceOnly, ...metricOnly }, { ...logOnly, ...metricOnly },",
      "  { ...traceOnly, ...logOnly }, { ...traceOnly, ...logOnly, ...metricOnly },",
      "];",
      "export const traceEnabled: true = traceOnly.enabled;",
      "export const endpoint: string = traceOnly.traces.url;",
      "export function interval(config: EnabledOpenTelemetryNodeConfig): number {",
      "  return config.metrics ? config.metricExportIntervalMilliseconds : 0;",
      "}",
      "const untimed = { ...traceOnly, metrics: destination };",
      "const orphan = { ...logOnly, metricExportIntervalMilliseconds: 1000 };",
      "const disabled = { enabled: false, processIdentity, traces: destination } as const;",
      "// @ts-expect-error An enabled provider requires a destination.",
      "export const empty: OpenTelemetryNodeConfig = enabled;",
      "// @ts-expect-error A metric needs an interval even if traces are selected.",
      "export const incomplete: OpenTelemetryNodeConfig = untimed;",
      "// @ts-expect-error The interval has no owner without metrics.",
      "export const stray: OpenTelemetryNodeConfig = orphan;",
      "// @ts-expect-error Disabled providers take no destinations, even via a variable.",
      "export const inactive: OpenTelemetryNodeConfig = disabled;",
      "// @ts-expect-error A misspelled destination must be caught on the declaration.",
      "export const misspelled = { ...traceOnly, logss: destination } satisfies OpenTelemetryNodeConfig;",
      "",
    ].join("\n")
  );
  await writeFile(
    runtimeTypeConsumerPath,
    [
      'import type { oc as NativeOc } from "@orpc/contract";',
      'import { type as schemaType } from "@orpc/contract";',
      'import { Effect as NativeEffect } from "effect";',
      'import { implement as NativeImplement, type os as NativeOs } from "@orpc/server";',
      'import type { WithEffectContext } from "@orpc/effect";',
      'import type { HabitatEffect } from "@habitat-ai/sdk/effect";',
      'import type { EffectContext } from "@habitat-ai/sdk/effect/context";',
      'import type { EffectWrap } from "@habitat-ai/sdk/effect/wrap";',
      'import type { Exit } from "effect";',
      "// @ts-expect-error Context projection does not expose runtime authority.",
      'import type { ManagedRuntime } from "@habitat-ai/sdk/effect/context";',
      "// @ts-expect-error Wrap projection does not expose an execution terminal.",
      'import type { runPromise } from "@habitat-ai/sdk/effect/wrap";',
      "// @ts-expect-error Execution contracts do not invent a boundary error registry.",
      'import type { BoundaryErrors } from "@habitat-ai/sdk/execution";',
      'import type { BoundaryTelemetry, EffectBoundaryContext, EffectExecutionExit, ProcedureExecutionContext } from "@habitat-ai/sdk/execution";',
      'import type { EffectExecutionDescriptor } from "@habitat-ai/sdk/execution";',
      'import type { RuntimeDerivationResult } from "@habitat-ai/sdk/runtime/derivation";',
      'import { defineRuntimeProvider, type ProviderBuildContext, type RuntimeProvider, type RuntimeProviderHealthDescriptor, type RuntimeResourceMap } from "@habitat-ai/sdk/runtime/providers";',
      'import type { ProviderAcquire, ProviderEffectPlan, ProviderFxFacade, ProviderRelease } from "@habitat-ai/sdk/runtime/providers/effect";',
      'import { defineRuntimeResource, type RuntimeResourceValue } from "@habitat-ai/sdk/runtime/resources";',
      'import { defineWebAppPlugin } from "@habitat-ai/sdk/plugins/web";',
      'import { defineService, sealService, serviceDep, useService } from "@habitat-ai/sdk/service";',
      "// @ts-expect-error Only the runtime can assemble managed operations.",
      'import type { ServiceClientAssembly } from "@habitat-ai/sdk/service";',
      "// @ts-expect-error Executable handoff authority is not a public SDK export.",
      'import type { readRuntimeDerivationHandoff } from "@habitat-ai/sdk/runtime/derivation";',
      "// @ts-expect-error A service selection carries caller operations only.",
      'import type { ServiceContractOf } from "@habitat-ai/sdk/service";',
      "// @ts-expect-error Server selection has no aggregate extractor.",
      'import type { ServiceContractOf as ServerContract } from "@habitat-ai/sdk/plugins/server";',
      "// @ts-expect-error Async selection has no aggregate extractor.",
      'import type { ServiceContractOf as AsyncContract } from "@habitat-ai/sdk/plugins/async";',
      'import type { ServiceBoundaryContext, ServiceClients, ServiceConstructorInput, ServiceModuleContextProjection, ServiceUse, ServiceUses } from "@habitat-ai/sdk/service";',
      'import { RuntimeSchema, type RuntimeSchemaValue } from "@habitat-ai/sdk/runtime/schema";',
      'import { Type } from "typebox";',
      "// @ts-expect-error ProviderEffectPlan is isolated to the provider Effect face.",
      'import type { ProviderEffectPlan as ProviderRootPlanLeak } from "@habitat-ai/sdk/runtime/providers";',
      "// @ts-expect-error The private provider-plan accessor is not public.",
      'import type { readProviderEffectPlan as ProviderEffectAccessorLeak } from "@habitat-ai/sdk/runtime/providers/effect";',
      "// @ts-expect-error Raw Effect is not a provider Effect face export.",
      'import type { Effect as RawProviderEffectLeak } from "@habitat-ai/sdk/runtime/providers/effect";',
      "// @ts-expect-error Provider plans do not leak from the SDK root.",
      'import type { ProviderEffectPlan as RootProviderPlanLeak } from "@habitat-ai/sdk";',
      "",
      providerCleanupExample.trimEnd(),
      "",
      "type Equal<TLeft, TRight> =",
      "  (<T>() => T extends TLeft ? 1 : 2) extends",
      "  (<T>() => T extends TRight ? 1 : 2)",
      "    ? (<T>() => T extends TRight ? 1 : 2) extends",
      "      (<T>() => T extends TLeft ? 1 : 2)",
      "      ? true",
      "      : false",
      "    : false;",
      "type Assert<T extends true> = T;",
      'type ContextSlot = Assert<Equal<EffectContext<never>, WithEffectContext<never>["effect/context"]>>;',
      'type WrapSlot = Assert<Equal<EffectWrap, NonNullable<WithEffectContext<never>["effect/wrap"]>>>;',
      "type NativeExitSlot = Assert<Equal<EffectExecutionExit<string, Error>, Exit.Exit<string, Error>>>;",
      "type ExecutionSlots = Assert<Equal<ProcedureExecutionContext<string, { readonly trace: string }>, { readonly input: string; readonly context: { readonly trace: string }; readonly execution: EffectBoundaryContext; readonly telemetry: BoundaryTelemetry }>>;",
      'type InstalledProcessDefaults = NonNullable<RuntimeDerivationResult["graph"]["profile"]["processDefaults"]>;',
      "type InstalledNestedProcessDefaults = Extract<",
      "  InstalledProcessDefaults[string],",
      "  Readonly<Record<string, unknown>>",
      ">;",
      "type InstalledProcessDefaultsIsNever = [InstalledProcessDefaults] extends [never] ? true : false;",
      "type InstalledNestedProcessDefaultsIsNever = [InstalledNestedProcessDefaults] extends [never] ? true : false;",
      "",
      'type InstalledDeps = { readonly siblingClient: { readonly id: "sibling" } };',
      "type InstalledScope = { readonly workspaceId: string };",
      "type InstalledConfig = { readonly readOnly: boolean };",
      "type InstalledInvocation = { readonly traceId: string };",
      'type InstalledProvided = { readonly repository: { readonly kind: "installed" } };',
      "type InstalledBoundaryContext = ServiceBoundaryContext<",
      "  InstalledDeps,",
      "  InstalledScope,",
      "  InstalledConfig,",
      "  InstalledInvocation,",
      "  InstalledProvided",
      ">;",
      "type InstalledModuleProjection = {",
      "  readonly actor: { readonly id: string };",
      '  readonly feature: "installed";',
      "};",
      "declare const installedBoundaryContext: InstalledBoundaryContext;",
      "declare const installedProcessDefaults: InstalledProcessDefaults;",
      "declare const installedNestedDefaults: InstalledNestedProcessDefaults;",
      "const installedProcessDefaultsFixture: InstalledProcessDefaults = {",
      "  retries: 3,",
      '  nested: { enabled: true, labels: ["primary", { region: "test" }] },',
      "};",
      "void installedProcessDefaultsFixture;",
      "",
      'interface ExecutionFailure { readonly _tag: "ExecutionFailure"; }',
      "interface ExecutionContext { readonly traceId: string; }",
      "interface RuntimeRequirement { readonly clock: true; }",
      "type Descriptor = EffectExecutionDescriptor<",
      "  { readonly jobId: string },",
      '  "complete",',
      "  ExecutionFailure,",
      "  ExecutionContext,",
      "  RuntimeRequirement",
      ">;",
      'type ExecutionValues = typeof import("@habitat-ai/sdk/execution");',
      'type ProviderRootValues = typeof import("@habitat-ai/sdk/runtime/providers");',
      'type ProviderEffectValues = typeof import("@habitat-ai/sdk/runtime/providers/effect");',
      'type SdkRootValues = typeof import("@habitat-ai/sdk");',
      "",
      'interface InstalledAcquireFailure { readonly _tag: "InstalledAcquireFailure"; }',
      "const installedProviderResource = defineRuntimeResource<",
      '  "installed.provider",',
      "  { readonly ready: true }",
      ">({",
      '  id: "installed.provider",',
      '  title: "Installed provider",',
      '  purpose: "Prove the installed provider authoring contract.",',
      "});",
      "type InstalledProviderValue = RuntimeResourceValue<typeof installedProviderResource>;",
      "const installedProviderHealth: RuntimeProviderHealthDescriptor = {",
      '  kind: "provider.health",',
      "};",
      "const installedProviderFxFacade: ProviderFxFacade = providerFx;",
      "const installedAcquire: ProviderAcquire<InstalledProviderValue, InstalledAcquireFailure> =",
      "  providerFx.tryPromise({",
      "    try: () => ({ ready: true as const }),",
      '    catch: () => ({ _tag: "InstalledAcquireFailure" as const }),',
      "  });",
      "const installedWithoutCleanup = withoutProviderCleanup(installedAcquire);",
      "const installedRelease: ProviderRelease<InstalledProviderValue> = () =>",
      "  providerFx.succeed(undefined);",
      "let installedProviderBuildCalls = 0;",
      "const installedProvider = defineRuntimeProvider({",
      '  id: "installed.provider",',
      '  title: "Installed provider",',
      "  provides: installedProviderResource,",
      "  requires: [],",
      "  health: installedProviderHealth,",
      "  build: (context) => {",
      "    installedProviderBuildCalls += 1;",
      "    const exactContext: ProviderBuildContext<undefined> = context;",
      "    const exactMap: RuntimeResourceMap = exactContext.resources;",
      "    void exactMap;",
      "    void exactContext.observation;",
      "    return providerFx.acquireRelease({",
      "      acquire: installedAcquire,",
      "      release: installedRelease,",
      "    });",
      "  },",
      "});",
      "void installedProviderBuildCalls;",
      "void installedProviderFxFacade;",
      "",
      "const sibling = defineService({",
      '  id: "sibling",',
      "  deps: {},",
      "  scope: RuntimeSchema.fromTypeBox(Type.Object({ workspaceId: Type.String() })),",
      "  config: RuntimeSchema.fromTypeBox(Type.Object({ readOnly: Type.Boolean() })),",
      "  invocation: RuntimeSchema.fromTypeBox(Type.Object({ traceId: Type.String() })),",
      "});",
      "const siblingContract = sibling.oc.router({ read: sibling.oc.input(schemaType<string>()).output(schemaType<string>()) });",
      "const native = NativeImplement(siblingContract).$context<WithEffectContext<never> & {",
      "  scope: { workspaceId: string }; config: { readOnly: boolean }; invocation: { traceId: string };",
      "}>();",
      "const siblingRouter = native.router({",
      "  read: native.read.handler(({ input, context }) => context.scope.workspaceId + context.config.readOnly + context.invocation.traceId + input),",
      "});",
      "const siblingExport = sealService(sibling, { view: siblingRouter });",
      "const dependent = defineService({",
      '  id: "dependent",',
      "  deps: { sibling: serviceDep(siblingExport) },",
      "});",
      "declare const constructedSibling: ServiceConstructorInput<typeof dependent>['deps']['sibling'];",
      "const invokedSibling = constructedSibling.withInvocation({ invocation: { traceId: 'trace' } });",
      "const typedResult: NativeEffect.Effect<string, unknown> = invokedSibling.read('input');",
      "void typedResult;",
      "const siblingUse = useService(siblingExport);",
      "type Selected = typeof siblingUse extends ServiceUse<infer S> ? S : never;",
      'type Caller = Selected extends import("@habitat-ai/sdk/service").ServiceRuntimeExport<string, infer C, infer _I> ? C : never;',
      "const selectedSiblingUse = useService(siblingExport, {",
      '  instance: "secondary",',
      "});",
      "const siblingUses = { workItems: siblingUse } as const satisfies ServiceUses;",
      "function createPackedWebDefinition() {",
      "  return defineWebAppPlugin.factory()({",
      '    capability: "installed-web",',
      "    routes: [",
      "      {",
      '        id: "installed-web.index",',
      '        path: "/installed-web",',
      '        module: async () => ({ mount: "installed-web" } as const),',
      '        label: "not-a-route-field" as const,',
      "      },",
      "    ] as const,",
      "  })();",
      "}",
      "type PackedWebDefinition = ReturnType<typeof createPackedWebDefinition>;",
      "declare const packedWebDefinition: PackedWebDefinition;",
      'type ServiceValues = typeof import("@habitat-ai/sdk/service");',
      "if (false) {",
      "  // @ts-expect-error Canonical dependency context is immutable.",
      "  installedBoundaryContext.deps = installedBoundaryContext.deps;",
      "  // @ts-expect-error Canonical scope context is immutable.",
      "  installedBoundaryContext.scope = installedBoundaryContext.scope;",
      "  // @ts-expect-error Canonical config context is immutable.",
      "  installedBoundaryContext.config = installedBoundaryContext.config;",
      "  // @ts-expect-error Canonical invocation context is immutable.",
      "  installedBoundaryContext.invocation = installedBoundaryContext.invocation;",
      "  // @ts-expect-error Canonical provided context is immutable.",
      "  installedBoundaryContext.provided = installedBoundaryContext.provided;",
      "  // @ts-expect-error A declaration is not a complete service export.",
      "  useService(sibling);",
      "  // @ts-expect-error Options cannot complete a declaration-only service.",
      "  useService(sibling, {});",
      "  // @ts-expect-error The predecessor alias field is not part of the cold relation.",
      '  useService(sibling, { contract: siblingContract, alias: "legacy" });',
      "  // @ts-expect-error Schema-backed construction lanes are required.",
      "  const incomplete: ServiceConstructorInput<typeof sibling> = { deps: {} };",
      "  // @ts-expect-error Consumers cannot construct a selected sibling directly.",
      "  siblingExport.construct;",
      "  // @ts-expect-error The cold definition and its schemas stay private.",
      "  siblingExport.definition;",
      "  // @ts-expect-error No public contract handle.",
      "  siblingExport.contract;",
      "  // @ts-expect-error Invocation schemas preserve their exact output type.",
      "  constructedSibling.withInvocation({ invocation: { traceId: 42 } });",
      "  // @ts-expect-error Native procedure input is preserved.",
      "  invokedSibling.read(42);",
      "  // @ts-expect-error A second constructor could widen the managed view.",
      "  sealService(sibling, { view: siblingRouter, construct: () => constructedSibling });",
      "  // @ts-expect-error A contract alone has no final implementation or guards.",
      "  sealService(sibling, { view: siblingContract });",
      "  // @ts-expect-error Capture receives and returns the validated invocation synchronously.",
      "  sealService(sibling, { view: siblingRouter, captureInvocation: async value => value });",
      "  // @ts-expect-error Packed web route snapshots are readonly.",
      '  packedWebDefinition.routes[0].path = "/changed";',
      "  // @ts-expect-error Surplus author fields are absent from the packed route type.",
      "  packedWebDefinition.routes[0].label;",
      "  // @ts-expect-error Installed top-level process defaults are immutable.",
      "  installedProcessDefaults.retries = 3;",
      "  // @ts-expect-error Installed nested process defaults are recursively immutable.",
      "  installedNestedDefaults.enabled = false;",
      "}",
      "",
      "export type PackedRuntimeDefinitionOracle = readonly [",
      "  ContextSlot, WrapSlot, NativeExitSlot, ExecutionSlots,",
      "  Assert<Equal<InstalledProcessDefaultsIsNever, false>>,",
      "  Assert<Equal<InstalledNestedProcessDefaultsIsNever, false>>,",
      "  Assert<",
      "    Equal<",
      "      InstalledBoundaryContext,",
      "      {",
      "        readonly deps: InstalledDeps;",
      "        readonly scope: InstalledScope;",
      "        readonly config: InstalledConfig;",
      "        readonly invocation: InstalledInvocation;",
      "        readonly provided: InstalledProvided;",
      "      }",
      "    >",
      "  >,",
      "  Assert<",
      "    Equal<",
      "      ServiceModuleContextProjection<InstalledModuleProjection>,",
      "      InstalledModuleProjection",
      "    >",
      "  >,",
      "  Assert<Equal<ServiceModuleContextProjection<{ readonly deps: unknown }>, never>>,",
      "  Assert<Equal<ServiceModuleContextProjection<{ readonly scope: unknown }>, never>>,",
      "  Assert<Equal<ServiceModuleContextProjection<{ readonly config: unknown }>, never>>,",
      "  Assert<Equal<ServiceModuleContextProjection<{ readonly invocation: unknown }>, never>>,",
      "  Assert<Equal<ServiceModuleContextProjection<{ readonly provided: unknown }>, never>>,",
      "  Assert<Equal<ServiceModuleContextProjection<{ readonly scope?: unknown }>, never>>,",
      "  Assert<",
      "    Equal<",
      "      ServiceModuleContextProjection<",
      "        { readonly moduleValue: true } | { readonly invocation: unknown }",
      "      >,",
      "      never",
      "    >",
      "  >,",
      "  Assert<",
      "    Equal<",
      "      ServiceModuleContextProjection<Readonly<Record<string, unknown>>>,",
      "      never",
      "    >",
      "  >,",
      "  Assert<",
      "    Equal<",
      '      ReturnType<Descriptor["run"]>,',
      '      HabitatEffect<"complete", ExecutionFailure, RuntimeRequirement>',
      "    >",
      "  >,",
      '  Assert<Equal<Extract<keyof ExecutionValues, "defineEffectExecution">, never>>,',
      "  Assert<",
      "    Equal<",
      "      typeof installedProvider,",
      "      RuntimeProvider<",
      "        typeof installedProviderResource,",
      "        undefined,",
      "        InstalledAcquireFailure",
      "      >",
      "    >",
      "  >,",
      "  Assert<",
      "    Equal<",
      "      ReturnType<typeof installedProvider.build>,",
      "      ProviderEffectPlan<InstalledProviderValue, InstalledAcquireFailure>",
      "    >",
      "  >,",
      "  Assert<",
      "    Equal<",
      "      typeof installedWithoutCleanup,",
      "      ProviderEffectPlan<InstalledProviderValue, InstalledAcquireFailure>",
      "    >",
      "  >,",
      "  Assert<",
      "    Equal<",
      "      ProviderFx<InstalledProviderValue, InstalledAcquireFailure>,",
      "      HabitatEffect<InstalledProviderValue, InstalledAcquireFailure, never>",
      "    >",
      "  >,",
      "  Assert<Equal<Extract<ReturnType<typeof installedProvider.build>, Promise<unknown>>, never>>,",
      '  Assert<Equal<Extract<keyof ProviderRootValues, "providerFx" | "readProviderEffectPlan">, never>>,',
      '  Assert<Equal<Extract<keyof ProviderEffectValues, "defineRuntimeProvider" | "Effect" | "ManagedRuntime" | "readProviderEffectPlan">, never>>,',
      '  Assert<Equal<Extract<keyof SdkRootValues, "defineRuntimeProvider" | "providerFx">, never>>,',
      "  Assert<",
      "    Equal<",
      "      RuntimeSchemaValue<NonNullable<typeof sibling.scope>>,",
      "      { workspaceId: string }",
      "    >",
      "  >,",
      "  Assert<",
      "    Equal<",
      "      RuntimeSchemaValue<NonNullable<typeof sibling.config>>,",
      "      { readOnly: boolean }",
      "    >",
      "  >,",
      "  Assert<",
      "    Equal<",
      "      RuntimeSchemaValue<NonNullable<typeof sibling.invocation>>,",
      "      { traceId: string }",
      "    >",
      "  >,",
      "  Assert<Equal<typeof dependent.deps.sibling.service, typeof siblingExport>>,",
      "  Assert<Equal<typeof sibling.oc, typeof NativeOc>>,",
      "  Assert<Equal<typeof sibling.createMiddleware, typeof NativeOs.middleware>>,",
      "  Assert<Equal<typeof sibling.createImplementer, typeof NativeImplement>>,",
      '  Assert<Equal<Extract<keyof typeof siblingExport, string>, "kind" | "serviceId">>,',
      "  Assert<Equal<typeof siblingExport.serviceId, typeof sibling.id>>,",
      "  Assert<Equal<Selected, typeof siblingExport>>,",
      "  Assert<Equal<Caller, typeof invokedSibling>>,",
      '  Assert<Equal<keyof Caller["read"], never>>,',
      '  Assert<Equal<Extract<keyof typeof dependent.deps.sibling.service, "contract" | "definition" | "construct">, never>>,',
      "  Assert<Equal<ServiceClients<typeof siblingUses>['workItems'], typeof constructedSibling>>,",
      '  Assert<Equal<keyof typeof siblingUses, "workItems">>,',
      '  Assert<Equal<Extract<keyof ServiceUse, string>, "kind" | "serviceId" | "serviceInstance">>,',
      '  Assert<Equal<typeof siblingUse.kind, "service.use">>,',
      "  Assert<Equal<typeof selectedSiblingUse.serviceInstance, string | undefined>>,",
      '  Assert<Equal<Extract<keyof ServiceValues, "readServiceUse" | "readServiceExport">, never>>,',
      '  Assert<Equal<PackedWebDefinition["id"], "web.app.installed-web">>,',
      '  Assert<Equal<PackedWebDefinition["role"], "web">>,',
      '  Assert<Equal<PackedWebDefinition["surface"], "web/app">>,',
      '  Assert<Equal<PackedWebDefinition["routes"][0]["id"], "installed-web.index">>,',
      '  Assert<Equal<PackedWebDefinition["routes"][0]["path"], "/installed-web">>,',
      "  Assert<",
      "    Equal<",
      '      Awaited<ReturnType<PackedWebDefinition["routes"][0]["module"]>>,',
      '      { readonly mount: "installed-web" }',
      "    >",
      "  >,",
      "  Assert<",
      "    Equal<",
      '      Extract<keyof PackedWebDefinition["routes"][0], string>,',
      '      "id" | "path" | "module"',
      "    >",
      "  >,",
      '  Assert<Equal<PackedWebDefinition["resourceRequirements"], readonly []>>,',
      '  Assert<Equal<keyof PackedWebDefinition["services"], never>>,',
      "];",
      "",
    ].join("\n")
  );
  await writeFile(
    pluginImplementationConsumerPath,
    [
      'import "./service/impl";',
      "",
      'import { oc, type as schemaType } from "@orpc/contract";',
      'import { createRouterClient, implement as nativeImplement, ORPCError, os } from "@orpc/server";',
      'import { Effect as NativeEffect, Queue } from "effect";',
      'import type { WithEffectContext } from "@orpc/effect";',
      'import { Type } from "typebox";',
      'import { Effect as HabitatEffect } from "@habitat-ai/sdk/effect";',
      "import {",
      "  defineAsyncConsumerPlugin,",
      "  defineAsyncSchedulePlugin,",
      "  defineAsyncWorkflowPlugin,",
      "  defineConsumer,",
      "  defineSchedule,",
      "  defineWorkflow,",
      "  useService as useAsyncService,",
      "  type ServiceUses as AsyncServiceUses,",
      '} from "@habitat-ai/sdk/plugins/async";',
      'import { defineAsyncStepEffect, type AsyncStepExecutionContext } from "@habitat-ai/sdk/plugins/async/effect";',
      "import {",
      "  defineServerApiPlugin,",
      "  defineServerInternalPlugin,",
      "  implementServerApiPlugin,",
      "  implementServerInternalPlugin,",
      "  useService as useServerService,",
      "  useWorkflowDispatcher,",
      "  type ServerPluginContext,",
      "  type WorkflowDispatchResult,",
      "  type WorkflowEventSender,",
      "  type ServiceUses as ServerServiceUses,",
      '} from "@habitat-ai/sdk/plugins/server";',
      'import { defineRuntimeResource, requireResource } from "@habitat-ai/sdk/runtime/resources";',
      'import { RuntimeSchema } from "@habitat-ai/sdk/runtime/schema";',
      'import { defineService, sealService, useService as useServiceFace, type ServiceUse, type ServiceClients } from "@habitat-ai/sdk/service";',
      "",
      "type Equal<TLeft, TRight> =",
      "  (<T>() => T extends TLeft ? 1 : 2) extends",
      "  (<T>() => T extends TRight ? 1 : 2)",
      "    ? (<T>() => T extends TRight ? 1 : 2) extends",
      "      (<T>() => T extends TLeft ? 1 : 2)",
      "      ? true",
      "      : false",
      "    : false;",
      "type Assert<T extends true> = T;",
      "",
      "let bodyRuns = 0;",
      "let serviceProjectionCalls = 0;",
      "let serviceBodyCalls = 0;",
      "let serviceChecks = 0;",
      "let permitted = true;",
      "const denials: string[] = [];",
      'const consumedService = defineService({ id: "installed-service", deps: {} });',
      "const refusals = { FORBIDDEN: {} };",
      "const consumedContract = oc.router({ read: oc.input(schemaType<string>()).output(schemaType<string>()).errors(refusals) });",
      'import { defineApp, defineProcessCatalog, defineEntrypoint, startApp } from "@habitat-ai/sdk/app";',
      'import { defineRuntimeProfile } from "@habitat-ai/sdk/runtime/profiles";',
      'import { defineServerLocalPlugin } from "@habitat-ai/sdk/plugins/server/local";',
      'import { createLocalHarness } from "@habitat-ai/sdk/runtime/harnesses/local";',
      "const serviceImplementation = nativeImplement(consumedContract).$context<WithEffectContext<never>>();",
      "const operations = serviceImplementation.router({ read: serviceImplementation.read.handler(({ input }) => { serviceBodyCalls++; return 'native:' + input; }) });",
      "const gate = os.$context<WithEffectContext<never>>().errors(refusals).middleware(({ next, errors }) => {",
      "  serviceChecks++;",
      "  if (!permitted) throw errors.FORBIDDEN();",
      "  return next();",
      "});",
      "const serviceRouter = serviceImplementation.use(gate).router(operations);",
      "const consumedExport = sealService(consumedService, {",
      "  view: { read: serviceRouter.read },",
      "  project: () => {",
      "    serviceProjectionCalls++;",
      "    return {};",
      "  },",
      "});",
      "const serviceUse = useServiceFace(consumedExport);",
      "const selectedServiceUse = useAsyncService(consumedExport, {",
      '  instance: "secondary",',
      "});",
      "const serviceColdCalls = [serviceProjectionCalls, serviceBodyCalls];",
      "const completion = Promise.withResolvers<string>();",
      "let serviceLazyCalls: number[] = [];",
      "const probe = defineServerLocalPlugin({",
      "  capability: 'installed', services: { selected: useServerService(consumedExport) },",
      "  subscribe: () => NativeEffect.acquireRelease(Queue.sliding<void>(1), Queue.shutdown),",
      "  run: ({ clients }) => NativeEffect.gen(function* () {",
      "    const held = clients.selected.withInvocation({});",
      "    const call = held.read('installed');",
      "    serviceLazyCalls = [serviceProjectionCalls, serviceBodyCalls];",
      "    if (!NativeEffect.isEffect(call)) throw new Error('SDK service value is not native Effect');",
      "    const first = yield* call;",
      "    permitted = false;",
      "    for (const attempt of [held.read('next'), clients.selected.withInvocation({}).read('fresh')]) {",
      "      const result = yield* NativeEffect.result(attempt);",
      "      const error = result._tag === 'Failure' && result.failure;",
      "      denials.push(error instanceof ORPCError && error.defined ? error.code : 'unexpected');",
      "    }",
      "    completion.resolve(first);",
      "  }),",
      "});",
      "const app = defineApp({ id: 'installed', plugins: [probe] });",
      "const { server } = defineProcessCatalog({ server: { id: 'server', roles: ['server'], harness: 'local' } });",
      "const entrypoint = defineEntrypoint({ id: 'probe', app, process: server,",
      "  profile: defineRuntimeProfile({ id: 'local', providers: [] }),",
      "  identity: { app: app.id, process: server.id, entrypoint: 'probe', deployment: 'installed', source: 'test' },",
      "});",
      "const started = await startApp(entrypoint, {",
      "  sources: { appRoot: process.cwd() },",
      "  integrations: [{ surface: 'server/local', harness: createLocalHarness({ id: 'local' }) }],",
      "  finalization: { policy: 'waitForNativeStop', deadlineMs: 1000 },",
      "});",
      "const deadline = setTimeout(() => completion.reject(new Error('Installed service did not run')), 5000);",
      "const serviceNativeResult = await completion.promise.finally(async () => { clearTimeout(deadline); await started.stop(); });",
      "const services = { workItems: serviceUse } as const satisfies",
      "  ServerServiceUses & AsyncServiceUses;",
      "const publicContract = oc.router({ sync: oc, promise: oc, effect: oc });",
      "const internalContract = oc.router({ sync: oc });",
      "const publicImplementation = implementServerApiPlugin(publicContract);",
      "const internalImplementation = implementServerInternalPlugin(internalContract);",
      "const publicRouter = publicImplementation.router({",
      "  sync: publicImplementation.sync.handler(() => {",
      "    bodyRuns += 1;",
      '    return "sync";',
      "  }),",
      "  promise: publicImplementation.promise.handler(async () => {",
      "    bodyRuns += 1;",
      '    return Promise.resolve("promise");',
      "  }),",
      "  effect: publicImplementation.effect.effect(function* () {",
      "    bodyRuns += 1;",
      '    return yield* NativeEffect.succeed("effect");',
      "  }),",
      "});",
      "const internalRouter = internalImplementation.router({",
      "  sync: internalImplementation.sync.handler(() => {",
      "    bodyRuns += 1;",
      '    return "internal";',
      "  }),",
      "});",
      "const publicClient = createRouterClient(publicRouter, { context: {} });",
      "const internalClient = createRouterClient(internalRouter, { context: {} });",
      "const operationOutcomes = {",
      "  effect: await publicClient.effect(),",
      "  internal: await internalClient.sync(),",
      "  promise: await publicClient.promise(),",
      "  sync: await publicClient.sync(),",
      "};",
      "",
      "const createServerApiPlugin = defineServerApiPlugin.factory()({",
      '  capability: "installed-candidate",',
      '  routeBase: "/installed-candidate",',
      "  services,",
      "  api: () => publicRouter,",
      "});",
      "const createServerInternalPlugin = defineServerInternalPlugin.factory()({",
      '  capability: "installed-candidate",',
      '  routeBase: "/installed-candidate-internal",',
      "  services,",
      "  internal: () => internalRouter,",
      "});",
      "const serverApiPlugin = createServerApiPlugin();",
      "const serverInternalPlugin = createServerInternalPlugin();",
      "",
      "const asyncStep = defineAsyncStepEffect({",
      '  id: "installed-candidate-step",',
      "  policy: {},",
      "  effect: ({ event, clients, resources, telemetry, execution }) => {",
      "    void event;",
      "    void clients;",
      "    void resources;",
      "    void telemetry;",
      "    void execution;",
      "    bodyRuns += 1;",
      "    return HabitatEffect.succeed({ accepted: true as const });",
      "  },",
      "});",
      "const payloadSchema = RuntimeSchema.fromTypeBox(",
      "  Type.Object({ value: Type.String() })",
      ");",
      "const workflow = defineWorkflow({",
      '  id: "installed-candidate-workflow",',
      '  eventName: "installed.candidate.workflow.requested",',
      "  inputSchema: payloadSchema,",
      "  steps: [asyncStep],",
      "  run: () => undefined,",
      "});",
      "const schedule = defineSchedule({",
      '  id: "installed-candidate-schedule",',
      '  cron: "0 0 * * *",',
      "  steps: [asyncStep],",
      "  run: () => undefined,",
      "});",
      "const consumer = defineConsumer({",
      '  id: "installed-candidate-consumer",',
      '  eventName: "installed.candidate.requested",',
      "  eventSchema: payloadSchema,",
      "  steps: [asyncStep],",
      "  run: () => undefined,",
      "});",
      "const workflowPlugin = defineAsyncWorkflowPlugin.factory()({",
      '  capability: "installed-candidate",',
      "  services,",
      "  workflows: [workflow],",
      "})();",
      'const admissionClient = defineRuntimeResource<"installed.admission-client", WorkflowEventSender>({ id: "installed.admission-client", title: "Admission", purpose: "Peer-free event submission contract" });',
      'const otherWorkflow = defineWorkflow({ ...workflow, id: "other-workflow" });',
      'const admissionRequirement = requireResource({ resource: admissionClient, instance: "east", reason: "Named workflow admission" });',
      "const workflowUses = { submissions: useWorkflowDispatcher(workflowPlugin, { workflows: [workflow], client: admissionRequirement }) };",
      "const admissionApi = defineServerApiPlugin.factory()({",
      '  capability: "installed-admission", routeBase: "/admission", services, workflows: workflowUses,',
      "  api: () => publicRouter,",
      "})();",
      "const admissionInternal = defineServerInternalPlugin.factory()({",
      '  capability: "installed-admission", routeBase: "/admission-internal", services, workflows: workflowUses,',
      "  internal: () => internalRouter,",
      "})();",
      "function admissionTypeProof(context: ServerPluginContext<typeof services, typeof workflowUses>) {",
      '  const sent = context.workflows.submissions.send(workflow, { value: "accepted" }, { id: "source-event" });',
      "  const result: Promise<WorkflowDispatchResult> = sent;",
      "  // @ts-expect-error Workflow payload remains schema-inferred.",
      "  context.workflows.submissions.send(workflow, { value: 1 });",
      "  // @ts-expect-error An undeclared dispatcher name is unavailable.",
      "  context.workflows.other.send(workflow, { value: 'accepted' });",
      "  // @ts-expect-error Native event options require a string id.",
      "  context.workflows.submissions.send(workflow, { value: 'accepted' }, { id: 1 });",
      "  // @ts-expect-error Schedule definitions are not workflow admission targets.",
      "  context.workflows.submissions.send(schedule, { value: 'accepted' });",
      "  // @ts-expect-error Workflows outside the selected target cannot be sent.",
      "  context.workflows.submissions.send(otherWorkflow, { value: 'accepted' });",
      "  // @ts-expect-error Target membership is checked while declaring the use too.",
      "  useWorkflowDispatcher(workflowPlugin, { workflows: [otherWorkflow], client: admissionRequirement });",
      "  // @ts-expect-error A dispatcher must select a nonempty workflow subset.",
      "  useWorkflowDispatcher(workflowPlugin, { workflows: [], client: admissionRequirement });",
      "  // @ts-expect-error Optional client requirements cannot back admission.",
      "  useWorkflowDispatcher(workflowPlugin, { workflows: [workflow], client: requireResource({ resource: admissionClient, reason: 'optional', optional: true }) });",
      "  return result;",
      "}",
      "void admissionTypeProof;",
      "const schedulePlugin = defineAsyncSchedulePlugin.factory()({",
      '  capability: "installed-candidate",',
      "  services,",
      "  schedules: [schedule],",
      "})();",
      "const consumerPlugin = defineAsyncConsumerPlugin.factory()({",
      '  capability: "installed-candidate",',
      "  services,",
      "  consumers: [consumer],",
      "})();",
      "",
      "export type InstalledPluginTypeOracle = readonly [",
      '  Assert<Equal<keyof typeof admissionApi.workflows, "submissions">>,',
      '  Assert<Equal<keyof typeof admissionInternal.workflows, "submissions">>,',
      '  Assert<Equal<keyof WorkflowDispatchResult, "eventIds">>,',
      '  Assert<Equal<WorkflowDispatchResult["eventIds"], readonly string[]>>,',
      "  Assert<Equal<typeof implementServerApiPlugin, typeof nativeImplement>>,",
      "  Assert<Equal<typeof implementServerInternalPlugin, typeof nativeImplement>>,",
      '  Assert<Equal<typeof serverApiPlugin.id, "server.api.installed-candidate">>,',
      '  Assert<Equal<typeof serverInternalPlugin.id, "server.internal.installed-candidate">>,',
      '  Assert<Equal<typeof workflow.kind, "async.workflow">>,',
      '  Assert<Equal<typeof schedule.kind, "async.schedule">>,',
      '  Assert<Equal<typeof consumer.kind, "async.consumer">>,',
      '  Assert<Equal<typeof asyncStep.kind, "async.step-effect">>,',
      "  Assert<Equal<Parameters<typeof asyncStep.effect>[0], AsyncStepExecutionContext>>,",
      '  Assert<Equal<keyof typeof serverApiPlugin.services, "workItems">>,',
      '  Assert<Equal<keyof typeof workflowPlugin.services, "workItems">>,',
      '  Assert<Equal<Extract<keyof ServiceUse, string>, "kind" | "serviceId" | "serviceInstance">>,',
      '  Assert<Equal<typeof serviceUse.kind, "service.use">>,',
      "  Assert<",
      "    Equal<",
      "      keyof ReturnType<ServiceClients<typeof serverApiPlugin.services>['workItems']['withInvocation']>,",
      "      'read'",
      "    >",
      "  >,",
      "  Assert<",
      "    Equal<",
      "      keyof ReturnType<ServiceClients<typeof workflowPlugin.services>['workItems']['withInvocation']>,",
      "      'read'",
      "    >",
      "  >,",
      "];",
      "",
      "console.log(",
      "  JSON.stringify({",
      "    bodyRuns,",
      "    declarations: {",
      "      consumer: consumer.kind,",
      "      schedule: schedule.kind,",
      "      step: asyncStep.kind,",
      "      workflow: workflow.kind,",
      "    },",
      "    factories: {",
      "      asyncConsumer: consumerPlugin.id,",
      "      asyncSchedule: schedulePlugin.id,",
      "      asyncWorkflow: workflowPlugin.id,",
      "      serverApi: serverApiPlugin.id,",
      "      serverInternal: serverInternalPlugin.id,",
      "    },",
      "    nativeImplementers:",
      "      implementServerApiPlugin === nativeImplement &&",
      "      implementServerInternalPlugin === nativeImplement,",
      "    operationOutcomes,",
      "    sealedService: { coldCalls: serviceColdCalls, lazyCalls: serviceLazyCalls, finalCalls: [serviceProjectionCalls, serviceBodyCalls], checks: serviceChecks, denials, result: serviceNativeResult, keys: Reflect.ownKeys(consumedExport).map(String).sort(), frozen: Object.isFrozen(consumedExport) },",
      "    serviceUse: {",
      "      frozen: Object.isFrozen(serviceUse),",
      "      helperIdentity:",
      "        useServiceFace === useServerService && useServerService === useAsyncService,",
      "      json: JSON.parse(JSON.stringify(serviceUse)),",
      "      keys: Object.keys(serviceUse).sort(),",
      "      selectedInstance: selectedServiceUse.serviceInstance,",
      "      selectedKeys: Object.keys(selectedServiceUse).sort(),",
      "    },",
      "    serviceMapRetention: {",
      "      asyncConsumer: consumerPlugin.services.workItems === serviceUse,",
      "      asyncSchedule: schedulePlugin.services.workItems === serviceUse,",
      "      asyncWorkflow: workflowPlugin.services.workItems === serviceUse,",
      "      serverApi: serverApiPlugin.services.workItems === serviceUse,",
      "      serverInternal: serverInternalPlugin.services.workItems === serviceUse,",
      "    },",
      "    officialEffectMethods: {",
      "      api: typeof publicImplementation.effect.effect,",
      "      internal: typeof internalImplementation.sync.effect,",
      "    },",
      "    routerKeys: {",
      "      api: Object.keys(publicRouter).sort(),",
      "      internal: Object.keys(internalRouter).sort(),",
      "    },",
      "  })",
      ");",
      "",
    ].join("\n")
  );
  const portsFixture = await prepareInstalledServicePorts(serviceRoot, serviceGuide);
  const typechecked = await run(
    nx,
    ["run", "@fixture/greeting-service:typecheck", "--outputStyle=static"],
    { cwd: consumerRoot, env: { PATH: fixturePath }, timeoutMs: 120_000 }
  ).finally(() => rm(portsFixture, { recursive: true, force: true }));
  const constructedPlugins = await run("bun", [pluginImplementationConsumerPath], {
    cwd: serviceRoot,
    timeoutMs: 60_000,
  });
  await rm(telemetryTypeConsumerPath);
  await rm(runtimeTypeConsumerPath);
  await rm(pluginImplementationConsumerPath);
  const effectEnabledPolicy = await run(
    nx,
    ["run", "@fixture/greeting-service:check:policy", "--outputStyle=static", "--skipNxCache"],
    { cwd: consumerRoot, env: { PATH: fixturePath }, timeoutMs: 120_000 }
  );
  const selectedClient = serviceGuide
    .split(/^### Give managed callers different operations\r?$/mu)[1]
    ?.split(/^### /mu, 1)[0]
    ?.match(/^```ts\r?\n([\s\S]+?)^```\r?$/mu)?.[1];
  if (!selectedClient)
    throw new Error("Missing two-client example in the installed author-service.md.");
  await assertPackedServiceClients(
    serviceRoot,
    acceptanceRoot,
    () => checkSelectedServiceClients(nx, fixturePath),
    run,
    selectedClient
  );
  await writeFile(serviceImplementationPath, generatedServiceImplementation);
  await writeFile(servicePackagePath, generatedServiceManifest);
  const restoredGeneratedService = await run("bun", ["install", "--ignore-scripts"], {
    cwd: consumerRoot,
    timeoutMs: 120_000,
  });
  expect(typechecked, `${typechecked.stdout}\n${typechecked.stderr}`).toMatchObject({
    exitCode: 0,
  });
  expect(constructedPlugins, constructedPlugins.stderr || constructedPlugins.stdout).toMatchObject({
    exitCode: 0,
    stderr: "",
  });
  expect(
    effectEnabledPolicy,
    `${effectEnabledPolicy.stdout}\n${effectEnabledPolicy.stderr}`
  ).toMatchObject({ exitCode: 0 });
  expect(JSON.parse(constructedPlugins.stdout)).toEqual({
    bodyRuns: 4,
    declarations: {
      consumer: "async.consumer",
      schedule: "async.schedule",
      step: "async.step-effect",
      workflow: "async.workflow",
    },
    factories: {
      asyncConsumer: "async.consumer.installed-candidate",
      asyncSchedule: "async.schedule.installed-candidate",
      asyncWorkflow: "async.workflow.installed-candidate",
      serverApi: "server.api.installed-candidate",
      serverInternal: "server.internal.installed-candidate",
    },
    nativeImplementers: true,
    operationOutcomes: {
      effect: "effect",
      internal: "internal",
      promise: "promise",
      sync: "sync",
    },
    sealedService: {
      coldCalls: [0, 0],
      lazyCalls: [1, 0],
      finalCalls: [1, 1],
      checks: 3,
      denials: ["FORBIDDEN", "FORBIDDEN"],
      result: "native:installed",
      keys: ["kind", "serviceId"],
      frozen: true,
    },
    serviceUse: {
      frozen: true,
      helperIdentity: true,
      json: { kind: "service.use", serviceId: "installed-service" },
      keys: ["kind", "serviceId"],
      selectedInstance: "secondary",
      selectedKeys: ["kind", "serviceId", "serviceInstance"],
    },
    serviceMapRetention: {
      asyncConsumer: true,
      asyncSchedule: true,
      asyncWorkflow: true,
      serverApi: true,
      serverInternal: true,
    },
    officialEffectMethods: { api: "function", internal: "function" },
    routerKeys: {
      api: ["effect", "promise", "sync"],
      internal: ["sync"],
    },
  });
  expect(
    restoredGeneratedService,
    restoredGeneratedService.stderr || restoredGeneratedService.stdout
  ).toMatchObject({ exitCode: 0 });

  // The packed-client fixture removed dist. Prove the caller can check the
  // restored plain service without relying on a previous build.
  await expect(lstat(path.join(serviceRoot, "dist"))).rejects.toMatchObject({ code: "ENOENT" });
  const profile = path.join(acceptanceRoot, "caller-check.json");
  const publicCheck = await run(
    nx,
    ["run", "@fixture/caller:check", "--outputStyle=static", "--skipNxCache"],
    { cwd: consumerRoot, env: { PATH: fixturePath, NX_PROFILE: profile }, timeoutMs: 120_000 }
  );
  expect(publicCheck, `${publicCheck.stdout}\n${publicCheck.stderr}`).toMatchObject({
    exitCode: 0,
  });
  const tasks = JSON.parse(await readFile(profile, "utf8"));
  for (const name of [
    "habitat:lint",
    "@fixture/greeting-service:typecheck",
    "@fixture/greeting-service:diagnostics:effect",
    "@fixture/greeting-service:check:boundaries",
    "@fixture/greeting-service:check:policy",
    "@fixture/greeting-service:check",
    "@fixture/caller:check:boundaries",
    "@fixture/caller:check",
  ]) {
    expect(tasks, name).toContainEqual(
      expect.objectContaining({ name, args: expect.objectContaining({ status: "success" }) })
    );
  }
  for (const id of serviceRules) {
    expect(publicCheck.stdout).toContain(`"ruleId": "${id}"`);
  }

  const staleOutput = path.join(serviceRoot, "dist/stale.js");
  for (let attempt = 0; attempt < 2; attempt++) {
    await mkdir(path.dirname(staleOutput), { recursive: true });
    await writeFile(staleOutput, "throw new Error('stale');\n");
    const built = await run(
      nx,
      ["run", "@fixture/greeting-service:build", "--outputStyle=static", "--skipNxCache"],
      { cwd: consumerRoot, env: { PATH: fixturePath }, timeoutMs: 120_000 }
    );
    expect(built.exitCode, built.stdout + built.stderr).toBe(0);
    await expect(lstat(staleOutput)).rejects.toMatchObject({ code: "ENOENT" });
    const outputs = await readdir(path.join(serviceRoot, "dist"));
    expect(outputs).toEqual(expect.arrayContaining(["client.js", "client.d.ts"]));
    const files = await readdir(serviceRoot);
    expect(files.filter((file) => file.endsWith(".tsbuildinfo"))).toEqual([]);
  }

  const coldClient = path.join(callerRoot, "cold-service-client.mjs");
  await writeFile(
    coldClient,
    [
      'import { createClient } from "@fixture/greeting-service/client";',
      "const client = createClient({ config: {}, deps: { greeting: {} }, scope: {} });",
      "const native = await client.greeting.greet({});",
      "console.log(JSON.stringify({ native }));",
      "",
    ].join("\n")
  );
  const invoked = await run("bun", [coldClient], { cwd: callerRoot, timeoutMs: 60_000 });
  expect(invoked, invoked.stderr || invoked.stdout).toMatchObject({
    exitCode: 0,
    stderr: "",
    stdout: '{"native":{}}\n',
  });

  // Check the actual post-build inventory, then challenge the same installed rule.
  const checkStructure = async (unexpected: string[]) => {
    const result = await run(
      path.join(consumerRoot, "node_modules/.bin/habitat"),
      ["check", "--owner", "@fixture/greeting-service", "--rule", "service_v12_structure"],
      { cwd: consumerRoot }
    );
    const ok = unexpected.length === 0;
    expect(result.exitCode, result.stdout + result.stderr).toBe(ok ? 0 : 1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok,
      applications: [
        {
          ruleId: "service_v12_structure",
          status: ok ? "pass" : "fail",
          disposition: { kind: "evaluated" },
          findings: ok
            ? []
            : expect.arrayContaining(
                unexpected.map((child) =>
                  expect.objectContaining({
                    code: "unexpected-child",
                    path: `services/greeting/${child}`,
                  })
                )
              ),
        },
      ],
    });
  };
  await checkStructure([]);
  const children = ["tsconfig.build.tsbuildinfo", "unexpected.ts"];
  try {
    for (const child of children) await writeFile(path.join(serviceRoot, child), "stale\n");
    await checkStructure(children);
  } finally {
    for (const child of children) await rm(path.join(serviceRoot, child), { force: true });
  }

  await writeFile(callerSourcePath, 'import "../../../services/greeting/src/service/router.ts";\n');
  try {
    const rejectedPrivateImport = await run(
      nx,
      ["run", "@fixture/caller:check", "--outputStyle=static", "--skipNxCache"],
      { cwd: consumerRoot, env: { PATH: fixturePath }, timeoutMs: 120_000 }
    );
    expect(rejectedPrivateImport.exitCode).not.toBe(0);
    expect(`${rejectedPrivateImport.stdout}\n${rejectedPrivateImport.stderr}`).toContain(
      "Projects cannot be imported by a relative or absolute path"
    );
  } finally {
    await writeFile(callerSourcePath, publicClientImport);
  }
}

async function listGeneratedServiceFiles(
  root: string,
  relativeRoot = ""
): Promise<readonly string[]> {
  const entries = await readdir(path.join(root, relativeRoot), { withFileTypes: true });
  const files = await Promise.all(
    entries.map(async (entry) => {
      if (relativeRoot === "" && entry.name === "node_modules") return [];
      const relativePath = path.posix.join(relativeRoot, entry.name);
      if (entry.isDirectory()) return listGeneratedServiceFiles(root, relativePath);
      if (entry.isFile()) return [relativePath];
      throw new Error(`Unexpected generated service entry: ${relativePath}`);
    })
  );
  return files.flat().sort();
}

async function listFiles(root: string, relativeRoot = ""): Promise<readonly string[]> {
  const entries = await readdir(path.join(root, relativeRoot), { withFileTypes: true });
  const files = await Promise.all(
    entries.map(async (entry) => {
      const relativePath = path.posix.join(relativeRoot, entry.name);
      if (entry.isDirectory()) return listFiles(root, relativePath);
      if (entry.isFile()) return [relativePath];
      throw new Error(`Unexpected non-file blueprint entry: ${relativePath}`);
    })
  );
  return files.flat().sort();
}

async function sha256File(filePath: string): Promise<string> {
  return createHash("sha256")
    .update(await readFile(filePath))
    .digest("hex");
}

async function sha256FileSet(root: string, relativePaths: readonly string[]): Promise<string> {
  const hash = createHash("sha256");
  for (const relativePath of [...relativePaths].sort()) {
    hash.update(relativePath);
    hash.update("\0");
    hash.update(await readFile(path.join(root, relativePath)));
    hash.update("\0");
  }
  return hash.digest("hex");
}

async function packPublicProducts(): Promise<
  ReadonlyMap<PublicProduct["name"], PackedCandidateArtifact>
> {
  const packedProducts = new Map<PublicProduct["name"], PackedCandidateArtifact>();
  if (publishedRegistryVersion !== undefined) return packedProducts;

  const destination = path.join(acceptanceRoot, "packages");
  for (const product of products) {
    const productRoot = path.join(workspaceRoot, product.root);
    const expectedPath = path.join(destination, product.filename);
    const packed = await run(
      "bun",
      ["pm", "pack", "--ignore-scripts", "--quiet", "--destination", destination],
      { cwd: productRoot }
    );
    if (packed.exitCode !== 0) {
      throw new Error(`Could not pack ${product.name}: ${packed.stderr || packed.stdout}`);
    }
    const outputLines = packed.stdout
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    if (outputLines.length !== 1) {
      throw new Error(`bun pm pack returned unexpected ${product.name} output: ${packed.stdout}`);
    }
    const reportedPath = await realpath(path.resolve(productRoot, outputLines[0] ?? ""));
    if (reportedPath !== expectedPath || path.basename(reportedPath) !== product.filename) {
      throw new Error(
        `bun pm pack wrote ${reportedPath} instead of expected ${expectedPath} for ${product.name}.`
      );
    }
    const bytes = await readFile(expectedPath);
    if (bytes.length === 0) {
      throw new Error(`bun pm pack wrote an empty archive for ${product.name}: ${expectedPath}`);
    }
    const integrity = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
    packedProducts.set(product.name, {
      bytes,
      integrity,
      path: expectedPath,
    });
  }

  const packedFilenames = (await readdir(destination)).sort();
  const expectedFilenames = products.map((product) => product.filename).sort();
  if (
    packedFilenames.length !== expectedFilenames.length ||
    packedFilenames.some((name, index) => name !== expectedFilenames[index])
  ) {
    throw new Error(
      `Expected packed archives ${expectedFilenames.join(", ")}; found ${packedFilenames.join(", ")}.`
    );
  }
  return packedProducts;
}

async function startCandidateRegistry(): Promise<string> {
  const config = path.join(acceptanceRoot, "registry.config.yml");
  await writeFile(
    config,
    JSON.stringify({
      storage: path.join(acceptanceRoot, "registry"),
      uplinks: {},
      packages: {
        // Candidate artifacts enter Verdaccio; public dependency traffic bypasses it.
        "@habitat-ai/*": {
          access: "$all",
          publish: "$authenticated",
          unpublish: "$authenticated",
        },
      },
      log: { format: "pretty", level: "warn", type: "stdout" },
      publish: { allow_offline: true },
    }),
    { flag: "wx" }
  );
  const registry: Server = await runServer(config);
  localRegistry = registry;
  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => reject(error);
    registry.once("error", onError);
    registry.listen(0, "127.0.0.1", () => {
      registry.off("error", onError);
      resolve();
    });
  });
  const address = registry.address();
  if (address === null || typeof address === "string") {
    throw new Error("Verdaccio did not bind a local TCP address.");
  }
  const registryUrl = `http://127.0.0.1:${address.port}`;
  const npmConfig = path.join(acceptanceRoot, "runtime", "config", ".npmrc");
  await writeFile(
    npmConfig,
    [`registry=${PUBLIC_NPM_REGISTRY}/`, `@habitat-ai:registry=${registryUrl}/`, ""].join("\n")
  );
  process.env.NPM_CONFIG_USERCONFIG = npmConfig;
  delete process.env.NPM_CONFIG_REGISTRY;
  delete process.env.NPM_CONFIG_TOKEN;
  delete process.env.npm_config_registry;
  delete process.env.npm_config_token;
  delete process.env.BUN_CONFIG_REGISTRY;
  delete process.env.BUN_CONFIG_TOKEN;
  return registryUrl;
}

async function stopCandidateRegistry(): Promise<void> {
  const registry = localRegistry;
  localRegistry = undefined;
  if (registry === undefined || !registry.listening) return;
  await new Promise<void>((resolve, reject) => {
    registry.close((error) => {
      if (error !== undefined) reject(error);
      else resolve();
    });
    registry.closeAllConnections();
  });
}

function boundLoopbackRegistryOrigin(): string {
  const address = localRegistry?.listening ? localRegistry.address() : null;
  if (
    address === null ||
    typeof address === "string" ||
    address.address !== "127.0.0.1" ||
    !Number.isInteger(address.port) ||
    address.port <= 0
  ) {
    throw new Error("Local Verdaccio registry is not listening on a loopback 127.0.0.1 port.");
  }
  return `http://127.0.0.1:${address.port}`;
}

function assertLoopbackPublishRegistry(registryUrl: string): string {
  const expectedEndpoint = boundLoopbackRegistryOrigin();
  if (registryUrl.length === 0 || registryUrl !== expectedEndpoint) {
    throw new Error(
      `Refusing to publish candidate tarballs to unexpected registry ${registryUrl}; expected ${expectedEndpoint}.`
    );
  }
  return expectedEndpoint;
}

async function assertCandidateLockfile(root: string, only?: "sdk"): Promise<void> {
  if (publishedRegistryVersion !== undefined) return;

  const expectedOrigin = boundLoopbackRegistryOrigin();
  const lockPath = path.join(root, "bun.lock");
  const parsed = ts.parseConfigFileTextToJson(lockPath, await readFile(lockPath, "utf8"));
  expect(parsed.error, `${lockPath} must contain valid JSONC.`).toBeUndefined();
  const lockfile = parsed.config as unknown;
  expect(
    typeof lockfile === "object" && lockfile !== null && !Array.isArray(lockfile),
    `${lockPath} must parse to an object.`
  ).toBe(true);
  const packages = (lockfile as Readonly<Record<string, unknown>>).packages;
  expect(
    typeof packages === "object" && packages !== null && !Array.isArray(packages),
    `${lockPath} must contain a packages map.`
  ).toBe(true);
  const packageEntries = Object.entries(packages as Readonly<Record<string, unknown>>);

  for (const product of products) {
    if (only === "sdk" && product.name !== "@habitat-ai/sdk") continue;
    const tarballBytes = await readFile(path.join(acceptanceRoot, "packages", product.filename));
    const expectedIntegrity = `sha512-${createHash("sha512").update(tarballBytes).digest("base64")}`;
    const expectedResolved = `${product.name}@${product.version}`;
    const matches = packageEntries.filter(
      ([key, value]) =>
        key === product.name ||
        key.endsWith(`/${product.name}`) ||
        (Array.isArray(value) &&
          typeof value[0] === "string" &&
          value[0].startsWith(`${product.name}@`))
    );
    expect(matches.length, `${lockPath} must lock ${product.name}.`).toBeGreaterThanOrEqual(1);
    for (const [key, entry] of matches) {
      expect(Array.isArray(entry), `${lockPath}:${key} must be a tuple.`).toBe(true);
      const tuple = entry as readonly unknown[];
      expect(
        tuple.length,
        `${lockPath}:${key} must include resolved metadata and integrity.`
      ).toBeGreaterThanOrEqual(4);
      expect(tuple[0], `${lockPath}:${key} resolved identity`).toBe(expectedResolved);
      expect(typeof tuple[1], `${lockPath}:${key} tarball URL`).toBe("string");
      expect(tuple[1], `${lockPath}:${key} tarball URL`).not.toBe("");
      expect(new URL(tuple[1] as string).origin, `${lockPath}:${key} registry origin`).toBe(
        expectedOrigin
      );
      expect(tuple[3], `${lockPath}:${key} SHA-512 integrity`).toBe(expectedIntegrity);
    }
  }
}

async function publishCandidateProducts(
  registryUrl: string,
  packedProducts: ReadonlyMap<PublicProduct["name"], PackedCandidateArtifact>
): Promise<void> {
  const loopbackRegistryUrl = assertLoopbackPublishRegistry(registryUrl);
  const loopbackHost = new URL(loopbackRegistryUrl).host;
  // Verdaccio 7 validates bearer tokens. Only the private publisher needs one.
  const name = "habitat-" + randomUUID();
  const registration = await fetch(`${loopbackRegistryUrl}/-/user/org.couchdb.user:${name}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name, password: randomUUID() }),
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (!registration.ok)
    throw new Error(`Local registry user creation failed (${registration.status}).`);
  const user: unknown = await registration.json();
  if (
    !user ||
    typeof user !== "object" ||
    !("token" in user) ||
    typeof user.token !== "string" ||
    !user.token ||
    /\s/.test(user.token)
  ) {
    throw new Error("Expected a token from the local registry.");
  }
  const publishRoot = path.join(acceptanceRoot, "runtime", "publish");
  const publishNpmrc = path.join(publishRoot, ".npmrc");
  await mkdir(path.join(publishRoot, "bin"), { recursive: true });
  await writeFile(
    path.join(publishRoot, "package.json"),
    `${JSON.stringify({ name: "habitat-local-acceptance-publisher", private: true }, null, 2)}\n`
  );
  await writeFile(
    publishNpmrc,
    [
      `registry=${loopbackRegistryUrl}/`,
      `@habitat-ai:registry=${loopbackRegistryUrl}/`,
      `//${loopbackHost}/:_authToken=${user.token}`,
      "",
    ].join("\n"),
    { mode: 0o600 }
  );
  // Copy only the reviewed CLI bin entrypoint so Bun's cwd bin check stays silent; upload uses artifact.path.
  await cp(
    path.join(workspaceRoot, "apps/habitat/bin/run.js"),
    path.join(publishRoot, "bin/run.js")
  );
  for (const product of products) {
    const artifact = packedProducts.get(product.name);
    if (artifact === undefined) {
      throw new Error(`Missing packed candidate tarball for ${product.name}.`);
    }
    const diskBytes = await readFile(artifact.path);
    if (!diskBytes.equals(artifact.bytes)) {
      throw new Error(`Packed candidate tarball changed on disk before publish: ${artifact.path}`);
    }
    const published = await run(
      "bun",
      [
        "publish",
        artifact.path,
        "--access",
        "public",
        // Prereleases need an explicit tag; this registry is strictly loopback-only.
        "--tag",
        "latest",
        "--ignore-scripts",
        `--registry=${loopbackRegistryUrl}`,
      ],
      {
        cwd: publishRoot,
        env: {
          NPM_CONFIG_USERCONFIG: publishNpmrc,
          XDG_CONFIG_HOME: publishRoot,
        },
        timeoutMs: 120_000,
      }
    );
    if (published.exitCode !== 0) {
      throw new Error(
        `Could not publish candidate ${product.name}: ${published.stderr || published.stdout}`
      );
    }
    if (`${published.stdout}\n${published.stderr}`.includes("does not exist")) {
      throw new Error(
        `bun publish emitted an unexpected missing-file warning for ${product.name}: ${published.stderr || published.stdout}`
      );
    }
    const metadataResponse = await fetch(
      `${loopbackRegistryUrl}/${encodeURIComponent(product.name)}`,
      { redirect: "error" }
    );
    if (!metadataResponse.ok) {
      throw new Error(
        `Loopback registry did not serve metadata for ${product.name} (HTTP ${metadataResponse.status}).`
      );
    }
    const metadata = (await metadataResponse.json()) as {
      readonly versions?: Readonly<
        Record<
          string,
          {
            readonly dist?: {
              readonly integrity?: unknown;
              readonly tarball?: unknown;
            };
            readonly name?: unknown;
            readonly version?: unknown;
          }
        >
      >;
    };
    const versionMetadata = metadata.versions?.[product.version];
    if (
      versionMetadata?.name !== product.name ||
      versionMetadata.version !== product.version ||
      versionMetadata.dist?.integrity !== artifact.integrity ||
      typeof versionMetadata.dist.tarball !== "string"
    ) {
      throw new Error(
        `Loopback registry metadata mismatch for ${product.name}@${product.version}.`
      );
    }
    const servedTarballUrl = new URL(versionMetadata.dist.tarball);
    if (servedTarballUrl.origin !== loopbackRegistryUrl) {
      throw new Error(
        `Loopback registry returned non-loopback tarball URL for ${product.name}: ${versionMetadata.dist.tarball}`
      );
    }
    const tarballResponse = await fetch(servedTarballUrl, { redirect: "error" });
    if (!tarballResponse.ok) {
      throw new Error(
        `Loopback registry did not serve tarball for ${product.name} (HTTP ${tarballResponse.status}).`
      );
    }
    const servedBytes = Buffer.from(await tarballResponse.arrayBuffer());
    if (!servedBytes.equals(artifact.bytes)) {
      throw new Error(`Loopback registry tarball bytes diverged for ${product.name}.`);
    }
  }
}

async function exportAcceptedCandidateHandoff(
  packedProducts: ReadonlyMap<PublicProduct["name"], PackedCandidateArtifact>
): Promise<void> {
  if (acceptanceExportDir === undefined || acceptanceExportCommit === undefined) {
    return;
  }
  await mkdir(acceptanceExportDir, { recursive: true });
  if ((await readdir(acceptanceExportDir)).length > 0) {
    throw new Error(`HABITAT_ACCEPTANCE_EXPORT_DIR must be empty: ${acceptanceExportDir}`);
  }
  const manifestPackages: Array<{
    filename: string;
    integrity: string;
    name: PublicProduct["name"];
    sha512Hex: string;
    size: number;
    version: string;
  }> = [];
  for (const product of products) {
    const artifact = packedProducts.get(product.name);
    if (artifact === undefined) {
      throw new Error(`Missing packed candidate tarball for ${product.name} during export.`);
    }
    const diskBytes = await readFile(artifact.path);
    if (!diskBytes.equals(artifact.bytes)) {
      throw new Error(`Packed candidate tarball changed on disk before export: ${artifact.path}`);
    }
    await writeFile(path.join(acceptanceExportDir, product.filename), artifact.bytes);
    manifestPackages.push({
      filename: product.filename,
      integrity: artifact.integrity,
      name: product.name,
      sha512Hex: createHash("sha512").update(artifact.bytes).digest("hex"),
      size: artifact.bytes.length,
      version: product.version,
    });
  }
  const manifest = {
    commit: acceptanceExportCommit,
    packages: manifestPackages,
    schemaVersion: 1,
    version: CANDIDATE_VERSION,
  };
  await writeFile(
    path.join(acceptanceExportDir, "release-manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`
  );
}

async function createConsumer(): Promise<void> {
  const devDependencies = { nx: "24.2.1" };
  const gritSubjectIds = [gritAcceptanceSubjectId(0), gritAcceptanceSubjectId(1)];
  const ignoredCompatibilitySubjectPath = "packages/grit-compatibility/src/ignored.ts";
  const files: Readonly<Record<string, string>> = {
    ".gitignore": [
      "node_modules/",
      "dist/",
      ".nx/",
      ".habitat/cache/",
      ignoredCompatibilitySubjectPath,
      "",
    ].join("\n"),
    ".habitat/blueprints/grit-acceptance/blueprint.toml": gritAcceptanceBlueprintToml(),
    ".habitat/blueprints/grit-acceptance/no-forbidden.md":
      "# No forbidden calls\n\n```grit\nlanguage js(typescript)\n`forbidden()`\n```\n",
    ".habitat/blueprints/grit-pattern/require_grit_compatibility_inventory_acceptance/baseline.json":
      "[]\n",
    ".habitat/blueprints/grit-pattern/require_grit_compatibility_inventory_acceptance/pattern.md":
      "# Require Grit Compatibility Inventory Acceptance\n\n```grit\nlanguage js(typescript)\n`forbidden()`\n```\n",
    ".habitat/blueprints/grit-pattern/require_grit_compatibility_inventory_acceptance/rule.json":
      gritCompatibilityInventoryAcceptanceRuleJson(),
    ".habitat/blueprints/root-pattern-acceptance/blueprint.toml":
      rootPatternAcceptanceBlueprintToml(),
    ".habitat/blueprints/root-pattern-acceptance/no-forbidden.md":
      "# No forbidden calls\n\n```grit\nlanguage js(typescript)\n`forbidden()`\n```\n",
    ".habitat/index.json": `${JSON.stringify(
      { schemaVersion: 2, ownerRoots: { habitat: "scripts/habitat" } },
      null,
      2
    )}\n`,
    "hook-check.mjs": `import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";

const root = new URL(".hook-check-repository/", import.meta.url);
mkdirSync(root, { recursive: true });
execFileSync("git", ["init", "--quiet"], { cwd: root });
execFileSync("git", ["config", "user.name", "nested-fixture"], { cwd: root });
`,
    "nx.json": "{}\n",
    "package.json": `${JSON.stringify(
      {
        name: "habitat-installed-consumer",
        private: true,
        type: "module",
        packageManager: "bun@1.5.0",
        workspaces: ["apps/*", "packages/*", "plugins/web/app/*", "services/*", "tools/*"],
        scripts: { check: "nx run-many -t check" },
        devDependencies,
      },
      null,
      2
    )}\n`,
    "packages/example/habitat.toml": instanceToml(),
    "packages/example/package.json": `${JSON.stringify(
      {
        name: "@fixture/package",
        private: true,
        version: "0.0.0",
        exports: { ".": "./src/index.ts" },
      },
      null,
      2
    )}\n`,
    "packages/example/project.json": `${JSON.stringify(
      {
        name: "@fixture/package",
        projectType: "library",
        sourceRoot: "packages/example/src",
      },
      null,
      2
    )}\n`,
    "packages/example/src/index.ts":
      "export const atLeast = (value: number, minimum: number) => value >= minimum;\n",
    "packages/example/tsconfig.json": `${JSON.stringify(
      {
        compilerOptions: {
          module: "NodeNext",
          moduleResolution: "NodeNext",
          strict: true,
          target: "ES2022",
        },
        include: ["src/**/*.ts"],
      },
      null,
      2
    )}\n`,
    ...Object.fromEntries(
      gritSubjectIds.map((id) => [`tools/grit-acceptance/src/${id}.ts`, "allowed();\n"])
    ),
    "tools/grit-acceptance/habitat.toml": gritAcceptanceInstanceToml(gritSubjectIds),
    "tools/grit-acceptance/package.json": `${JSON.stringify(
      { name: "@fixture/grit-acceptance", private: true, version: "0.0.0" },
      null,
      2
    )}\n`,
    "tools/grit-acceptance/project.json": `${JSON.stringify(
      {
        name: "@fixture/grit-acceptance",
        projectType: "library",
        sourceRoot: "tools/grit-acceptance/src",
      },
      null,
      2
    )}\n`,
    "packages/grit-compatibility/package.json": `${JSON.stringify(
      { name: "@fixture/grit-compatibility", private: true, version: "0.0.0" },
      null,
      2
    )}\n`,
    "packages/grit-compatibility/project.json": `${JSON.stringify(
      {
        name: "@fixture/grit-compatibility",
        projectType: "library",
        sourceRoot: "packages/grit-compatibility/src",
      },
      null,
      2
    )}\n`,
    [ignoredCompatibilitySubjectPath]: "forbidden();\n",
    "packages/grit-compatibility/src/visible.ts": "allowed();\n",
    "tools/root-pattern-acceptance/habitat.toml": rootPatternAcceptanceInstanceToml(),
    "tools/root-pattern-acceptance/package.json": `${JSON.stringify(
      { name: "@fixture/root-pattern-acceptance", private: true, version: "0.0.0" },
      null,
      2
    )}\n`,
    "tools/root-pattern-acceptance/project.json": `${JSON.stringify(
      {
        name: "@fixture/root-pattern-acceptance",
        projectType: "library",
        sourceRoot: "tools/root-pattern-acceptance/src",
      },
      null,
      2
    )}\n`,
    "tools/root-pattern-acceptance/src/included.ts": "allowed();\n",
    "tools/root-pattern-acceptance/test/excluded.ts": "forbidden();\n",
    "packages/resource-v2-acceptance/contract.ts":
      "export type AcceptanceResource = { readonly ready: true };\n",
    "packages/resource-v2-acceptance/habitat.toml": resourceV2AcceptanceInstanceToml(),
    "packages/resource-v2-acceptance/package.json": `${JSON.stringify(
      { name: "@fixture/resource-v2-acceptance", private: true, version: "0.0.0" },
      null,
      2
    )}\n`,
    "packages/resource-v2-acceptance/providers/acceptance/index.ts":
      "export const acceptanceProvider = { ready: true } as const;\n",
    "packages/resource-v2-acceptance/project.json": `${JSON.stringify(
      {
        name: "@fixture/resource-v2-acceptance",
        projectType: "library",
        sourceRoot: "packages/resource-v2-acceptance",
      },
      null,
      2
    )}\n`,
    "packages/resource-v2-acceptance/tsconfig.build.json": `${JSON.stringify(
      { extends: "./tsconfig.json", exclude: ["test"] },
      null,
      2
    )}\n`,
    "packages/resource-v2-acceptance/tsconfig.json": `${JSON.stringify(
      {
        compilerOptions: {
          module: "NodeNext",
          moduleResolution: "NodeNext",
          strict: true,
          target: "ES2022",
        },
        include: ["contract.ts", "providers/**/*.ts"],
      },
      null,
      2
    )}\n`,
    ...runtimeBootgraphAcceptanceFiles(),
    ...resourceV3AcceptanceFiles(),
    ...runtimeCompilerAcceptanceFiles(),
    ...runtimeDefinitionAcceptanceFiles(),
    ...runtimeDerivationAcceptanceFiles(),
    ...runtimeHarnessesAcceptanceFiles(4),
    ...runtimeHarnessesAcceptanceFiles(5),
    ...runtimeHarnessesAcceptanceFiles(6),
    ...runtimeHarnessesAcceptanceFiles(7),
    ...runtimePolicySuccessorAcceptanceFiles(),
    "tools/hook-check/project.json": `${JSON.stringify(
      {
        name: "@fixture/hook-check",
        root: "tools/hook-check",
        tags: ["type:tool", "role:acceptance-fixture"],
        targets: {
          check: {
            executor: "nx:run-commands",
            cache: false,
            options: { command: "node hook-check.mjs" },
          },
        },
      },
      null,
      2
    )}\n`,
    "tools/hook-check/src/index.ts": "export const customRoot = true;\n",
  };

  for (const [relativePath, contents] of Object.entries(files)) {
    const absolutePath = path.join(consumerRoot, relativePath);
    await mkdir(path.dirname(absolutePath), { recursive: true });
    await writeFile(absolutePath, contents);
  }
  await declareFixtureSources(
    consumerRoot,
    "tools/grit-acceptance/src",
    gritSubjectIds.map((id) => `${id}.ts`)
  );

  const initialized = await run("git", ["init", "--quiet"], { cwd: consumerRoot });
  if (initialized.exitCode !== 0) {
    throw new Error(`Could not initialize installed fixture: ${initialized.stderr}`);
  }
  const configured = await run("git", ["config", "user.name", "outer-fixture"], {
    cwd: consumerRoot,
  });
  if (configured.exitCode !== 0) {
    throw new Error(`Could not configure installed fixture: ${configured.stderr}`);
  }
}

async function installConsumer(): Promise<void> {
  const installed = await run("bun", ["install", "--ignore-scripts"], {
    cwd: consumerRoot,
    timeoutMs: 180_000,
  });
  if (installed.exitCode !== 0) {
    throw new Error(`Could not install bare Nx consumer: ${installed.stderr || installed.stdout}`);
  }
}

async function removeOwnedFixture(root: string): Promise<void> {
  const stats = await lstat(root);
  const canonical = await realpath(root);
  const basename = path.basename(canonical);
  const suffix = basename.slice(FIXTURE_PREFIX.length);
  if (
    !stats.isDirectory() ||
    stats.isSymbolicLink() ||
    canonical !== root ||
    path.dirname(canonical) !== temporaryParent ||
    !basename.startsWith(FIXTURE_PREFIX) ||
    suffix.length !== 6 ||
    !/^[A-Za-z0-9]+$/u.test(suffix)
  ) {
    throw new Error(`Refusing to remove unexpected installed-package fixture: ${root}`);
  }
  console.info(
    "Installed-package teardown: ownership validated; starting native recursive removal."
  );
  await rm(canonical, { recursive: true, force: false });
}

async function withInstalledOperation<A>(
  operation: (signal: AbortSignal) => Promise<A>
): Promise<A> {
  if (commandsClosed) throw new Error("Installed-package acceptance has closed command admission.");
  const parentSignal = commandSignal.getStore();
  parentSignal?.throwIfAborted();
  const controller = new AbortController();
  const abort = () => controller.abort(parentSignal?.reason);
  const settlement = commandSignal.run(controller.signal, () =>
    Promise.resolve().then(() => {
      controller.signal.throwIfAborted();
      return operation(controller.signal);
    })
  );
  const pending = {
    cancel: (reason: unknown) => controller.abort(reason),
    closed: settlement.then(
      () => undefined,
      () => undefined
    ),
  };
  pendingCommands.add(pending);
  parentSignal?.addEventListener("abort", abort, { once: true });
  if (parentSignal?.aborted) abort();
  try {
    return await settlement;
  } finally {
    parentSignal?.removeEventListener("abort", abort);
    pendingCommands.delete(pending);
  }
}

function defaultAcceptancePath(): string {
  return `${path.join(consumerRoot, "node_modules/.bin")}${path.delimiter}${process.env.PATH ?? ""}`;
}

function migrationFixturePath(root: string): string {
  return globalChildPath(path.join(root, "node_modules/.bin"), process.env.PATH);
}

function publicMigrationEnvironment() {
  // Bun keeps scoped registries above --registry, so historical installs use public-only config.
  return {
    BUN_CONFIG_REGISTRY: PUBLIC_NPM_REGISTRY,
    BUN_CONFIG_TOKEN: undefined,
    BUN_INSTALL_CACHE_DIR: path.join(acceptanceRoot, "runtime", "cache", "bun-public"),
    NPM_CONFIG_REGISTRY: PUBLIC_NPM_REGISTRY,
    NPM_CONFIG_TOKEN: undefined,
    NPM_CONFIG_USERCONFIG: path.join(acceptanceRoot, "runtime", "public-config", ".npmrc"),
    XDG_CONFIG_HOME: path.join(acceptanceRoot, "runtime", "public-config"),
    npm_config_registry: PUBLIC_NPM_REGISTRY,
    npm_config_token: undefined,
  };
}

function resolveBunExecutable(): string {
  const bun = execFileSync("bun", ["-e", "console.log(process.execPath)"], {
    cwd: workspaceRoot,
    encoding: "utf8",
  }).trim();
  if (!path.isAbsolute(bun)) throw new Error("Expected an absolute Bun executable path");
  return bun;
}

async function assertBunLockVersion(root: string): Promise<void> {
  const lockPath = path.join(root, "bun.lock");
  const parsed = ts.parseConfigFileTextToJson(lockPath, await readFile(lockPath, "utf8"));
  expect(parsed.error, `${lockPath} must contain valid JSONC.`).toBeUndefined();
  expect(parsed.config, lockPath).toMatchObject({ lockfileVersion: 2 });
}

async function installedProjects(
  nx: string,
  cwd: string,
  env?: NodeJS.ProcessEnv,
  timeoutMs = 120_000
): Promise<ProjectGraph["nodes"]> {
  const result = await run(nx, ["graph", "--file=stdout"], {
    cwd,
    ...(env ? { env } : {}),
    timeoutMs,
  });
  expect(result, result.stderr || result.stdout).toMatchObject({ exitCode: 0, stderr: "" });
  const { graph }: { graph: ProjectGraph } = JSON.parse(result.stdout);
  return graph.nodes;
}

async function assertMigrationVersions(
  root: string,
  productVersion: string,
  nxVersion: string
): Promise<void> {
  await assertBunLockVersion(root);
  await assertInstalledVersions(root, {
    "@habitat-ai/cli": productVersion,
    "@habitat-ai/sdk": productVersion,
    "@nx/workspace": nxVersion,
    nx: nxVersion,
  });
}

async function assertInstalledVersions(
  root: string,
  versions: Readonly<Record<string, string>>
): Promise<void> {
  for (const [name, version] of Object.entries(versions)) {
    const manifest = path.join(root, "node_modules", name, "package.json");
    expect(JSON.parse(await readFile(manifest, "utf8")), manifest).toMatchObject({ name, version });
  }
}

async function prepublicationMigrationGuardEnvironment(root: string): Promise<NodeJS.ProcessEnv> {
  const inheritedPath = migrationFixturePath(root);
  const guard = await preparePrepublicationMigrationGuardEnvironment({
    guardDir: process.env[HABITAT_ACCEPTANCE_NPM_GUARD_DIR_ENV],
    inheritedNodeOptions: process.env.NODE_OPTIONS,
    inheritedPath,
    publishedRegistryVersion,
    runtimeDir: path.join(acceptanceRoot, "runtime"),
  });
  const env = { PATH: inheritedPath, ...guard };
  const version = await run("bun", ["--version"], { cwd: root, env });
  expect(version, version.stderr || version.stdout).toMatchObject({ exitCode: 0 });
  expect(version.stdout.trim()).toBe("1.5.0");
  return env;
}

function timedStages(prefix: string | undefined) {
  return async (stage: string, ...command: Parameters<typeof run>): Promise<CommandResult> => {
    if (prefix === undefined) return run(...command);

    const label = `${prefix}: ${stage}`;
    const startedAt = performance.now();
    const elapsedMs = () => Math.round(performance.now() - startedAt);
    console.info(`${label} started.`);
    try {
      const result = await run(...command);
      console.info(`${label} closed after ${elapsedMs()}ms (exit ${result.exitCode}).`);
      return result;
    } catch (cause) {
      throw new Error(`${label} failed after ${elapsedMs()}ms.`, { cause });
    }
  };
}

async function run(
  executable: string,
  args: readonly string[],
  options: {
    readonly cwd?: string;
    readonly env?: NodeJS.ProcessEnv;
    readonly reportOutput?: (result: CommandResult) => void;
    readonly timeoutMs?: number;
  } = {}
): Promise<CommandResult> {
  if (commandsClosed) throw new Error("Installed-package acceptance has closed command admission.");
  const signal = commandSignal.getStore();
  signal?.throwIfAborted();
  const runtimeRoot = path.join(acceptanceRoot, "runtime");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    BUN_INSTALL_CACHE_DIR: path.join(runtimeRoot, "cache", "bun"),
    HOME: path.join(runtimeRoot, "home"),
    NO_COLOR: "1",
    NX_DAEMON: "false",
    NX_ISOLATE_PLUGINS: "false",
    PATH: defaultAcceptancePath(),
    TMPDIR: path.join(runtimeRoot, "tmp"),
    XDG_CACHE_HOME: path.join(runtimeRoot, "cache"),
    XDG_CONFIG_HOME: path.join(runtimeRoot, "config"),
    XDG_DATA_HOME: path.join(runtimeRoot, "data"),
  };
  for (const name of gitLocalEnvironmentVariables) delete env[name];
  // Keep each consumer's Nx artifacts and database together unless the test selects its own paths.
  delete env.NX_CACHE_DIRECTORY;
  delete env.NX_WORKSPACE_DATA_DIRECTORY;
  delete env.NX_PROJECT_GRAPH_CACHE_DIRECTORY;
  Object.assign(env, options.env);
  delete env.FORCE_COLOR;
  // Release dry-runs must not turn disposable consumer initialization into a no-op.
  delete env.NX_DRY_RUN;
  delete env.NX_ALLOW_INSECURE_DIRECTORIES;

  return new Promise((resolve, reject) => {
    const child = spawnInstalledCommand(executable, args, {
      cwd: options.cwd ?? workspaceRoot,
      env,
    });
    const stdout: string[] = [];
    const stderr: string[] = [];
    let nativeClosed = false;
    let canceled = false;
    let failure: unknown;
    const cancel = (reason: unknown) => {
      if (nativeClosed || canceled) return;
      canceled = true;
      failure ??= reason;
      if (child.pid === undefined) return;
      try {
        if (process.platform === "win32") {
          execFileSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], {
            stdio: "pipe",
            windowsHide: true,
          });
        } else {
          process.kill(-child.pid, "SIGKILL");
        }
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) {
          failure = new AggregateError(
            [failure, error],
            `${executable} could not terminate cleanly.`
          );
        }
      }
    };
    const abort = () => cancel(signal?.reason ?? new Error("Installed-package test was canceled."));
    const closed = new Promise<void>((resolveClosed) => {
      child.once("close", (exitCode) => {
        nativeClosed = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        pendingCommands.delete(pending);
        resolveClosed();
        if (failure !== undefined && options.reportOutput === undefined) {
          reject(failure);
          return;
        }
        const result = {
          exitCode: exitCode ?? 1,
          stderr: stderr.join(""),
          stdout: stdout.join(""),
        };
        options.reportOutput?.(result);
        if (failure !== undefined) reject(failure);
        else resolve(result);
      });
    });
    const pending = { cancel, closed };
    pendingCommands.add(pending);
    const timer = setTimeout(() => {
      cancel(new Error(`${executable} exceeded its acceptance timeout.`));
    }, options.timeoutMs ?? 30_000);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => stdout.push(chunk));
    child.stderr.on("data", (chunk: string) => stderr.push(chunk));
    child.once("error", (error) => {
      failure ??= error;
    });
  });
}

function instanceToml(): string {
  return `schemaVersion = 1
id = "installed-package"
ownerProject = "@fixture/package"
blueprint = "package"
blueprintVersion = 1

[roots]
project = "packages/example"

[selections]
`;
}

function gritAcceptanceBlueprintToml(): string {
  return `schemaVersion = 1
id = "grit-acceptance"
version = 1

[[rules]]
id = "grit_acceptance_no_forbidden"
lane = "enforced"
message = "Grit acceptance subjects must not call forbidden()."
remediate = "Remove the forbidden call."

[rules.runner]
name = "grit"
pattern = "no-forbidden.md"
patternName = "grit_acceptance_no_forbidden"

[rules.runner.acquisition]
kind = "check"
rootRoles = []
selections = ["subjects"]

[instance]
manifest = "habitat.toml"
anchorRoot = "project"

[[instance.roots]]
id = "project"
required = true
kind = "directory"

[[instance.selections]]
id = "subjects"
root = "project"
kind = "file"
memberPattern = "^[a-z][a-z0-9-]*$"
pathTemplate = "src/{member}.ts"
`;
}

function gritAcceptanceSubjectId(index: number): string {
  // Keep the Windows command line and the large Unix batch at their original sizes.
  return `subject-${String(index).padStart(4, "0")}-${"x".repeat(67)}`;
}

function gritAcceptanceInstanceToml(subjectIds: readonly string[]): string {
  return `schemaVersion = 1
id = "grit-acceptance"
ownerProject = "@fixture/grit-acceptance"
blueprint = "grit-acceptance"
blueprintVersion = 1

[roots]
project = "tools/grit-acceptance"

[selections]
subjects = ${JSON.stringify(subjectIds)}
`;
}

function gritCompatibilityInventoryAcceptanceRuleJson(): string {
  const ruleRoot =
    ".habitat/blueprints/grit-pattern/require_grit_compatibility_inventory_acceptance";
  return `${JSON.stringify(
    {
      schemaVersion: 2,
      id: "require_grit_compatibility_inventory_acceptance",
      title: "Require Grit Compatibility Inventory Acceptance",
      placement: { niche: "habitat", blueprint: "grit-pattern", category: "quality" },
      operation: { kind: "check" },
      ownerProject: "habitat",
      lane: "enforced",
      forbids: "an ignored compatibility subject entering Grit evaluation",
      why: "Compatibility acquisition must use the repository's Git-visible source inventory.",
      remediate:
        "Exclude ignored subjects by acquiring compatibility coverage from source inventory.",
      message: "Ignored compatibility subjects must not enter Grit evaluation.",
      pathCoverage: [{ kind: "exact-path", patterns: ["packages/grit-compatibility/src/*.ts"] }],
      hookCheck: true,
      supportFiles: { baseline: `${ruleRoot}/baseline.json` },
      runner: {
        name: "grit",
        files: { pattern: `${ruleRoot}/pattern.md` },
        patternName: "require_grit_compatibility_inventory_acceptance",
        acquisition: { kind: "check", roots: ["packages/grit-compatibility"] },
      },
    },
    null,
    2
  )}\n`;
}

function rootPatternAcceptanceBlueprintToml(): string {
  return `schemaVersion = 1
id = "root-pattern-acceptance"
version = 3

[[rules]]
id = "root_pattern_acceptance_no_forbidden"
lane = "enforced"
message = "Root-pattern acceptance subjects must not call forbidden()."
remediate = "Remove the forbidden call."

[rules.runner]
name = "grit"
pattern = "no-forbidden.md"
patternName = "root_pattern_acceptance_no_forbidden"

[rules.runner.acquisition]
kind = "check"
rootRoles = []
selections = []
rootPatterns = [{ rootRole = "project", patterns = ["src/**/*.ts"] }]

[instance]
manifest = "habitat.toml"
anchorRoot = "project"
selections = []

[[instance.roots]]
id = "project"
required = true
kind = "directory"
`;
}

function rootPatternAcceptanceInstanceToml(): string {
  return `schemaVersion = 1
id = "root-pattern-acceptance"
ownerProject = "@fixture/root-pattern-acceptance"
blueprint = "root-pattern-acceptance"
blueprintVersion = 3

[roots]
project = "tools/root-pattern-acceptance"

[selections]
`;
}

function runtimeHarnessesAcceptanceFiles(version: 4 | 5 | 6 | 7): Readonly<Record<string, string>> {
  const fixtureId = `runtime-harnesses-v${version}-acceptance`;
  const root = `packages/${fixtureId}`;
  const hasMcp = version >= 5;
  const hasLocal = version >= 6;
  const hasDesktop = version >= 7;
  const hostEntries = [
    ...(hasDesktop ? ["desktop"] : []),
    ...(hasLocal ? ["local"] : []),
    ...(hasMcp ? ["mcp"] : []),
  ];
  return {
    [`${root}/AGENTS.md`]: "# Native Harness Acceptance Fixture\n",
    [`${root}/habitat.toml`]: `schemaVersion = 1
id = "${fixtureId}"
ownerProject = "@fixture/${fixtureId}"
blueprint = "runtime-harnesses"
blueprintVersion = ${version}

[roots]
project = "${root}"

[selections]
`,
    [`${root}/project.json`]: `${JSON.stringify(
      {
        name: `@fixture/${fixtureId}`,
        projectType: "library",
        root,
        sourceRoot: `${root}/src`,
        tags: ["type:runtime", "role:runtime-harnesses-acceptance"],
      },
      null,
      2
    )}\n`,
    [`${root}/tsconfig.json`]: `${JSON.stringify(
      {
        compilerOptions: { noEmit: true },
        include: [
          "src/**/*.ts",
          "elysia/**/*.ts",
          "inngest/**/*.ts",
          ...hostEntries.map((name) => `${name}/**/*.ts`),
          "web/**/*.ts",
        ],
      },
      null,
      2
    )}\n`,
    [`${root}/tsconfig.test.json`]: `${JSON.stringify(
      { extends: "./tsconfig.json", include: ["test/**/*.ts"] },
      null,
      2
    )}\n`,
    [`${root}/tsdown.config.ts`]: `export default { entry: [${["src", ...hostEntries, "web"]
      .map((name) => JSON.stringify(`${name}/index.ts`))
      .join(", ")}] };\n`,
    [`${root}/src/index.ts`]: "export interface HarnessContract { readonly id: string }\n",
    [`${root}/elysia/index.ts`]: "export {};\n",
    [`${root}/inngest/index.ts`]: "export {};\n",
    ...(hasDesktop
      ? {
          [`${root}/desktop/index.ts`]: 'export { mount } from "./menu-host";\n',
          [`${root}/desktop/menu-host.ts`]:
            'import type { RuntimeLaunchIdentity } from "../../definition/src/app";\nexport const mount = (id: RuntimeLaunchIdentity) => id;\n',
          [`${root}/desktop/macos/Launcher.swift`]: "import AppKit\n",
          [`${root}/desktop/macos/MenuBar.swift`]: "import AppKit\n",
          [`${root}/desktop/macos/Protocol.swift`]: "import Foundation\n",
          [`${root}/desktop/macos/Session.swift`]: "import Foundation\n",
          [`${root}/test/macos/Trial.swift`]: "import AppKit\n",
        }
      : {}),
    ...(hasLocal
      ? {
          [`${root}/local/index.ts`]: 'export { makeWakeQueue } from "./driver/loop";\n',
          [`${root}/local/driver/loop.ts`]:
            'import { Queue } from "effect";\nexport const makeWakeQueue = () => Queue.sliding<void>(1);\n',
        }
      : {}),
    ...(hasMcp
      ? {
          [`${root}/mcp/index.ts`]: 'export { McpServer } from "effect/ai";\n',
        }
      : {}),
    [`${root}/web/index.ts`]: [
      'export type { RuntimeObservationPort } from "../../definition/src/observation";',
      'export { response } from "./requests/route";',
      "",
    ].join("\n"),
    [`${root}/web/requests/route.ts`]: [
      'import { Effect } from "effect";',
      'import type { RuntimeObservationRecord } from "../../../definition/src/observation.js";',
      '// import { defineApp } from "@habitat-ai/sdk/app";',
      'const sourceText = "../../../providers/acquire";',
      "export const response = Effect.succeed(new Response(sourceText));",
      'export const nativeModule = () => import("./native", { with: { type: "@habitat-ai/sdk/app" } });',
      "",
    ].join("\n"),
    [`${root}/web/requests/native.ts`]: "export default {};\n",
    [`${root}/test/behavior/web.test.ts`]: "export {};\n",
    [`${root}/test/excluded.ts`]: 'import "@habitat-ai/sdk/app";\n',
    [`${root}/test/fixtures/web/page.html`]:
      '<!doctype html><link rel="stylesheet" href="./style.css"><main>Installed native web</main><script type="module" src="./browser.js"></script>\n',
    [`${root}/test/fixtures/web/style.css`]: "main { color: green; }\n",
    [`${root}/test/fixtures/web/browser.js`]:
      'document.querySelector("main").dataset.ready = "true";\n',
  };
}

function runtimePolicySuccessorAcceptanceFiles(): Readonly<Record<string, string>> {
  return Object.fromEntries(
    RUNTIME_POLICY_SUCCESSORS.flatMap(({ id, version }) => {
      const fixtureId = `${id}-successor-acceptance`;
      const root = `packages/${fixtureId}`;
      return Object.entries({
        [`${root}/AGENTS.md`]: `# ${id} Successor Acceptance Fixture\n`,
        [`${root}/habitat.toml`]: `schemaVersion = 1
id = "${fixtureId}"
ownerProject = "@fixture/${fixtureId}"
blueprint = "${id}"
blueprintVersion = ${version}

[roots]
project = "${root}"

[selections]
`,
        [`${root}/project.json`]: `${JSON.stringify(
          {
            name: `@fixture/${fixtureId}`,
            projectType: "library",
            root,
            sourceRoot: `${root}/src`,
            tags: ["type:runtime", `role:${id}-acceptance`],
          },
          null,
          2
        )}\n`,
        [`${root}/tsconfig.json`]: `${JSON.stringify(
          {
            extends: "../../tsconfig.base.json",
            compilerOptions: { noEmit: true },
            include: ["src/**/*.ts", "test/**/*.ts"],
          },
          null,
          2
        )}\n`,
        [`${root}/tsconfig.test.json`]: `${JSON.stringify(
          { extends: "./tsconfig.json", include: ["test/**/*.ts"] },
          null,
          2
        )}\n`,
        [`${root}/tsdown.config.ts`]: 'export default { entry: ["src/index.ts"] };\n',
        [`${root}/src/index.ts`]: 'export { selectedIdentity } from "./selection/identity";\n',
        [`${root}/src/selection/identity.ts`]:
          'export { selectedIdentity } from "./ordering/identity-order";\n',
        [`${root}/src/selection/ordering/identity-order.ts`]:
          'export const selectedIdentity = "fixture";\n',
        [`${root}/test/support/selection-fixture.ts`]: "export {};\n",
        [`${root}/test/support/selection-fixture.typecheck.ts`]: "export {};\n",
        [`${root}/test/behavior/selection/identity.test.ts`]: "export {};\n",
      });
    })
  );
}

function runtimeBootgraphAcceptanceFiles(): Readonly<Record<string, string>> {
  const root = "packages/runtime-bootgraph-acceptance";
  const sourceFiles = [
    "boot-resource-key.ts",
    "boot-resource-module.ts",
    "bootgraph.ts",
    "index.ts",
  ];
  const proofFiles = ["bootgraph.test.ts", "nx-cache.test.ts"];

  return {
    [`${root}/AGENTS.md`]: "# Runtime Bootgraph Acceptance Fixture\n",
    [`${root}/habitat.toml`]: runtimeBootgraphAcceptanceInstanceToml(),
    [`${root}/project.json`]: `${JSON.stringify(
      {
        name: "@fixture/runtime-bootgraph-acceptance",
        projectType: "library",
        root,
        sourceRoot: `${root}/src`,
        tags: ["type:runtime", "role:runtime-bootgraph-acceptance"],
      },
      null,
      2
    )}\n`,
    [`${root}/tsconfig.json`]: `${JSON.stringify(
      {
        extends: "../../../tsconfig.base.json",
        compilerOptions: { noEmit: true },
        include: ["src/**/*.ts", "test/**/*.ts"],
      },
      null,
      2
    )}\n`,
    [`${root}/tsconfig.test.json`]: `${JSON.stringify(
      { extends: "./tsconfig.json", include: ["test/**/*.ts"] },
      null,
      2
    )}\n`,
    [`${root}/tsdown.config.ts`]: 'export default { entry: ["src/index.ts"] };\n',
    ...Object.fromEntries(
      sourceFiles.map((filename) => [`${root}/src/${filename}`, "export {};\n"])
    ),
    ...Object.fromEntries(
      proofFiles.map((filename) => [`${root}/test/${filename}`, "export {};\n"])
    ),
  };
}

function runtimeBootgraphAcceptanceInstanceToml(): string {
  return `schemaVersion = 1
id = "runtime-bootgraph-acceptance"
ownerProject = "@fixture/runtime-bootgraph-acceptance"
blueprint = "runtime-bootgraph"
blueprintVersion = 1

[roots]
project = "packages/runtime-bootgraph-acceptance"

[selections]
`;
}

function runtimeCompilerAcceptanceFiles(): Readonly<Record<string, string>> {
  const root = "packages/runtime-compiler-acceptance";
  const sourceFiles = [
    "compile-runtime-plan.ts",
    "compiled-process-plan.ts",
    "index.ts",
    "runtime-compilation-reference-table.ts",
  ];
  const proofFiles = [
    "compile-runtime-plan.test.ts",
    "derivation-handoff.test.ts",
    "nx-cache.test.ts",
  ];

  return {
    [`${root}/AGENTS.md`]: "# Runtime Compiler Acceptance Fixture\n",
    [`${root}/habitat.toml`]: runtimeCompilerAcceptanceInstanceToml(),
    [`${root}/project.json`]: `${JSON.stringify(
      {
        name: "@fixture/runtime-compiler-acceptance",
        projectType: "library",
        root,
        sourceRoot: `${root}/src`,
        tags: ["type:runtime", "role:runtime-compiler-acceptance"],
      },
      null,
      2
    )}\n`,
    [`${root}/tsconfig.json`]: `${JSON.stringify(
      {
        extends: "../../../tsconfig.base.json",
        compilerOptions: { noEmit: true },
        include: ["src/**/*.ts", "test/**/*.ts"],
      },
      null,
      2
    )}\n`,
    [`${root}/tsconfig.test.json`]: `${JSON.stringify(
      { extends: "./tsconfig.json", include: ["test/**/*.ts"] },
      null,
      2
    )}\n`,
    [`${root}/tsdown.config.ts`]: 'export default { entry: ["src/index.ts"] };\n',
    ...Object.fromEntries(
      sourceFiles.map((filename) => [`${root}/src/${filename}`, "export {};\n"])
    ),
    ...Object.fromEntries(
      proofFiles.map((filename) => [`${root}/test/${filename}`, "export {};\n"])
    ),
  };
}

function runtimeCompilerAcceptanceInstanceToml(): string {
  return `schemaVersion = 1
id = "runtime-compiler-acceptance"
ownerProject = "@fixture/runtime-compiler-acceptance"
blueprint = "runtime-compiler"
blueprintVersion = 1

[roots]
project = "packages/runtime-compiler-acceptance"

[selections]
`;
}

function runtimeDefinitionAcceptanceFiles(): Readonly<Record<string, string>> {
  const root = "packages/runtime-definition-acceptance";
  const sourceFiles = [
    "app.ts",
    "effect.ts",
    "execution.ts",
    "index.ts",
    "observation.ts",
    "plugin.ts",
    "profile.ts",
    "provider-effect-plan.ts",
    "provider.ts",
    "resource.ts",
    "service.ts",
  ];
  const proofFiles = ["definition.test.ts", "provider-effect-plan.test.ts", "nx-cache.test.ts"];

  return {
    [`${root}/AGENTS.md`]: "# Runtime Definition Acceptance Fixture\n",
    [`${root}/habitat.toml`]: runtimeDefinitionAcceptanceInstanceToml(),
    [`${root}/project.json`]: `${JSON.stringify(
      {
        name: "@fixture/runtime-definition-acceptance",
        projectType: "library",
        root,
        sourceRoot: `${root}/src`,
        tags: ["type:runtime", "role:runtime-definition-acceptance"],
      },
      null,
      2
    )}\n`,
    [`${root}/tsconfig.json`]: `${JSON.stringify(
      {
        extends: "../../../tsconfig.base.json",
        compilerOptions: { noEmit: true },
        include: ["src/**/*.ts", "test/**/*.ts"],
      },
      null,
      2
    )}\n`,
    [`${root}/tsconfig.test.json`]: `${JSON.stringify(
      { extends: "./tsconfig.json", include: ["test/**/*.ts"] },
      null,
      2
    )}\n`,
    [`${root}/tsdown.config.ts`]: 'export default { entry: ["src/index.ts"] };\n',
    ...Object.fromEntries(
      sourceFiles.map((filename) => [`${root}/src/${filename}`, "export {};\n"])
    ),
    ...Object.fromEntries(
      proofFiles.map((filename) => [`${root}/test/${filename}`, "export {};\n"])
    ),
  };
}

function runtimeDefinitionAcceptanceInstanceToml(): string {
  return `schemaVersion = 1
id = "runtime-definition-acceptance"
ownerProject = "@fixture/runtime-definition-acceptance"
blueprint = "runtime-definition"
blueprintVersion = 2

[roots]
project = "packages/runtime-definition-acceptance"

[selections]
`;
}

function runtimeDerivationAcceptanceFiles(): Readonly<Record<string, string>> {
  const root = "packages/runtime-derivation-acceptance";
  const sourceFiles = [
    "derive-execution-descriptor-table.ts",
    "derive-runtime-artifacts.ts",
    "execution-descriptor-ref.ts",
    "identity-policy.ts",
    "index.ts",
    "normalized-authoring-graph.ts",
    "normalized-runtime-topology.ts",
    "portable-runtime-plan-artifact.ts",
    "service-binding-plan.ts",
    "surface-runtime-plan.ts",
    "web-route-module-table.ts",
    "workflow-dispatcher-descriptor.ts",
  ];
  const proofFiles = [
    "complete-derivation.test.ts",
    "normalized-topology.test.ts",
    "nx-cache.test.ts",
  ];

  return {
    [`${root}/AGENTS.md`]: "# Runtime Derivation Acceptance Fixture\n",
    [`${root}/habitat.toml`]: runtimeDerivationAcceptanceInstanceToml(),
    [`${root}/project.json`]: `${JSON.stringify(
      {
        name: "@fixture/runtime-derivation-acceptance",
        projectType: "library",
        root,
        sourceRoot: `${root}/src`,
        tags: ["type:runtime", "role:runtime-derivation-acceptance"],
      },
      null,
      2
    )}\n`,
    [`${root}/tsconfig.json`]: `${JSON.stringify(
      {
        extends: "../../../tsconfig.base.json",
        compilerOptions: { noEmit: true },
        include: ["src/**/*.ts", "test/**/*.ts"],
      },
      null,
      2
    )}\n`,
    [`${root}/tsconfig.test.json`]: `${JSON.stringify(
      { extends: "./tsconfig.json", include: ["test/**/*.ts"] },
      null,
      2
    )}\n`,
    [`${root}/tsdown.config.ts`]: 'export default { entry: ["src/index.ts"] };\n',
    ...Object.fromEntries(
      sourceFiles.map((filename) => [`${root}/src/${filename}`, "export {};\n"])
    ),
    ...Object.fromEntries(
      proofFiles.map((filename) => [`${root}/test/${filename}`, "export {};\n"])
    ),
  };
}

function runtimeDerivationAcceptanceInstanceToml(): string {
  return `schemaVersion = 1
id = "runtime-derivation-acceptance"
ownerProject = "@fixture/runtime-derivation-acceptance"
blueprint = "runtime-derivation"
blueprintVersion = 2

[roots]
project = "packages/runtime-derivation-acceptance"

[selections]
`;
}

function resourceV2AcceptanceInstanceToml(): string {
  return `schemaVersion = 1
id = "resource-v2-acceptance"
ownerProject = "@fixture/resource-v2-acceptance"
blueprint = "resource"
blueprintVersion = 2

[roots]
project = "packages/resource-v2-acceptance"

[selections]
`;
}

function resourceV3AcceptanceFiles(): Readonly<Record<string, string>> {
  const root = "packages/resource-v3-acceptance";
  return {
    [`${root}/contract.ts`]: "export interface Capability { readonly ready: true }\n",
    [`${root}/runtime.ts`]: "export const identity = { id: 'acceptance' };\n",
    [`${root}/config-schema.ts`]: "export const schema = {};\n",
    [`${root}/providers/acceptance/index.ts`]: "export const provider = {};\n",
    [`${root}/package.json`]: JSON.stringify({
      name: "@fixture/resource-v3-acceptance",
      private: true,
      version: "0.0.0",
    }),
    [`${root}/project.json`]: JSON.stringify({
      name: "@fixture/resource-v3-acceptance",
      projectType: "library",
      sourceRoot: root,
    }),
    [`${root}/tsconfig.json`]: "{}\n",
    [`${root}/tsconfig.build.json`]: "{}\n",
    [`${root}/habitat.toml`]: `schemaVersion = 1
id = "resource-v3-acceptance"
ownerProject = "@fixture/resource-v3-acceptance"
blueprint = "resource"
blueprintVersion = 3

[roots]
project = "${root}"

[selections]
`,
  };
}
