import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import * as ts from "typescript";
import { expect } from "vitest";

// Compile the public examples against a real factory. Only its emitted package
// declarations survive into the generated workspace's host typecheck.
export async function prepareInstalledServicePorts(serviceRoot: string, readme: string) {
  const section = readme
    .split(/^### Name a capability the host supplies$/mu)[1]
    ?.split(/^### /mu)[0];
  const examples = Array.from(
    section?.matchAll(/^```ts\r?\n([\s\S]+?)^```\r?$/gmu) ?? [],
    (match) => match[1]
  );
  expect(examples).toHaveLength(3);
  const [portExports, host, sibling] = examples;
  const source = await mkdtemp(path.join(serviceRoot, "play-source-"));
  const fixture = await mkdtemp(path.join(serviceRoot, "src/installed-ports-"));
  const outDir = path.join(fixture, "node_modules/@fixture/play");
  try {
    await mkdir(path.join(source, "service/model/ports"), { recursive: true });
    await writeFile(
      path.join(source, "service/model/ports/index.ts"),
      `
export interface Controller { read(id: string): string }
export interface Records { save(id: string): void }
`
    );
    await writeFile(
      path.join(source, "service/contract.ts"),
      `
import { oc, type as schema } from "@orpc/contract";
export type Request = { id: string; privateRevision: number };
export const contract = oc.router({ read: oc.input(schema<Request>()).output(schema<string>()) });
`
    );
    await writeFile(
      path.join(source, "service/router.ts"),
      `
import type { WithEffectContext } from "@orpc/effect";
import { implement } from "@orpc/server";
import { contract } from "./contract.js";
import type { Controller, Records } from "./model/ports/index.js";
const impl = implement(contract).$context<WithEffectContext<never> & { controller: Controller; records: Records }>();
export const router = impl.router({
  read: impl.read.handler(({ input, context }) => {
    context.records.save(input.id);
    return context.controller.read(input.id);
  }),
});
`
    );
    const client = path.join(source, "client.ts");
    await writeFile(
      client,
      `
import { defineService, sealService } from "@habitat-ai/sdk/service";
import { createRouterClient } from "@orpc/server";
import { contract } from "./service/contract.js";
import { router } from "./service/router.js";
${portExports}
export function makePlay(projectController: () => Controller, records: Records) {
  const definition = defineService({ id: "play", deps: {} });
  return sealService(definition, {
    contract,
    construct: ({ clients }) => {
      const controller = projectController();
      return {
        kind: "service.client.construction-bound",
        serviceId: definition.id,
        withInvocation: () => clients.bind({
          context: () => ({ controller, records }),
          createNativeClient: (options) => createRouterClient(router, options),
        }),
      };
    },
  });
}
export type Play = ReturnType<typeof makePlay>;
`
    );
    const program = ts.createProgram([client], {
      types: [],
      module: ts.ModuleKind.NodeNext,
      target: ts.ScriptTarget.ES2022,
      strict: true,
      skipLibCheck: true,
      declaration: true,
      emitDeclarationOnly: true,
      rootDir: source,
      outDir,
    });
    const diagnosticText = (d: ts.Diagnostic) =>
      ts.flattenDiagnosticMessageText(d.messageText, "\n");
    expect(ts.getPreEmitDiagnostics(program).map(diagnosticText)).toEqual([]);
    const emitted = program.emit();
    expect(emitted.diagnostics.map(diagnosticText)).toEqual([]);
    expect(emitted.emitSkipped).toBe(false);
    await writeFile(
      path.join(outDir, "package.json"),
      JSON.stringify({
        name: "@fixture/play",
        type: "module",
        exports: { "./client": { types: "./client.d.ts" } },
      })
    );
    await writeFile(
      path.join(fixture, "host.ts"),
      `
${host}
export { play };
// @ts-expect-error A host must supply a real record store.
makePlay(() => ({ read: (id) => id }), {});
// @ts-expect-error The projection must satisfy Controller.
makePlay(() => ({ read: () => 42 }), records);
// @ts-expect-error The handle does not grant access to construction.
play.construct;
// @ts-expect-error The private aggregate stays inside the service.
export type LeakedContract = typeof import("@fixture/play/client").contract;
// @ts-expect-error A private procedure input is not a construction port.
export type LeakedRequest = import("@fixture/play/client").Request;
`
    );
    await writeFile(
      path.join(fixture, "sibling.ts"),
      `
import { defineService, serviceDep, type ServiceConstructorInput } from "@habitat-ai/sdk/service";
import type { Effect } from "effect";
import { play } from "./host.js";
${sibling}
function makeSibling(play: Play) {
  const definition = defineService({ id: "sibling", deps: { play: serviceDep(play) } });
  return (deps: ServiceConstructorInput<typeof definition>["deps"]): Deps => deps;
}
export const project = makeSibling(play);
export function read(bound: BoundPlay): Effect.Effect<string, unknown> {
  const client = bound.withInvocation({});
  // @ts-expect-error Service calls still require the complete operation input.
  client.read({ id: "turn" });
  return client.read({ id: "turn", privateRevision: 1 });
}
`
    );
    return fixture;
  } catch (error) {
    await rm(fixture, { recursive: true, force: true });
    throw error;
  } finally {
    await rm(source, { recursive: true, force: true });
  }
}
