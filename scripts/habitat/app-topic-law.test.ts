import { test } from "bun:test";
import { assertNativeRuntimeImportLaw } from "./runtime-law-fixture";

for (const version of [2, 3]) {
  test(`app v${version} resolves independently with closed runtime selection topology`, async () => {
    await assertNativeRuntimeImportLaw({
      owner: "app",
      version,
      rule: `app_v${version}_structure`,
      allowed: {
        "owner/package.json": "{}",
        "owner/tsconfig.json": "{}",
        "owner/proof.app.ts": "export {};",
        "owner/cli.ts": "export {};",
        "owner/src/index.ts": "export {};",
        "owner/runtime/processes.ts": "export {};",
        "owner/runtime/profiles/local.ts": "export {};",
      },
      forbidden: {
        "owner/rogue.json": "{}",
        "owner/runtime/rogue.json": "{}",
      },
    });
  }, 60_000);
}

for (const version of [1, 2, 3]) {
  test(`CLI topic v${version} has a positive package and command grammar`, async () => {
    await assertNativeRuntimeImportLaw({
      owner: "plugin-cli-topic",
      version,
      rule: `plugin_cli_topic_v${version}_structure`,
      allowed: {
        "owner/AGENTS.md": "# Topic",
        "owner/package.json": "{}",
        "owner/tsconfig.json": "{}",
        "owner/tsconfig.build.json": "{}",
        "owner/src/index.ts": "export {};",
        "owner/src/services.ts": "export {};",
        "owner/src/commands/check.ts": "export {};",
      },
      forbidden: {
        "owner/rogue.json": "{}",
        "owner/src/acquisition.json": "{}",
      },
    });
  }, 60_000);
}

test("app selection law accepts SDK declarations and refuses reconstructed selection", async () => {
  await assertNativeRuntimeImportLaw({
    owner: "app",
    version: 2,
    rule: "app_v2_selection",
    allowed: {
      "owner/proof.app.ts":
        'import { defineApp } from "@habitat-ai/sdk/app"; export const app = defineApp({});',
      "owner/runtime/processes.ts":
        'import { defineProcessCatalog } from "@habitat-ai/sdk/app"; export const processes = defineProcessCatalog({});',
      "owner/runtime/profiles/local.ts":
        'import { defineRuntimeProfile as profile } from "@habitat-ai/sdk/runtime/profiles"; export const local = profile({});',
      "owner/cli.ts":
        'import { defineEntrypoint } from "@habitat-ai/sdk/app"; export const entrypoint = defineEntrypoint({});',
      "owner/src/native.ts": 'import { native } from "resource/providers/native";',
    },
    forbidden: {
      "owner/proof.app.ts": "export const app = {};",
      "owner/runtime/processes.ts": "export const processes = {};",
      "owner/runtime/profiles/local.ts":
        'import { defineRuntimeProfile } from "lookalike"; export const local = defineRuntimeProfile({});',
      "owner/cli.ts":
        'import { defineEntrypoint } from "@habitat-ai/sdk/app"; export const entrypoint = defineEntrypoint({}); void import("resource/providers/native");',
    },
  });
}, 60_000);

const roles = ["cli", "server", "web", "agent", "desktop", "async", "dev"];
const providerUses = [
  'import { native } from "resource/providers/native";',
  "export * from 'resource/providers/native';",
  'void import("resource/providers/native");',
  "require('resource/providers/native');",
];

for (const quote of ["'", '"']) {
  for (const alias of ["", "select"]) {
    test(`app v3 follows ${alias || "direct"} bindings with ${quote} and keeps providers in profiles`, async () => {
      const app = "@habitat-ai/sdk/app";
      const profiles = "@habitat-ai/sdk/runtime/profiles";
      function declare(builder: string, source: string) {
        const specifier = alias ? `${builder} as ${alias}` : builder;
        return `import { ${specifier} } from ${quote}${source}${quote}; ${alias || builder}({});`;
      }
      const entry = declare("defineEntrypoint", app);
      const profile = declare("defineRuntimeProfile", profiles);
      const allowed: Record<string, string> = {
        "owner/proof.app.ts": declare("defineApp", app),
        "owner/runtime/processes.ts": declare("defineProcessCatalog", app),
        "owner/runtime/profiles/local.app.ts": profile,
      };
      const forbidden: Record<string, string> = {
        "owner/proof.app.ts": `import { defineApp as unused } from "${app}";\n${declare("defineApp", `${app}/other`)}`,
        "owner/runtime/processes.ts": `import { defineProcessCatalog as catalog } from '${app}'; defineProcessCatalog({});`,
        "owner/runtime/profiles/local.app.ts": declare("defineApp", app),
        "owner/type.app.ts": `import type { defineApp } from '${app}'; defineApp({});`,
        "owner/comment.app.ts": `import /* docs */ type { defineApp } from '${app}'; defineApp({});`,
        "owner/member.app.ts": `import { type defineApp as pick } from "${app}"; pick({});`,
        "owner/wrong.app.ts": `import { defineApp } from '${app}'; other({});`,
        "owner/missing.app.ts": "export const app = {};",
      };
      const findingCounts: Record<string, number> = {};
      for (const role of roles) {
        const root = `owner/${role}.ts`;
        const neighbor = `owner/runtime/profiles/${role}.ts`;
        allowed[root] = entry;
        allowed[neighbor] = [profile, ...providerUses].join("\n");
        forbidden[root] = [entry, ...providerUses].join("\n");
        findingCounts[root] = providerUses.length;
        forbidden[neighbor] = entry;
      }
      await assertNativeRuntimeImportLaw({
        owner: "app",
        version: 3,
        rule: "app_v3_selection",
        allowed,
        forbidden,
        findingCounts,
      });
    }, 60_000);
  }
}

test("CLI topic law accepts typed projections and rejects selection and acquisition imports", async () => {
  await assertNativeRuntimeImportLaw({
    owner: "plugin-cli-topic",
    version: 1,
    rule: "plugin_cli_topic_v1_boundary",
    allowed: {
      "owner/src/index.ts":
        'import { defineCliTopicPlugin } from "@habitat-ai/sdk/plugins/cli"; export const createPlugin = defineCliTopicPlugin.factory()({commands: []});',
      "owner/src/services.ts":
        'import { useService } from "@habitat-ai/sdk/plugins/cli"; import { contract } from "resource/contract";',
      "owner/src/commands/check.ts":
        'import { Effect } from "effect"; import { Command } from "host/contract"; const example = "resource/providers/native"; void import("host", {with: {note: "@habitat-ai/sdk/app"}});',
      "owner/test/fixture.ts": 'import { startApp } from "@habitat-ai/sdk/app";',
    },
    forbidden: {
      "owner/src/index.ts": "export const createPlugin = () => ({});",
      "owner/src/commands/start.ts": 'import { startApp } from "@habitat-ai/sdk/app";',
      "owner/src/commands/profile.ts": 'export * from "@habitat-ai/sdk/runtime/profiles";',
      "owner/src/commands/provider.ts": 'void import("resource/providers/native");',
      "owner/src/commands/private.ts": 'require("../../runtime/process-runtime/src/index");',
    },
  });
}, 60_000);

for (const version of [2, 3]) {
  test(`CLI topics v${version} use the public declaration and keep host and provider work outside`, async () => {
    await assertNativeRuntimeImportLaw({
      owner: "plugin-cli-topic",
      version,
      rule: `plugin_cli_topic_v${version}_boundary`,
      allowed: {
        "owner/src/index.ts":
          'import { defineCliTopicPlugin } from "@habitat-ai/sdk/plugins/cli"; export const topic = defineCliTopicPlugin({ capability: "first", services, commands: [first] }); export const sibling = defineCliTopicPlugin({ capability: "second", services, commands: [second] });',
        "owner/src/commands/configured/src/index.ts":
          'import { defineCliTopicPlugin as topic } from "@habitat-ai/sdk/plugins/cli"; export function select(options) { return topic({commands: [command(options)]}); }',
        "owner/src/commands/check.ts":
          'import { Effect } from "effect"; import { Command } from "host/contract"; const example = "resource/providers/native";',
      },
      forbidden: {
        "owner/src/index.ts":
          'import { defineCliTopicPlugin } from "@habitat-ai/sdk/plugins/cli"; export const create = defineCliTopicPlugin.factory()({commands: []});',
        "owner/src/commands/configured/src/index.ts":
          'import { defineCliTopicPlugin } from "lookalike"; export const topic = defineCliTopicPlugin({});',
        "owner/src/commands/inline/src/index.ts":
          'import { type defineCliTopicPlugin as topic } from "@habitat-ai/sdk/plugins/cli"; export const plugin = topic({});',
        "owner/src/commands/erased/src/index.ts":
          'import type { defineCliTopicPlugin } from "@habitat-ai/sdk/plugins/cli"; export const topic = defineCliTopicPlugin({});',
        "owner/src/commands/start.ts": 'import { startApp } from "@habitat-ai/sdk/app";',
        "owner/src/commands/profile.ts": 'export * from "@habitat-ai/sdk/runtime/profiles";',
        "owner/src/commands/provider.ts": 'void import("resource/providers/native");',
        "owner/src/commands/private.ts": 'require("../../runtime/process-runtime/src/index");',
      },
    });
  }, 60_000);
}

test("CLI topic v3 accepts commands entirely inside nested groups and closes every group", async () => {
  await assertNativeRuntimeImportLaw({
    owner: "plugin-cli-topic",
    version: 3,
    rule: "plugin_cli_topic_v3_structure",
    allowed: {
      "owner/AGENTS.md": "# Topic",
      "owner/package.json": "{}",
      "owner/tsconfig.json": "{}",
      "owner/tsconfig.build.json": "{}",
      "owner/src/index.ts": "export {};",
      "owner/src/services.ts": "export {};",
      "owner/src/commands/jobs-2/history/list.ts": "export {};",
      "owner/src/commands/jobs-2/history/show.ts": "export {};",
    },
    forbidden: {
      "owner/src/commands/Bad.ts": "export {};",
      "owner/src/commands/.ts": "export {};",
      "owner/src/commands/1st.ts": "export {};",
      "owner/src/commands/bad_name.ts": "export {};",
      "owner/src/commands/jobs-2/history/extra.test.ts": "export {};",
      "owner/src/commands/jobs-2/history/bad--name.ts": "export {};",
      "owner/src/commands/jobs-2/history/.gitkeep": "",
      "owner/src/commands/jobs-2/history/extra.json": "{}",
      "owner/src/commands/jobs-2/group": "",
      "owner/src/commands/*": "",
      "owner/src/commands/@(*.ts|[a-z]*([a-z0-9]|-[a-z0-9]))": "",
      "owner/src/commands/jobs-2/history/*.ts": "",
      "owner/src/commands/jobs-2/history/[a-z]*([a-z0-9]|-[a-z0-9]).ts": "",
    },
    forbiddenDirectories: [
      "owner/src/commands/jobs-2/empty",
      "owner/src/commands/jobs-2/history/command.ts",
      "owner/src/commands/bad-group-",
    ],
  });
}, 60_000);

const packageShell = {
  "owner/package.json": "{}",
  "owner/tsconfig.json": "{}",
  "owner/src/index.ts": "export {};",
};

test("Package v3 permits a regular README.md and rejects other root files", async () => {
  await assertNativeRuntimeImportLaw({
    owner: "package",
    version: 3,
    rule: "package_v3_structure",
    allowed: { ...packageShell, "owner/README.md": "# Library" },
    forbidden: { "owner/NOTES.md": "# Notes" },
  });
}, 60_000);

test("Package v3 keeps README.md optional and rejects a lowercase name", async () => {
  await assertNativeRuntimeImportLaw({
    owner: "package",
    version: 3,
    rule: "package_v3_structure",
    allowed: packageShell,
    forbidden: { "owner/readme.md": "# Library" },
  });
}, 60_000);

test("Package v3 rejects a directory at README.md", async () => {
  await assertNativeRuntimeImportLaw({
    owner: "package",
    version: 3,
    rule: "package_v3_structure",
    allowed: packageShell,
    forbidden: {},
    forbiddenDirectories: ["owner/README.md"],
  });
}, 60_000);

test("Package v3 rejects a symlink at README.md", async () => {
  await assertNativeRuntimeImportLaw({
    owner: "package",
    version: 3,
    rule: "package_v3_structure",
    allowed: packageShell,
    forbidden: {},
    forbiddenLinks: { "owner/README.md": "package.json" },
  });
}, 60_000);
