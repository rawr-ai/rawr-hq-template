import { defineRuntimeResource } from "@habitat-ai/sdk/runtime/resources";
import "@habitat-ai/sdk/plugins/server/effect";
import type { EffectContext } from "@habitat-ai/sdk/effect/context";
import {
  defineService,
  resourceDep,
  type ServiceBoundaryContext,
  type ServiceConstructorInput,
  sealService,
} from "@habitat-ai/sdk/service";
import { type as schemaType } from "@orpc/contract";
import { createRouterClient, implement } from "@orpc/server";

export const calendar = defineRuntimeResource<"calendar.data", { read(): string }>({
  id: "calendar.data",
  title: "Calendar",
  purpose: "Read the selected calendar",
});
const definition = defineService({ id: "today", deps: { calendar: resourceDep(calendar) } });
type Deps = ServiceConstructorInput<typeof definition>["deps"];
type Empty = Readonly<Record<string, never>>;
type Context = ServiceBoundaryContext<Deps, Empty, Empty, Empty, Empty>;
type ImplContext = Context & { readonly "effect/context": EffectContext<never> };
const contract = { read: definition.oc.input(schemaType<void>()).output(schemaType<string>()) };
const impl = implement(contract).$context<ImplContext>();
const router = impl.router({
  read: impl.read.effect(function* ({ context: { deps } }) {
    return deps.calendar.read();
  }),
});

export const today = sealService(definition, {
  contract,
  construct: ({ clients, deps }) => ({
    kind: "service.client.construction-bound",
    serviceId: definition.id,
    withInvocation: () =>
      clients.bind({
        context: () =>
          ({ deps, scope: {}, config: {}, invocation: {}, provided: {} }) satisfies Context,
        createNativeClient: (options) => createRouterClient(router, options),
      }),
  }),
});
