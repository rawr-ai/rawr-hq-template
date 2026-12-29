import type { InferClientError } from "@orpc/client";
import type { RouterClient } from "@orpc/server";
import { os } from "@orpc/server";
import { Effect } from "effect";
import { expectTypeOf } from "vitest";
import {
  defineServerApiPlugin,
  defineServerInternalPlugin,
  type ServerApiPluginDefinition,
  type ServerApiPluginInput,
  type ServerPluginContext,
  type ServerWebSocket,
  type ServerWebSocketContext,
  type ServerWebSocketOpenContext,
  useService,
} from "../src/plugins/server";
import "../src/plugins/server/effect";
import type { createFileService } from "./fixtures/server/service/impl";

declare const file: ReturnType<typeof createFileService>;
const services = { file: useService(file) };
const http = os.$context<ServerPluginContext<typeof services>>();
const audit = http.handler(({ context }) => context.request.url);
const shared = os
  .$context<Pick<ServerPluginContext<typeof services>, "clients">>()
  .handler(() => true);
const api = {
  capability: "assets",
  services,
  routeBase: "/api",
  api: () => ({ shared, audit }),
} as const;
const create = defineServerApiPlugin.factory();
// HTTP-only declarations keep their original variance and factory shape.
const ordinary = { ...api, api: () => ({ hello: os.handler(() => "hello") }) };
const typed: ServerApiPluginInput<
  "assets",
  typeof services,
  ReturnType<typeof ordinary.api>
> = ordinary;
const widened: ServerApiPluginInput<"assets", typeof services> = ordinary;
const general: ServerApiPluginInput = widened;
const current: ServerApiPluginDefinition = create(typed)();
const precise = defineServerApiPlugin.factory<void>()(() => typed)();
defineServerApiPlugin.factory<undefined>()(() => general)();
declare const hello: RouterClient<ReturnType<typeof precise.api>>;
expectTypeOf(hello.hello()).resolves.toEqualTypeOf<string>();
expectTypeOf(current.surface).toEqualTypeOf<"server/api">();

const selected = create({
  ...api,
  webSocket: {
    path: "/live",
    async admit(request, signal) {
      if (signal.aborted || !request.headers.has("cookie"))
        return new Response(null, { status: 403 });
      return { caller: { actor: "reader", session: { grants: ["list"] } } };
    },
    open(context) {
      expectTypeOf(context).toMatchTypeOf<
        ServerWebSocketOpenContext<typeof services, { actor: string }>
      >();
      expectTypeOf(context.caller.actor).toEqualTypeOf<string>();
      expectTypeOf(context.signal).toEqualTypeOf<AbortSignal>();
      expectTypeOf(context.withdraw({ code: 4001, reason: "Replaced" })).toBeVoid();
      // @ts-expect-error Admission consumed the request.
      void context.request;
      // @ts-expect-error Plain admission supplies no setup evidence.
      void context.handoff;
      // @ts-expect-error Only the declared services are available.
      void context.clients.other;
      // @ts-expect-error No workflow dispatchers are declared.
      void context.workflows.other;
      // @ts-expect-error The runtime owns the connection scope.
      void context.scope;
      // @ts-expect-error The service accepts no live socket controls.
      context.clients.file.withInvocation({ invocation: context.withdraw });
      // @ts-expect-error Admission claims remain immutable during setup.
      context.caller.session.grants.push("write");
      return Effect.acquireRelease(
        context.clients.file
          .withInvocation({ invocation: undefined })
          .read()
          .pipe(Effect.map((name) => ({ name }))),
        () => Effect.void
      );
    },
    router: (rpc) => ({
      shared,
      name: rpc.handler(({ context }) => context.connection.name),
      read: rpc.effect(function* ({ context, signal }) {
        expectTypeOf(context.caller).toEqualTypeOf<{
          readonly actor: string;
          readonly session: { readonly grants: readonly string[] };
        }>();
        expectTypeOf(context.connection).toEqualTypeOf<{ name: string }>();
        // @ts-expect-error Calls cannot withdraw the peer through their context.
        void context.withdraw;
        // @ts-expect-error Only admission can establish the peer's caller.
        context.caller.actor = "writer";
        // @ts-expect-error Nested claims are immutable across overlapping calls.
        context.caller.session.grants.push("write");
        expectTypeOf(signal).toEqualTypeOf<AbortSignal | undefined>();
        // @ts-expect-error A socket call has no HTTP request.
        void context.request;
        // @ts-expect-error Only the declared services are available.
        void context.clients.other;
        // @ts-expect-error Only the verifier's claims are available.
        void context.caller.admin;
        return yield* context.clients.file.withInvocation({ invocation: undefined }).read();
      }),
    }),
  },
})();
expectTypeOf(selected.webSocket.open).toBeFunction();
type Client = RouterClient<ReturnType<typeof selected.webSocket.router>>;
declare const live: Client;
declare const published: RouterClient<ReturnType<typeof selected.api>>;
expectTypeOf(live.name()).resolves.toEqualTypeOf<string>();
expectTypeOf(live.read()).resolves.toEqualTypeOf<string>();
expectTypeOf(live.shared()).resolves.toEqualTypeOf<boolean>();
expectTypeOf(published.shared()).resolves.toEqualTypeOf<boolean>();
// @ts-expect-error No HTTP route can be reached through the socket by default.
live.audit();
// @ts-expect-error Socket-only methods do not appear on the published HTTP router.
published.read();
// @ts-expect-error The caller cannot supply identity to the no-input method.
live.read({ actor: "other" });

const reader = os.$context<ServerWebSocketContext<typeof services, { actor: string }>>();
const route = reader.handler(({ context }) => context.caller.actor);
const socket = {
  path: "/live",
  admit: () => ({ caller: { actor: "reader" } }),
  router: () => ({ route }),
} as const;
const withOptions = defineServerApiPlugin.factory<{ path: `/${string}` }>()((options) => ({
  ...api,
  webSocket: { ...socket, path: options.path },
}))({ path: "/events" });
type Settings = { actor: string };
const dynamic = defineServerApiPlugin.factory<Settings>()((settings: Settings) => ({
  ...api,
  webSocket: {
    path: "/configured",
    admit: () => ({ caller: { actor: settings.actor } }),
    open: ({ caller }) => Effect.log(caller.actor),
    router: (rpc) => ({
      who: rpc.handler(({ context }) => {
        expectTypeOf(context.caller.actor).toEqualTypeOf<string>();
        expectTypeOf(context.clients.file).not.toBeAny();
        expectTypeOf(context.connection).toBeVoid();
        return context.caller.actor;
      }),
    }),
  },
}))({ actor: "dynamic" });
declare const scoped: RouterClient<ReturnType<typeof dynamic.webSocket.router>>;
expectTypeOf(scoped.who()).resolves.toEqualTypeOf<string>();
declare const configured: RouterClient<ReturnType<typeof withOptions.webSocket.router>>;
expectTypeOf(configured.route()).resolves.toEqualTypeOf<string>();
create({
  ...api,
  webSocket: {
    ...socket,
    router: (rpc) => ({
      who: rpc.handler(({ context }) => {
        // @ts-expect-error No open hook provided a binding.
        void context.connection;
        return context.caller.actor;
      }),
    }),
  },
});
declare const dependency: Effect.Effect<void, never, { readonly unrelated: string }>;
// @ts-expect-error The connection scope supplies no arbitrary dependencies.
create({ ...api, webSocket: { ...socket, open: () => dependency } });
// @ts-expect-error Setup returns an Effect, never a Promise.
create({ ...api, webSocket: { ...socket, open: async () => ({ name: "peer" }) } });
type Bound = ServerWebSocketContext<typeof services, { actor: string }, {}, { name: string }>;
const bound = os.$context<Bound>().handler(({ context }) => context.connection.name);
const open = () => Effect.succeed({ name: "peer" });
declare const enabled: boolean;
const optionalSetup = enabled ? { open } : {};
const gated = create({
  ...api,
  webSocket: {
    path: "/gated",
    async admit(request, signal) {
      if (signal.aborted || !request.headers.has("cookie"))
        return new Response(null, { status: 403 });
      return { caller: { actor: "reader" }, handoff: "verified" };
    },
    open({ caller, handoff }) {
      expectTypeOf(caller).toEqualTypeOf<{ readonly actor: string }>();
      expectTypeOf(handoff).toEqualTypeOf<"verified">();
      // @ts-expect-error Setup evidence is separate from caller claims.
      void caller.handoff;
      return Effect.succeed({ name: caller.actor, current: (): boolean => true });
    },
    canSend(connection) {
      expectTypeOf(connection).toEqualTypeOf<{ name: string; current: () => boolean }>();
      // @ts-expect-error The predicate receives only the open result.
      void connection.handoff;
      return connection.current();
    },
    router: (rpc) => ({
      inspect: rpc.errors({ FORBIDDEN: {} }).handler(({ context }) => {
        expectTypeOf(context.caller).toEqualTypeOf<{ readonly actor: string }>();
        expectTypeOf(context.connection.name).toEqualTypeOf<string>();
        // @ts-expect-error Calls do not receive setup evidence.
        void context.handoff;
        return context.connection.name;
      }),
    }),
  },
})();
type Guarded = RouterClient<ReturnType<typeof gated.webSocket.router>>;
declare const guarded: Guarded;
expectTypeOf(guarded.inspect()).resolves.toEqualTypeOf<string>();
type Failure = Extract<InferClientError<Guarded["inspect"]>, { code: string }>;
expectTypeOf<Failure["code"]>().toEqualTypeOf<"FORBIDDEN">();
const verified = () => ({ caller: { actor: "reader" }, handoff: "verified" });
const configuredGate = defineServerApiPlugin.factory<Settings>()((settings: Settings) => ({
  ...api,
  webSocket: {
    ...socket,
    admit: () => ({ caller: { actor: settings.actor }, handoff: settings.actor }),
    open: ({ handoff }) => Effect.succeed({ valid: handoff.length > 0 }),
    canSend: (connection) => connection.valid,
  },
}))({ actor: "reader" });
expectTypeOf(configuredGate.webSocket.open).toBeFunction();
function partialAdmission() {
  if (enabled) return { caller: { actor: "reader" } };
  return { caller: { actor: "reader" }, handoff: "verified" };
}
// @ts-expect-error A successful branch cannot omit selected setup evidence.
create({ ...api, webSocket: { ...socket, admit: partialAdmission, open } });
const invalidAdmission = () => ({ caller: { actor: "reader" }, handoff: { token: "private" } });
// @ts-expect-error Setup accepts only one immutable string.
create({ ...api, webSocket: { ...socket, admit: invalidAdmission, open } });
// @ts-expect-error A handoff has no consumer without open.
create({ ...api, webSocket: { ...socket, admit: verified } });
// @ts-expect-error An optional hook can drop admitted evidence.
create({ ...api, webSocket: { ...socket, admit: verified, ...optionalSetup } });
// @ts-expect-error Only a real binding can support the send predicate.
create({ ...api, webSocket: { ...socket, canSend: () => true } });
// @ts-expect-error A conditional setup cannot guarantee a binding.
create({ ...api, webSocket: { ...socket, ...optionalSetup, canSend: () => true } });
// @ts-expect-error A void hook still runs but supplies no value to check.
create({ ...api, webSocket: { ...socket, open: () => Effect.void, canSend: () => true } });
// @ts-expect-error Null supplies no value to check.
create({ ...api, webSocket: { ...socket, open: () => Effect.succeed(null), canSend: () => true } });
// @ts-expect-error No asynchronous work may intervene between the check and enqueue.
create({ ...api, webSocket: { ...socket, open, canSend: async () => true } });
const requiresId = (value: { id: number }) => value.id > 0;
// @ts-expect-error A predicate cannot require a different connection.
create({ ...api, webSocket: { ...socket, open, canSend: requiresId } });
create({ ...api, webSocket: { ...socket, open, router: () => ({ bound }) } });
// @ts-expect-error A conditional spread can omit the hook that supplies the binding.
create({ ...api, webSocket: { ...socket, ...optionalSetup, router: () => ({ bound }) } });
// @ts-expect-error A prebuilt route cannot require a binding without an open hook.
create({ ...api, webSocket: { ...socket, router: () => ({ bound }) } });
// @ts-expect-error A prebuilt route must accept the actual binding.
create({ ...api, webSocket: { ...socket, open: () => Effect.void, router: () => ({ bound }) } });
// @ts-expect-error An explicit binding also requires an open hook.
const typedSocket: ServerWebSocket<
  typeof services,
  { actor: string },
  { route: typeof route },
  {},
  { name: string }
> = socket;
const privileged = (_: ServerWebSocketOpenContext<typeof services, { admin: boolean }>) =>
  Effect.void;
// @ts-expect-error Setup must accept the claims returned by admission.
create({ ...api, webSocket: { ...socket, open: privileged } });
// @ts-expect-error A true value alone does not establish an identity.
create({ ...api, webSocket: { ...socket, admit: () => true } });
// @ts-expect-error The selected procedure requires a string actor.
create({ ...api, webSocket: { ...socket, admit: () => ({ caller: { actor: 1 } }) } });
// @ts-expect-error An HTTP-only procedure cannot handle socket calls.
create({ ...api, webSocket: { ...socket, router: () => ({ audit }) } });
// @ts-expect-error The HTTP route cannot assume a socket caller.
create({ ...api, api: () => ({ route }), webSocket: socket });
// @ts-expect-error A selected socket procedure cannot require undeclared clients.
create({ ...api, services: {}, api: () => ({}), webSocket: socket });
defineServerInternalPlugin.factory()({
  capability: "private",
  services,
  routeBase: "/internal",
  internal: () => ({ audit }),
  // @ts-expect-error An internal surface cannot opt into browser calls.
  webSocket: socket,
});
