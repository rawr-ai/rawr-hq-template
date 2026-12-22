// Resolve the ordinary Bun consumer's pair, even when its SDK is nested under the CLI.
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const consumer = createRequire(resolve("package.json"));
const modules = realpathSync(resolve("node_modules")) + sep;
const cliPath = consumer.resolve("@habitat-ai/cli/package.json");
const cli = createRequire(cliPath);
const sdkPath = cli.resolve("@habitat-ai/sdk/package.json");
const sdk = createRequire(sdkPath);
const version = cli(cliPath).version;
assert.equal(version, cli(cliPath).dependencies["@habitat-ai/sdk"]);
assert.equal(version, sdk(sdkPath).version);
for (const file of [cliPath, sdkPath]) assert.ok(realpathSync(file).startsWith(modules));

function installed(from, name) {
  const path = realpathSync(from.resolve(name));
  assert.ok(path.startsWith(modules));
  return import(pathToFileURL(path).href);
}
export const { Effect, Cause, Exit } = await installed(sdk, "effect");
export const { os, createProcedureClient, createRouterClient, implement } = await installed(
  sdk,
  "@orpc/server"
);
export const { trace } = await installed(sdk, "@opentelemetry/api");
export const { logs } = await installed(sdk, "@opentelemetry/api-logs");
export const { defineApp, defineEntrypoint, defineProcessCatalog, startApp } = await installed(
  sdk,
  "@habitat-ai/sdk/app"
);
export const { requireResource } = await installed(sdk, "@habitat-ai/sdk/runtime/resources");
export const { defineRuntimeProfile, providerSelection } = await installed(
  sdk,
  "@habitat-ai/sdk/runtime/profiles"
);
export const { defineOpenTelemetryNodeRuntimeProvider, TelemetryRuntimeResource } = await installed(
  sdk,
  "@habitat-ai/sdk/telemetry"
);
export const { defineTool } = await installed(sdk, "@habitat-ai/sdk/plugins/agent/effect");
export const { toolSchema } = await installed(sdk, "@habitat-ai/sdk/plugins/agent/schema");
export const { defineAgentToolPlugin } = await installed(sdk, "@habitat-ai/sdk/plugins/agent");
export const { defineService, sealService } = await installed(sdk, "@habitat-ai/sdk/service");
export const { defineCliTopicPlugin, useService } = await installed(
  sdk,
  "@habitat-ai/sdk/plugins/cli"
);
export const { createOclifCommand } = await installed(sdk, "@habitat-ai/sdk/plugins/cli/oclif");
export const { Command } = await installed(cli, "@oclif/core");
await installed(sdk, "@habitat-ai/sdk/plugins/server/effect");
export const loadComparison = () => installed(consumer, "evlog");
