import { closeSync, fstatSync, openSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Args, Flags } from "@oclif/core";
import { type as schemaType } from "@orpc/contract";
import type { WithEffectContext } from "@orpc/effect";
import { os } from "@orpc/server";
import "@orpc/effect/extensions/effect";
import { implement } from "@orpc/server";
import { Effect } from "effect";
import { Type } from "typebox";
import { expect, expectTypeOf, test } from "vitest";
import { defineApp, defineEntrypoint, defineProcessCatalog, startApp } from "../src/app/index";
import { type CommandExecutionContext, defineCommand } from "../src/plugins/cli/effect/index";
import { defineCliTopicPlugin } from "../src/plugins/cli/index";
import {
  createOclifCommand,
  type OclifCommandContext,
  readOclifCommandSource,
} from "../src/plugins/cli/oclif/index";
import { deriveRuntimeArtifacts } from "../src/runtime/derivation/index";
import type { LoweredCliCommand } from "../src/runtime/harnesses/index";
import { defineRuntimeProfile, providerSelection } from "../src/runtime/profiles/index";
import { providerFx } from "../src/runtime/providers/effect/index";
import { defineRuntimeProvider } from "../src/runtime/providers/index";
import { defineRuntimeResource, requireResource } from "../src/runtime/resources/index";
import { RuntimeSchema } from "../src/runtime/schema";
import {
  defineService,
  resourceDep,
  type ServiceConstructorInput,
  sealService,
  useService,
} from "../src/service/index";

test("CLI retains cold source identity, decodes once across native retries, and owns cancellation cleanup", async () => {
  const root = await mkdtemp(join(tmpdir(), "habitat-cli-runtime-"));
  const calls = { build: 0, acquire: 0, release: 0, decode: 0, body: 0, cleanup: 0 };
  const lease = defineRuntimeResource<"cli.file", number>({
    id: "cli.file",
    title: "CLI file",
    purpose: "Real command lease",
  });
  const required = requireResource({ resource: lease, reason: "Selected file" });
  const foreign = requireResource({ resource: lease, reason: "Undeclared access" });
  const provider = defineRuntimeProvider({
    id: "cli.provider",
    title: "CLI provider",
    provides: lease,
    requires: [],
    build() {
      calls.build++;
      return providerFx.acquireRelease({
        acquire: Effect.sync(() => {
          calls.acquire++;
          return openSync(join(root, "lease"), "wx");
        }),
        release: (fd) =>
          Effect.sync(() => {
            closeSync(fd);
            calls.release++;
          }),
      });
    },
  });
  const source = Object.freeze({ native: "exact-source" });
  const command = defineCommand({
    id: "retry",
    source,
    input: RuntimeSchema.fromTypeBox(
      Type.Refine(Type.String(), () => {
        calls.decode++;
        return true;
      })
    ),
    policy: { retry: { times: 1 } },
    effect(context) {
      calls.body++;
      expect(Object.keys(context.clients)).toEqual([]);
      expect(fstatSync(context.resources.get(required)).isFile()).toBe(true);
      expect(() => context.resources.get(foreign)).toThrow("outside this selected plugin");
      return calls.body === 1 ? Effect.fail("retry") : Effect.succeed(context.input);
    },
  });
  let entered!: () => void;
  const ready = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const cancel = defineCommand({
    id: "cancel",
    source: {},
    input: RuntimeSchema.fromTypeBox(Type.Null()),
    effect: () =>
      Effect.ensuring(
        Effect.gen(function* () {
          entered();
          return yield* Effect.never;
        }),
        Effect.sync(() => {
          calls.cleanup++;
        })
      ),
  });
  const plugin = defineCliTopicPlugin({
    capability: "proof",
    services: {},
    resourceRequirements: [required],
    commands: [command, cancel],
  });
  const app = defineApp({ id: "cli.app", plugins: [plugin] });
  const profile = defineRuntimeProfile({
    id: "local",
    providers: [providerSelection({ resource: lease, provider })],
    harnesses: ["cli.native"],
  });
  const process = defineProcessCatalog({ cli: { id: "cli", roles: ["cli"] } }).cli;
  const entrypoint = defineEntrypoint({
    id: "cli",
    app,
    profile,
    process,
    identity: {
      app: app.id,
      process: process.id,
      entrypoint: "cli",
      deployment: "local",
      source: "proof",
    },
  });
  const derived = deriveRuntimeArtifacts({ entrypoint, profileId: profile.id });
  expect(derived.cliCommandSources.find(({ ref }) => ref.commandId === "retry")?.source).toBe(
    source
  );
  expect(calls).toEqual({ build: 0, acquire: 0, release: 0, decode: 0, body: 0, cleanup: 0 });
  expect(JSON.stringify(derived.portableArtifact)).not.toContain("exact-source");
  let commands: readonly LoweredCliCommand[] = [];
  const started = await startApp(entrypoint, {
    sources: { appRoot: root },
    integrations: [
      {
        surface: "cli/commands",
        harness: {
          id: "cli.native",
          roles: ["cli"],
          surfaces: ["cli/commands"],
          async mount(input) {
            commands = input.mountReadyPayloads.flatMap(({ payload }) => payload);
            return { stop: async () => {} };
          },
        },
      },
    ],
    finalization: { policy: "waitForNativeStop", deadlineMs: 1000 },
  });
  try {
    const retry = commands.find(({ ref }) => ref.commandId === "retry")!;
    expect(retry.source).toBe(source);
    await expect(retry.invoke(42)).rejects.toThrow();
    expect(calls.body).toBe(0);
    await expect(retry.invoke("native")).resolves.toBe("native");
    expect(calls.decode).toBe(1);
    expect(calls.body).toBe(2);
    const abort = new AbortController();
    const pending = commands
      .find(({ ref }) => ref.commandId === "cancel")!
      .invoke(null, { signal: abort.signal });
    const rejected = expect(pending).rejects.toThrow();
    await ready;
    abort.abort();
    await rejected;
    expect(calls.cleanup).toBe(1);
    expect(calls.release).toBe(0);
    await started.stop();
    await expect(retry.invoke("closed")).rejects.toThrow();
    expect(calls.acquire).toBe(1);
    expect(calls.release).toBe(1);
  } finally {
    await started.stop();
    await rm(root, { recursive: true, force: true });
  }
});

test("native authoring retains metadata without parsing or evaluating the body", () => {
  let called = false;
  const flags = {
    operation: Flags.string({
      relationships: [
        {
          type: "all",
          flags: [
            {
              name: "confirm",
              when: async () => {
                throw new Error("Cold native relationship evaluated");
              },
            },
          ],
        },
      ],
    }),
    confirm: Flags.boolean(),
  };
  const command = createOclifCommand({
    id: "native",
    args: {},
    flags,
    effect: ({ args }) => {
      called = true;
      return Effect.succeed(args);
    },
  });
  expect(command.kind).toBe("cli.command");
  const source = readOclifCommandSource(command.source);
  expect(source.flags).toBe(flags);
  expect(source.flags).not.toHaveProperty("json");
  expect(source.metadata).not.toHaveProperty("enableJsonFlag");
  expect(Object.isFrozen(source.metadata)).toBe(true);
  expect(command.inputSchema.decode({ args: {}, flags: {} }).success).toBe(true);
  expect(command.inputSchema.decode({ args: {}, flags: {}, extra: true }).success).toBe(false);
  expect(called).toBe(false);
});

test("native JSON output and a topic-owned json flag are independent", () => {
  const native = createOclifCommand({
    id: "native",
    args: {},
    flags: {},
    enableJsonFlag: true,
    effect({ flags }) {
      expectTypeOf(flags.json).toEqualTypeOf<boolean | undefined>();
      return Effect.succeed("ready");
    },
    present(_value, _command, { flags }) {
      expectTypeOf(flags.json).toEqualTypeOf<boolean | undefined>();
    },
  });
  const nativeSource = readOclifCommandSource(native.source);
  expect(nativeSource.metadata.enableJsonFlag).toBe(true);
  expect(nativeSource.flags).toEqual({});

  const json = Flags.boolean({ description: "Print the topic receipt", default: false });
  const custom = createOclifCommand({
    id: "custom",
    args: {},
    flags: { json },
    effect({ flags }) {
      expectTypeOf(flags.json).toEqualTypeOf<boolean>();
      return Effect.succeed(flags.json);
    },
  });
  const customSource = readOclifCommandSource(custom.source);
  expect(customSource.flags.json).toBe(json);
  expect(customSource.metadata).not.toHaveProperty("enableJsonFlag");
});

test("a topic snapshots membership and preserves the caller's command descriptors", () => {
  const required = requireResource({
    resource: defineRuntimeResource<"topic.input", string>({
      id: "topic.input",
      title: "Input",
      purpose: "Check membership timing",
    }),
    reason: "A cold selection",
  });
  const command = defineCommand({
    id: "show",
    input: RuntimeSchema.fromTypeBox(Type.String()),
    source: {},
    effect: ({ input }) => Effect.succeed(input),
  });
  const definition = defineService({ id: "topic.reader", deps: {} });
  const reader = useService(
    sealService(definition, {
      view: { read: os.handler(() => "cold") },
      project() {
        throw new Error("A definition cannot construct the service.");
      },
    })
  );
  const services = { reader };
  const commands = [command];
  const resourceRequirements = [required];
  const plugin = defineCliTopicPlugin({
    capability: "show",
    services,
    commands,
    resourceRequirements,
  });
  commands.pop();
  resourceRequirements.pop();
  services.reader = { ...reader, serviceId: "changed" };
  expect(plugin.services.reader).toBe(reader);
  expect(plugin.resourceRequirements).toEqual([required]);
  expect(plugin.commands).toHaveLength(1);
  expect(plugin.commands[0]).toBe(command);
  for (const value of [plugin, plugin.services, plugin.commands, plugin.resourceRequirements]) {
    expect(Object.isFrozen(value)).toBe(true);
  }
});

test("two apps share a CLI topic but keep their bindings, invocations and shutdown separate", async () => {
  const events: string[] = [];
  const data = defineRuntimeResource<"calendar.data", string>({
    id: "calendar.data",
    title: "Calendar",
    purpose: "Identify the selected provider",
  });
  const definition = defineService({
    id: "calendar.reader",
    deps: { data: resourceDep(data) },
    invocation: RuntimeSchema.fromTypeBox(Type.Object({ request: Type.String() })),
  });
  const contract = definition.oc.router({
    read: definition.oc.input(schemaType<string>()).output(schemaType<string>()),
  });
  const native = implement(contract).$context<
    WithEffectContext<never> & {
      deps: ServiceConstructorInput<typeof definition>["deps"];
      invocation: { request: string };
    }
  >();
  const router = native.router({
    read: native.read.effect(function* ({ context, input }) {
      yield* Effect.yieldNow;
      events.push(`read:${context.invocation.request}`);
      return [context.deps.data, context.invocation.request, input].join("/");
    }),
  });
  const reader = sealService(definition, { view: router });
  const services = { reader: useService(reader) };
  function commandFor(label: string) {
    return defineCommand({
      id: "show",
      input: RuntimeSchema.fromTypeBox(Type.Null()),
      source: {},
      effect: ({ clients, execution }: CommandExecutionContext<null, typeof services>) => {
        if (!execution.requestId) throw new Error("Missing request");
        const client = clients.reader.withInvocation({
          invocation: { request: execution.requestId },
        });
        return client.read(label);
      },
    });
  }
  const command = commandFor("fixed");
  const calendar = defineCliTopicPlugin({ capability: "calendar", services, commands: [command] });
  const other = defineCliTopicPlugin({ capability: "other", services, commands: [command] });
  const named = defineCliTopicPlugin({
    capability: "calendar",
    instance: "personal",
    services,
    commands: [command],
  });
  function configure(label: string) {
    return defineCliTopicPlugin({ capability: "summary", services, commands: [commandFor(label)] });
  }
  const selected = { pluginId: calendar.id };
  const summary = { pluginId: "cli.topic.summary" };
  async function launch(
    name: string,
    pluginIdentities: { pluginId: string; instance?: string }[],
    expected: readonly string[]
  ) {
    const provider = defineRuntimeProvider({
      id: "calendar.provider",
      title: "Selected calendar",
      provides: data,
      requires: [],
      build: () =>
        providerFx.acquireRelease({
          acquire: Effect.sync(() => {
            events.push(`open:${name}`);
            return name;
          }),
          release: () =>
            Effect.sync(() => {
              events.push(`close:${name}`);
            }),
        }),
    });
    const app = defineApp({ id: name, plugins: [calendar, other, named, configure(name)] });
    const profile = defineRuntimeProfile({
      id: "local",
      providers: [providerSelection({ resource: data, provider })],
      harnesses: ["cli.native"],
    });
    const process = defineProcessCatalog({
      cli: { id: "cli", roles: ["cli"], pluginIdentities },
    }).cli;
    const entrypoint = defineEntrypoint({
      id: "cli",
      app,
      profile,
      process,
      identity: {
        app: name,
        process: "cli",
        entrypoint: "cli",
        deployment: "local",
        source: "test",
      },
    });
    const commands = new Map<string, LoweredCliCommand>();
    const started = await startApp(entrypoint, {
      sources: { appRoot: tmpdir() },
      integrations: [
        {
          surface: "cli/commands",
          harness: {
            id: "cli.native",
            roles: ["cli"],
            surfaces: ["cli/commands"],
            async mount({ mountReadyPayloads }) {
              // This host requires exactly the requested unnamed topics. Command ID alone is ambiguous.
              for (const { capability, instance, payload } of mountReadyPayloads) {
                if (
                  instance !== undefined ||
                  !expected.includes(capability) ||
                  commands.has(capability) ||
                  payload.length !== 1 ||
                  payload[0].ref.commandId !== "show"
                ) {
                  events.push(`refused:${name}`);
                  throw new Error("Unexpected calendar selection");
                }
                commands.set(capability, payload[0]);
              }
              if (commands.size !== expected.length) throw new Error("Missing calendar selection");
              return { stop: async () => {} };
            },
          },
        },
      ],
      finalization: { policy: "waitForNativeStop", deadlineMs: 1000 },
    });
    return {
      show: (requestId: string, topic = "calendar") =>
        commands.get(topic)!.invoke(null, { requestId }),
      stop: () => started.stop(),
    };
  }
  expect(events).toEqual([]);
  for (const wrong of [{ pluginId: other.id }, { pluginId: named.id, instance: named.instance }]) {
    for (const selection of [[wrong], [selected, wrong]]) {
      await expect(launch("wrong", selection, ["calendar"])).rejects.toThrow();
      expect(events.splice(0)).toEqual(["open:wrong", "refused:wrong", "close:wrong"]);
    }
  }
  const east = await launch("east", [selected, summary], ["calendar", "summary"]);
  try {
    const west = await launch("west", [selected, summary], ["calendar", "summary"]);
    try {
      await expect(
        Promise.all([
          east.show("one"),
          west.show("two"),
          east.show("three"),
          west.show("four", "summary"),
        ])
      ).resolves.toEqual([
        "east/one/fixed",
        "west/two/fixed",
        "east/three/fixed",
        "west/four/west",
      ]);
      await east.stop();
      await expect(east.show("closed")).rejects.toThrow();
      await expect(west.show("five")).resolves.toBe("west/five/fixed");
    } finally {
      await west.stop();
    }
  } finally {
    await east.stop();
  }
  expect(events.filter((event) => !event.startsWith("read:"))).toEqual([
    "open:east",
    "open:west",
    "close:east",
    "close:west",
  ]);
});

test("native CLI typing preserves client membership and exact Effect channels", () => {
  const definition = defineService({ id: "cli.typed", deps: {} });
  const service = sealService(definition, {
    view: { read: os.handler(() => "cold") },
    project() {
      throw new Error("cold");
    },
  });
  const services = { reader: useService(service) };
  const command = createOclifCommand({
    id: "typed",
    args: {},
    flags: {},
    effect: function* (context: OclifCommandContext<{}, {}, typeof services>) {
      if (false) {
        // @ts-expect-error Native projection does not add undeclared clients.
        context.clients.missing;
        // @ts-expect-error An absent invocation lane cannot acquire invented data.
        context.clients.reader.withInvocation({ invocation: "invented" });
      }
      return yield* Effect.fail({ _tag: "TypedCliFailure" as const });
    },
  });
  defineCliTopicPlugin({ capability: "typed", services, commands: [command] });
  createOclifCommand({
    id: "inline",
    args: {},
    flags: {
      uppercase: Flags.boolean({ default: false }),
      mode: Flags.boolean({ required: true, parse: async (on) => (on ? "loud" : "quiet") }),
      label: Flags.string(),
    },
    effect({ flags }) {
      expectTypeOf(flags.uppercase).toEqualTypeOf<boolean>();
      expectTypeOf<typeof flags.mode>().toEqualTypeOf<"loud" | "quiet">();
      expectTypeOf(flags.label).toEqualTypeOf<string | undefined>();
      return Effect.succeed(flags);
    },
    present(value, _cli, { flags }) {
      expectTypeOf(flags.uppercase).toEqualTypeOf<boolean>();
      expectTypeOf<typeof flags.mode>().toEqualTypeOf<"loud" | "quiet">();
      expectTypeOf(value.uppercase).toEqualTypeOf<boolean>();
      expectTypeOf<typeof value.mode>().toEqualTypeOf<"loud" | "quiet">();
    },
  });
  const constant = createOclifCommand({
    id: "constant",
    args: { name: Args.string({ required: true }) },
    flags: { count: Flags.integer({ required: true }) },
    effect: function* () {
      return "ready" as const;
    },
    present(value, cli, { args, flags }) {
      const ready: "ready" = value;
      cli.log(ready, args.name.toUpperCase(), flags.count.toFixed());
      // @ts-expect-error Only the declared arguments are available.
      args.missing;
      // @ts-expect-error The parsed count is a number.
      flags.count.toUpperCase();
      // @ts-expect-error The presenter receives only declared flags.
      flags.missing;
    },
  });
  type Equal<A, B> =
    (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
  type DescriptorChannels<T> =
    T extends import("../src/plugins/cli/effect/index").CommandDescriptor<
      infer _I,
      infer A,
      infer E,
      infer R,
      infer _C
    >
      ? [A, E, R]
      : never;
  const channels: Equal<DescriptorChannels<typeof constant>, ["ready", never, never]> = true;
  expect(channels).toBe(true);
  if (false) {
    createOclifCommand({
      id: "invalid",
      args: {},
      // @ts-expect-error A parsed boolean is not an Oclif flag definition.
      flags: { uppercase: false },
      effect: () => Effect.succeed("invalid"),
    });
    // @ts-expect-error The plugin must actually supply the declared reader.
    defineCliTopicPlugin({ capability: "missing", services: {}, commands: [command] });
    // @ts-expect-error Promise is not a native local Effect program.
    createOclifCommand({ id: "promise", args: {}, flags: {}, effect: async () => "wrong" });
  }
});
