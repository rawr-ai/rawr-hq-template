import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineApp, defineEntrypoint, defineProcessCatalog, startApp } from "@habitat-ai/sdk/app";
import { defineAgentToolPlugin } from "@habitat-ai/sdk/plugins/agent";
import { defineRuntimeProfile, providerSelection } from "@habitat-ai/sdk/runtime/profiles";
import { requireResource } from "@habitat-ai/sdk/runtime/resources";
import { Cause, Deferred, Effect, Exit, Fiber, type FileSystem } from "effect";
import type { FilesystemResource } from "../../../contract";
import { FilesystemRuntimeResource } from "../../../runtime";
import { defineNodeFilesystemRuntimeProvider } from "../index";

async function withFilesystem(use: (value: FilesystemResource, root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "habitat-filesystem-"));
  try {
    await writeFile(join(root, "evidence"), "native filesystem");
    const requirement = requireResource({
      resource: FilesystemRuntimeResource,
      reason: "Read fixture evidence",
    });
    const plugin = defineAgentToolPlugin.factory()({
      capability: "filesystem-proof",
      services: {},
      resourceRequirements: [requirement],
      tools: [],
    })();
    const app = defineApp({ id: "filesystem-proof", plugins: [plugin] });
    const profile = defineRuntimeProfile({
      id: "filesystem-profile",
      providers: [
        providerSelection({
          resource: FilesystemRuntimeResource,
          provider: defineNodeFilesystemRuntimeProvider(),
        }),
      ],
    });
    const process = defineProcessCatalog({
      test: { id: "filesystem-process", roles: ["agent"], harness: "fixture" },
    }).test;
    const entrypoint = defineEntrypoint({
      id: "filesystem-entry",
      app,
      profile,
      process,
      identity: {
        app: app.id,
        process: process.id,
        entrypoint: "filesystem-entry",
        deployment: "test",
        source: "filesystem-provider-test",
      },
    });
    let value: FilesystemResource | undefined;
    const started = await startApp(entrypoint, {
      sources: { appRoot: root },
      finalization: { policy: "waitForNativeStop", deadlineMs: 1000 },
      integrations: [
        {
          surface: "agent/tools",
          harness: {
            id: "fixture",
            roles: ["agent"],
            surfaces: ["agent/tools"],
            async mount(input) {
              value = input.processAccess.resource(FilesystemRuntimeResource);
              return { async stop() {} };
            },
          },
        },
      ],
    });
    try {
      if (!value) throw new Error("The selected filesystem provider was not mounted");
      await use(value, root);
    } finally {
      await started.stop();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("the selected provider supplies a frozen pair for native file work", async () => {
  await withFilesystem(async (value, root) => {
    expect(Object.isFrozen(value)).toBe(true);
    const { fileSystem, path } = value;
    expect(await Effect.runPromise(fileSystem.readFileString(path.join(root, "evidence")))).toBe(
      "native filesystem"
    );
  });
});

test("failure and cancellation close only the affected operation's handle", async () => {
  await withFilesystem(async ({ fileSystem, path }, root) => {
    const open = fileSystem.open(path.join(root, "evidence"));
    const work = Effect.gen(function* () {
      const retained = yield* open;
      for (const outcome of ["failure", "cancellation"] as const) {
        const ready = yield* Deferred.make<FileSystem.File>();
        const operation = Effect.gen(function* () {
          const file = yield* open;
          expect((yield* file.stat).type).toBe("File");
          yield* Deferred.succeed(ready, file);
          if (outcome === "failure") return yield* fileSystem.readFile(path.join(root, "missing"));
          return yield* Effect.never;
        });
        const fiber = yield* Effect.forkChild(Effect.scoped(operation));
        const file = yield* Deferred.await(ready).pipe(Effect.timeout("3 seconds"));
        if (outcome === "cancellation") yield* Fiber.interrupt(fiber);
        const exit = yield* Fiber.await(fiber);
        if (Exit.isSuccess(exit)) throw new Error("Expected the file operation to fail");
        if (outcome === "failure") {
          expect(Cause.findErrorOption(exit.cause)).toMatchObject({
            _tag: "Some",
            value: { reason: { _tag: "NotFound" } },
          });
        } else {
          expect(Cause.hasInterruptsOnly(exit.cause)).toBe(true);
        }
        expect(yield* Effect.isFailure(file.stat)).toBe(true);
        expect((yield* retained.stat).type).toBe("File");
      }
      return retained;
    });
    const closed = await Effect.runPromise(Effect.scoped(work));
    expect(await Effect.runPromise(Effect.isFailure(closed.stat))).toBe(true);
  });
});
