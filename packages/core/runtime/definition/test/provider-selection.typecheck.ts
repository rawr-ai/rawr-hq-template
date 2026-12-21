import { Effect } from "effect";
import { Type } from "typebox";

import { RuntimeSchema } from "../../schema/src/runtime-schema";
import { defineRuntimeProfile, type ProviderSelection, providerSelection } from "../src/profile";
import { defineRuntimeProvider, type RuntimeProvider } from "../src/provider";
import { type ProviderEffectPlan, providerFx } from "../src/provider-effect-plan";
import {
  defineRuntimeResource,
  type RuntimeResource,
  type RuntimeResourceValue,
  requireResource,
} from "../src/resource";

interface Source {
  read(): string;
}
class OpenFailed {
  readonly _tag = "OpenFailed";
}

const files = defineRuntimeResource<"files", Source>({
  id: "files",
  title: "Files",
  purpose: "Read input",
});
const backup = defineRuntimeResource<"backup", Source>({
  id: "backup",
  title: "Backup",
  purpose: "Read previous input",
});
const queue = defineRuntimeResource<"queue", { send(path: string): void }>({
  id: "queue",
  title: "Queue",
  purpose: "Notify observers",
});
const incompatible = defineRuntimeResource<"files", { write(path: string): void }>({
  id: "files",
  title: "Write-only files",
  purpose: "Write output",
});
const notify = requireResource({ resource: queue, reason: "Notify on open" });
const reader = defineRuntimeProvider({
  id: "reader",
  title: "Reader",
  provides: files,
  requires: [notify],
  configSchema: RuntimeSchema.fromTypeBox(Type.Object({ path: Type.String() })),
  build: ({ config, resources }) =>
    providerFx.acquireRelease({
      acquire: providerFx.tryPromise({
        try: () => {
          resources.get(notify).send(config.path);
          return { read: () => config.path };
        },
        catch: () => new OpenFailed(),
      }),
      release: () => Effect.void,
    }),
});

function inMemory<R extends RuntimeResource>(resource: R, open: () => RuntimeResourceValue<R>) {
  return defineRuntimeProvider({
    id: resource.id,
    title: resource.title,
    provides: resource,
    requires: [],
    build: () =>
      providerFx.acquireRelease({ acquire: Effect.sync(open), release: () => Effect.void }),
  });
}

const alternate = inMemory(files, () => ({ read: () => "cached" }));
const out = inMemory(queue, () => ({ send: () => undefined }));
const first = providerSelection({
  provider: reader,
  config: { kind: "runtime.config", key: "in" },
});
const second = providerSelection({ resource: queue, provider: out });
const profile = defineRuntimeProfile({ id: "local", providers: [first, second] });
const selected = providerSelection(profile.providers[0]);
const previouslyTyped: readonly ProviderSelection[] = profile.providers;
previouslyTyped.map(providerSelection);

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Assert<T extends true> = T;
export type SelectionTypes = [
  Assert<Equal<typeof selected.resource, typeof files>>,
  Assert<Equal<typeof selected.provider, typeof reader>>,
  Assert<Equal<Parameters<typeof selected.provider.build>[0]["config"]["path"], string>>,
  Assert<Equal<ReturnType<typeof selected.provider.build>, ProviderEffectPlan<Source, OpenFailed>>>,
  Assert<Equal<typeof second, ProviderSelection<typeof out>>>,
];

function select<R extends RuntimeResource>(resource: R, provider: RuntimeProvider<R>) {
  return providerSelection({ resource, provider });
}

function checkBindings(flag: boolean) {
  providerSelection({ resource: files, provider: flag ? reader : alternate });
  const chosen = flag ? providerSelection(first) : providerSelection(second);
  defineRuntimeProfile({ id: "chosen", providers: [chosen] });
  select(files, alternate);

  const providers: ProviderSelection[] = [providerSelection({ provider: reader })];
  providers.push(providerSelection({ resource: queue, provider: out }));
  // @ts-expect-error Widening the accumulator preserves checks at each individual call.
  providers.push(providerSelection({ resource: files, provider: out }));

  // @ts-expect-error A separately constructed provider supplies a different resource.
  providerSelection({ resource: files, provider: out });
  // @ts-expect-error The same port shape does not make a different ID interchangeable.
  providerSelection({ resource: backup, provider: reader });
  // @ts-expect-error A matching ID cannot satisfy an incompatible value contract.
  providerSelection({ resource: incompatible, provider: reader });
  // @ts-expect-error One branch of the provider choice supplies the wrong resource.
  providerSelection({ resource: files, provider: flag ? reader : out });
  // @ts-expect-error Reusing a selection still checks its provider.
  providerSelection({ ...first, provider: out });
  // @ts-expect-error Reusing a selection still checks its resource.
  providerSelection({ ...first, resource: backup });
  // @ts-expect-error A provider is required even when the resource is explicit.
  providerSelection({ resource: files, provider: 42 });
  // @ts-expect-error The inferred descriptor determines the factory's value.
  inMemory(files, () => ({ send: () => undefined }));
  // @ts-expect-error Configuration accepts only the runtime reference fields.
  providerSelection({ provider: reader, config: { kind: "runtime.config", key: "in", extra: 1 } });
}
void checkBindings;
