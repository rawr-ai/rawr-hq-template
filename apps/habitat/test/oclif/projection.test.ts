import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Client } from "@habitat-ai/catalog-service/client";
import type { StartedProcess } from "@habitat-ai/sdk/app";
import type { CliCommandMountRecord } from "@habitat-ai/sdk/runtime/harnesses";
import { Config } from "@oclif/core";
import { INVALID_SPAN_CONTEXT, trace } from "@opentelemetry/api";
import { Clock, Context } from "effect";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { OclifRuntimeBinding } from "../../src/harness/oclif/binding";
import type { OclifSourceBundle } from "../../src/host";

const { sourceBundle } = createRequire(import.meta.url)("../../dist/oclif.js") as {
  readonly sourceBundle: OclifSourceBundle;
};

const resolved: Awaited<ReturnType<Client["catalog"]["resolve"]>> = {
  _tag: "Resolved",
  catalog: {
    schemaVersion: 3,
    policyPack: { name: "@habitat-ai/sdk", version: "0.3.1", protocolVersion: 2, blueprints: [] },
    blueprints: [],
    instances: [],
    applications: [],
    compatibility: { schemaVersion: 2, ownerRoots: {}, rules: [] },
  },
};
const completed: Awaited<ReturnType<Client["catalog"]["check"]>> = {
  _tag: "Completed",
  applications: [],
  ok: true,
};

let fixtureDataDir = "";
let previousHabitatDataDir: string | undefined;

beforeAll(async () => {
  previousHabitatDataDir = process.env.HABITAT_DATA_DIR;
  fixtureDataDir = await mkdtemp(path.join(tmpdir(), "habitat-projection-data-"));
  process.env.HABITAT_DATA_DIR = fixtureDataDir;
});

afterAll(async () => {
  if (previousHabitatDataDir === undefined) {
    delete process.env.HABITAT_DATA_DIR;
  } else {
    process.env.HABITAT_DATA_DIR = previousHabitatDataDir;
  }
  if (fixtureDataDir !== "") {
    await rm(fixtureDataDir, { recursive: true, force: true });
  }
});

function loadProjection(binding?: OclifRuntimeBinding): Promise<Config> {
  return Config.load({
    root: fileURLToPath(new URL("../..", import.meta.url)),
    ...(binding === undefined ? {} : { habitatRuntime: binding }),
  });
}

describe("Habitat native Oclif projection", () => {
  it("timestamps the command and its events on the Effect clock across a second boundary", async () => {
    const { createOclifHost } = createRequire(import.meta.url)(
      "../../dist/host.js"
    ) as typeof import("../../src/host");
    const host = createOclifHost({
      root: fileURLToPath(new URL("../..", import.meta.url)),
      harnessId: "habitat.oclif",
      sourceBundle,
      args: ["resolve"],
    });
    const { mount } = host.integration.harness;
    const payload: CliCommandMountRecord["payload"] = sourceBundle.entries.map((entry) => ({
      ...entry,
      invoke: async () => resolved,
    }));
    const mountReadyPayloads: readonly Pick<CliCommandMountRecord, "payload">[] = [{ payload }];
    const tracer = trace.getTracer("habitat.oclif");
    const span = trace.wrapSpanContext(INVALID_SPAN_CONTEXT);
    const start = vi.spyOn(tracer, "startSpan").mockReturnValue(span);
    const event = vi.spyOn(span, "addEvent");
    const end = vi.spyOn(span, "end");
    try {
      await host.run(async () => {
        const handle = await mount({ mountReadyPayloads } as Parameters<typeof mount>[0]);
        vi.spyOn(trace, "getTracer").mockReturnValue(tracer);
        const clock = Context.get(Context.empty(), Clock.Clock);
        vi.spyOn(clock, "currentTimeNanosUnsafe")
          .mockReturnValueOnce(1_798_472_501_999_999_999n)
          .mockReturnValueOnce(1_798_472_502_000_000_000n)
          .mockReturnValueOnce(1_798_472_502_000_000_001n)
          .mockReturnValueOnce(1_798_472_502_000_000_002n);
        return { stop: handle.stop } as StartedProcess;
      });
      expect(start).toHaveBeenCalledWith(
        "oclif resolve",
        expect.objectContaining({ startTime: [1_798_472_501, 999_999_999] })
      );
      expect(event.mock.calls).toEqual([
        ["oclif.finally", [1_798_472_502, 0]],
        ["oclif.flush", [1_798_472_502, 1]],
      ]);
      expect(end.mock.calls).toEqual([[[1_798_472_502, 2]]]);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("retains the selected topic inventory and the closed app-native command set", async () => {
    const config = await loadProjection({
      presentation: false,
      onJsonError() {},
      onFinally() {},
      invoke: async () => resolved,
    });
    expect(Object.keys(sourceBundle.COMMANDS).sort()).toEqual([
      "agent:plugins:check",
      "agent:plugins:list",
      "agent:plugins:package",
      "agent:plugins:status",
      "agent:plugins:sync",
      "agent:plugins:test",
      "agent:plugins:vendors:update",
      "check",
      "cli:command:create",
      "cli:extension:create",
      "dev:repo:sync-upstream",
      "dev:stack:doctor",
      "dev:stack:drain",
      "dev:worktree:cleanup",
      "hook",
      "plugins",
      "plugins:inspect",
      "plugins:install",
      "plugins:link",
      "plugins:reset",
      "plugins:uninstall",
      "plugins:update",
      "resolve",
      "version:check",
    ]);
    const selectedIds = sourceBundle.entries.map(({ ref }) => ref.commandId);
    for (const appNativeId of [
      "version:check",
      "plugins",
      "plugins:inspect",
      "plugins:install",
      "plugins:link",
      "plugins:reset",
      "plugins:uninstall",
      "plugins:update",
    ]) {
      expect(selectedIds).not.toContain(appNativeId);
    }
    expect([...config.commandIDs].sort()).toEqual([
      "agent:plugins:check",
      "agent:plugins:list",
      "agent:plugins:package",
      "agent:plugins:status",
      "agent:plugins:sync",
      "agent:plugins:test",
      "agent:plugins:vendors:update",
      "check",
      "cli:command:create",
      "cli:extension:create",
      "dev:repo:sync-upstream",
      "dev:stack:doctor",
      "dev:stack:drain",
      "dev:worktree:cleanup",
      "help",
      "hook",
      "plugins",
      "plugins:add",
      "plugins:inspect",
      "plugins:install",
      "plugins:link",
      "plugins:remove",
      "plugins:reset",
      "plugins:uninstall",
      "plugins:unlink",
      "plugins:update",
      "resolve",
      "version:check",
    ]);
    await expect(config.runCommand("resolve")).resolves.toEqual(resolved);
  });

  it("keeps the self-hosted JSON flags explicit and their output topic-owned", () => {
    for (const id of ["check", "hook", "cli:command:create", "cli:extension:create"]) {
      const command = sourceBundle.COMMANDS[id];
      expect(command.baseFlags?.json).toBeUndefined();
      expect(command.flags.json).toMatchObject({ type: "boolean" });
      expect(command.enableJsonFlag).toBe(false);
    }
  });

  it("uses native argument and repeated-flag parsing with exact source/ref dispatch", async () => {
    const calls: Parameters<OclifRuntimeBinding["invoke"]>[] = [];
    const config = await loadProjection({
      presentation: false,
      onJsonError() {},
      onFinally() {},
      invoke: async (...input) => {
        calls.push(input);
        return completed;
      },
    });
    await config.runCommand("check", ["--owner=", "--rule", "one", "--rule", "two"]);
    await config.runCommand("hook", ["agent-stop"]);
    await config.runCommand("cli:command:create", ["foundation", "echo", "--dry-run"]);
    await config.runCommand("cli:extension:create", ["sample", "--destination", "sample"]);
    expect(calls[0]?.[2]).toMatchObject({ args: {}, flags: { owner: "", rule: ["one", "two"] } });
    expect(calls[1]?.[2]).toMatchObject({ args: { name: "agent-stop" } });
    expect(calls[2]?.[2]).toMatchObject({
      args: { topic: "foundation", name: "echo" },
      flags: { "dry-run": true },
    });
    expect(calls[3]?.[2]).toMatchObject({
      args: { id: "sample" },
      flags: { destination: "sample" },
    });
    for (const [ref, source] of calls) {
      expect(
        sourceBundle.entries.find((entry) => entry.ref.executionId === ref.executionId)?.source
      ).toBe(source);
    }
    await expect(config.runCommand("hook", ["not-a-hook"])).rejects.toThrow();
  });

  it("awaits topic presentation before native exit and leaves program result shape unchanged", async () => {
    const rejected = {
      _tag: "Rejected",
      issues: [{ code: "authority-blueprint-missing", message: "missing", path: ".habitat" }],
    };
    const writes: string[] = [];
    const output = vi.spyOn(process.stdout, "write").mockImplementation(((
      chunk: string | Uint8Array,
      encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void),
      callback?: (error?: Error | null) => void
    ) => {
      writes.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
      (typeof encodingOrCallback === "function" ? encodingOrCallback : callback)?.();
      return true;
    }) as typeof process.stdout.write);
    try {
      const config = await loadProjection({
        presentation: true,
        onJsonError() {},
        onFinally() {},
        invoke: async () => rejected,
      });
      await expect(config.runCommand("resolve")).rejects.toMatchObject({ oclif: { exit: 1 } });
      expect(writes).toEqual([`${JSON.stringify(rejected, null, 2)}\n`]);

      const placement = Object.freeze({
        ...resolved,
        sourceCandidates: ["tools/test/generated/keep.d.ts"],
      });
      const clean = await loadProjection({
        presentation: true,
        onJsonError() {},
        onFinally() {},
        invoke: async () => placement,
      });
      writes.length = 0;
      await expect(clean.runCommand("resolve", ["--placement"])).resolves.toBe(placement);
      await expect(clean.runCommand("resolve", ["--placement", "--json"])).resolves.toBe(placement);
      expect(writes).toEqual([
        "No placement issues found.\n",
        `${JSON.stringify(resolved, null, 2)}\n`,
      ]);
    } finally {
      output.mockRestore();
    }
  });

  it("refuses selected command execution without an admission binding while allowing app-native plugins", async () => {
    const config = await loadProjection();
    await expect(config.runCommand("resolve")).rejects.toThrow(
      "Native Oclif dispatch has no selected Habitat admission binding."
    );
    await expect(config.runCommand("plugins", ["--json"])).resolves.toEqual(expect.any(Array));
  });
});
