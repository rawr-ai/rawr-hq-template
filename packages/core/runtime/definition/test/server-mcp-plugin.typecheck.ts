import { expectTypeOf } from "bun:test";
import { type as schemaType } from "@orpc/contract";
import { Context, Effect, Layer, Schema } from "effect";
import { McpServer, Tool, Toolkit } from "effect/ai";

import { defineRuntimeResource, requireResource } from "../src/resource";
import {
  defineServerMcpPlugin,
  type ServerMcpPluginContext,
  type ServerMcpRegistrations,
} from "../src/server-mcp-plugin";
import { defineService, sealService, useService } from "../src/service";

export function assertServerMcpPluginTypes(): void {
  const definition = defineService({ id: "mcp-type-proof", deps: {} });
  const contract = definition.oc.router({ read: definition.oc.output(schemaType<string>()) });
  const service = sealService(definition, {
    contract,
    construct: () => {
      throw new Error("Cold type proof must not construct a service.");
    },
  });
  const services = { selected: useService(service) };
  const resource = defineRuntimeResource<"label", string>({
    id: "label",
    title: "Label",
    purpose: "Type proof",
  });
  const requirement = requireResource({ resource, instance: "primary", reason: "Read label" });
  const tools = Toolkit.make(Tool.make("label", { success: Schema.String }));
  const plugin = defineServerMcpPlugin({
    capability: "labels",
    instance: "primary",
    services,
    resourceRequirements: [requirement],
    register(context) {
      const exactContext: ServerMcpPluginContext<typeof services> = context;
      const label: string = exactContext.resources.get(requirement);
      const read = context.clients.selected.withInvocation({}).read;
      // @ts-expect-error Undeclared clients are unavailable.
      context.clients.other;
      // @ts-expect-error The native transport owns the request.
      context.request;
      // @ts-expect-error An MCP author receives only declared clients and resources.
      context.workflows;
      void read;
      return McpServer.toolkit(tools).pipe(
        Layer.provide(tools.toLayer({ label: () => Effect.succeed(label) }))
      );
    },
  });
  expectTypeOf(plugin.instance).toEqualTypeOf<"primary" | undefined>();
  const id: "server.mcp.labels" = plugin.id;
  const surface: "server/mcp" = plugin.surface;
  const resources: readonly [typeof requirement] = plugin.resourceRequirements;
  const register: (context: ServerMcpPluginContext<typeof services>) => ServerMcpRegistrations =
    plugin.register;
  void [id, surface, resources, register];

  type Options = { label: string };
  const configurable = (options: Options) =>
    defineServerMcpPlugin({
      capability: "configured",
      services,
      register({ clients }) {
        void clients.selected.withInvocation({}).read;
        // @ts-expect-error Configurable catalogues expose only selected services.
        void clients.other;
        return McpServer.toolkit(tools).pipe(
          Layer.provide(tools.toLayer({ label: () => Effect.succeed(options.label) }))
        );
      },
    });
  const configured = configurable({ label: "selected" });
  const selected: typeof services = configured.services;
  void selected;
  // @ts-expect-error The configurable function requires its options.
  configurable();

  defineServerMcpPlugin({
    capability: "invalid",
    services: {},
    // @ts-expect-error A callback must return a native registration layer.
    register: () => Effect.void,
  });
  const Foreign = Context.Service<{ enabled: boolean }>("mcp-type-proof/foreign");
  const foreignRegistration = () => Layer.effectDiscard(Foreign);
  type Register = Parameters<typeof defineServerMcpPlugin<"foreign", {}>>[0]["register"];
  expectTypeOf<Layer.Services<ReturnType<typeof foreignRegistration>>>().toEqualTypeOf<{
    enabled: boolean;
  }>();
  expectTypeOf(foreignRegistration).not.toExtend<Register>();
  defineServerMcpPlugin({
    capability: "host-owned",
    services: {},
    register: () => Layer.empty,
    // @ts-expect-error The plugin does not author a transport path.
    path: "/mcp",
  });
}
