import type { RouterClient } from "@orpc/server";
import { os } from "@orpc/server";
import { expectTypeOf } from "vitest";
import {
  defineServerApiPlugin,
  defineServerInternalPlugin,
  type ServerApiPluginDefinition,
  type ServerApiPluginInput,
  type ServerPluginContext,
  type ServerWebSocketContext,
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
    router: (rpc) => ({
      shared,
      read: rpc.effect(function* ({ context, signal }) {
        expectTypeOf(context.caller).toEqualTypeOf<{
          readonly actor: string;
          readonly session: { readonly grants: readonly string[] };
        }>();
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
type Client = RouterClient<ReturnType<typeof selected.webSocket.router>>;
declare const live: Client;
declare const published: RouterClient<ReturnType<typeof selected.api>>;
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
    router: (rpc) => ({
      who: rpc.handler(({ context }) => {
        expectTypeOf(context.caller.actor).toEqualTypeOf<string>();
        expectTypeOf(context.clients.file).not.toBeAny();
        return context.caller.actor;
      }),
    }),
  },
}))({ actor: "dynamic" });
declare const scoped: RouterClient<ReturnType<typeof dynamic.webSocket.router>>;
expectTypeOf(scoped.who()).resolves.toEqualTypeOf<string>();
declare const configured: RouterClient<ReturnType<typeof withOptions.webSocket.router>>;
expectTypeOf(configured.route()).resolves.toEqualTypeOf<string>();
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
