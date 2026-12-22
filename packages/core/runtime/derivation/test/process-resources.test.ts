import { expect, test } from "bun:test";

import {
  defineApp,
  defineEntrypoint,
  defineProcessCatalog,
  type ProcessDefinition,
} from "../../definition/src/app";
import { defineWebAppPlugin, type PluginDefinition } from "../../definition/src/plugin";
import {
  defineRuntimeProfile,
  type ProviderSelection,
  providerSelection,
} from "../../definition/src/profile";
import { requireResource } from "../../definition/src/resource";
import { readRuntimeDerivationHandoff } from "../src/derivation-handoff";
import { deriveRuntimeArtifacts } from "../src/derive-runtime-artifacts";
import {
  processResourceFixture,
  zeroProcessResourceCalls,
} from "./helpers/process-resource-fixture";

function deriveWithProviders(
  fixture: ReturnType<typeof processResourceFixture>,
  providers: readonly unknown[]
) {
  const profile = defineRuntimeProfile({ ...fixture.entrypoint.profile, providers });
  const entrypoint = defineEntrypoint({ ...fixture.entrypoint, profile });
  return deriveRuntimeArtifacts({ entrypoint, profileId: profile.id });
}

function deriveWithSelection(
  fixture: ReturnType<typeof processResourceFixture>,
  plugins: readonly PluginDefinition[],
  process: ProcessDefinition
) {
  const app = defineApp({ id: fixture.entrypoint.app.id, plugins });
  const entrypoint = defineEntrypoint({ ...fixture.entrypoint, app, process });
  return deriveRuntimeArtifacts({ entrypoint, profileId: entrypoint.profile.id });
}

test("exact plugin selection narrows topology, executable roots and provider demand", () => {
  const fixture = processResourceFixture({ roots: "primary" });
  let loads = 0;
  const page = (id: string, instance?: string) => {
    const load = async () => {
      loads++;
      return id;
    };
    const plugin = defineWebAppPlugin.factory()({
      capability: "catalogue",
      ...(instance === undefined ? {} : { instance }),
      resourceRequirements: instance === "writer" ? [fixture.secondary] : [],
      routes: [{ id, path: `/${id}`, module: load }],
    })();
    return { plugin, load };
  };
  const unnamed = page("unnamed");
  const reader = page("reader", "reader");
  const writer = page("writer", "writer");
  const plugins = [reader.plugin, writer.plugin, ...fixture.entrypoint.app.plugins, unnamed.plugin];
  const base: ProcessDefinition = { ...fixture.entrypoint.process, roles: ["web", "cli"] };
  const identities = [
    { pluginId: unnamed.plugin.id },
    { pluginId: reader.plugin.id, instance: "reader" },
  ];
  const derive = (pluginIdentities: NonNullable<ProcessDefinition["pluginIdentities"]>) => {
    const process = defineProcessCatalog({ selected: { ...base, pluginIdentities } }).selected;
    return deriveWithSelection(fixture, plugins, process);
  };

  // Object spread would silently switch this reader to the unnamed occurrence.
  const named = { pluginId: reader.plugin.id, instance: "reader" };
  Object.defineProperty(named, "instance", { enumerable: false });
  expect(derive([named]).topology.pluginIdentities).toEqual([
    { pluginId: reader.plugin.id, instance: "reader" },
  ]);

  const selected = derive(identities);
  const reordered = derive([...identities].reverse());
  expect(selected.topology.pluginIdentities).toEqual(identities);
  expect(selected.topology.surfaceRequirements.map(({ plugin }) => plugin)).toEqual(identities);
  const graphPlugins = selected.graph.plugins.map(({ plugin }) => plugin);
  expect(graphPlugins).toHaveLength(identities.length);
  for (const identity of identities) expect(graphPlugins).toContainEqual(identity);
  const entries = selected.webRouteModuleTable.entries();
  expect(entries.map(({ ref }) => ref.routeId).sort()).toEqual(["reader", "unnamed"]);
  expect(entries.find(({ ref }) => ref.routeId === "reader")?.load).toBe(reader.load);
  expect(entries.find(({ ref }) => ref.routeId === "unnamed")?.load).toBe(unnamed.load);
  expect(reordered.graph).toEqual(selected.graph);
  expect(reordered.portableArtifact).toEqual(selected.portableArtifact);
  expect(reordered.webRouteModuleTable.entries()).toEqual(entries);

  const roleUnion = deriveWithSelection(fixture, plugins, base);
  expect(roleUnion.topology.pluginIdentities).toHaveLength(4);
  expect(roleUnion.webRouteModuleTable.entries()).toHaveLength(3);
  expect(
    roleUnion.graph.profile.providerSelections.some(
      ({ resource }) => resource.instance === "secondary"
    )
  ).toBe(true);

  const empty = derive([]);
  expect(empty.topology.roleRequirements).toEqual(["cli", "web"]);
  expect(empty.topology.pluginIdentities).toEqual([]);
  expect(empty.topology.surfaceRequirements).toEqual([]);
  expect(empty.graph.plugins).toEqual([]);
  expect(empty.webRouteModuleTable.entries()).toEqual([]);
  expect(
    empty.graph.resourceRequirements.filter(({ owner }) => owner.kind === "process")
  ).toMatchObject([{ resource: { resourceId: "process-resource", instance: "primary" } }]);
  expect(empty.graph.profile.providerSelections).toEqual(selected.graph.profile.providerSelections);
  expect(
    empty.graph.profile.providerSelections.map(({ resource }) => resource.resourceId).sort()
  ).toEqual(["native-base", "process-resource"]);
  expect(
    selected.graph.profile.providerSelections.find(
      ({ resource }) => resource.resourceId === "process-resource"
    )?.resource.instance
  ).toBe("primary");
  expect(readRuntimeDerivationHandoff(selected).providers).toHaveLength(2);
  expect(loads).toBe(0);
  expect(fixture.calls).toEqual(zeroProcessResourceCalls);
});

test("hand-authored process selectors refuse malformed and unresolved occurrences cold", () => {
  const fixture = processResourceFixture({ roots: "none" });
  const plugin = fixture.entrypoint.app.plugins[0]!;
  const unnamed = { pluginId: plugin.id };
  const emptyInstance = { ...plugin, instance: "" };
  const outsideRole = { ...plugin, role: "agent" } as const;
  const misspelled = { ...fixture.entrypoint.process, pluginIdentites: [unnamed] };
  expect(() => deriveWithSelection(fixture, [plugin], misspelled)).toThrow(
    /Invalid process definition/
  );
  const cases = [
    { label: "present undefined", value: undefined, plugins: [plugin] },
    { label: "non-array", value: unnamed, plugins: [plugin] },
    { label: "sparse", value: new Array<unknown>(1), plugins: [plugin] },
    { label: "unknown field", value: [{ ...unnamed, instnace: "reader" }], plugins: [plugin] },
    {
      label: "undefined instance",
      value: [{ ...unnamed, instance: undefined }],
      plugins: [plugin],
    },
    { label: "duplicate", value: [unnamed, unnamed], plugins: [plugin] },
    { label: "missing", value: [{ pluginId: "absent" }], plugins: [plugin] },
    { label: "missing name", value: [{ ...unnamed, instance: "reader" }], plugins: [plugin] },
    { label: "ambiguous", value: [unnamed], plugins: [plugin, { ...plugin }] },
    { label: "ambiguous across roles", value: [unnamed], plugins: [plugin, outsideRole] },
    { label: "outside selected role", value: [unnamed], plugins: [outsideRole] },
    { label: "empty instance collision", value: [unnamed], plugins: [plugin, emptyInstance] },
    { label: "empty instance alone", value: [unnamed], plugins: [emptyInstance] },
  ];
  for (const { label, value, plugins } of cases) {
    const process = {
      ...fixture.entrypoint.process,
      pluginIdentities: value,
    } as unknown as ProcessDefinition;
    expect(() => deriveWithSelection(fixture, plugins, process), label).toThrow(TypeError);
  }
  const pluginIdentities = [{ ...unnamed, instance: "" }];
  const process = { ...fixture.entrypoint.process, pluginIdentities };
  expect(deriveWithSelection(fixture, [emptyInstance], process).topology.pluginIdentities).toEqual(
    pluginIdentities
  );
  expect(fixture.calls).toEqual(zeroProcessResourceCalls);
});

test("provider-only selections derive the same qualified supply and transitive dependencies", () => {
  const fixture = processResourceFixture({ roots: "primary" });
  const primary = providerSelection({
    provider: fixture.provider,
    instance: "primary",
    config: { kind: "runtime.config", key: "primary.config" },
  });
  const dependency = providerSelection({ provider: fixture.dependencyProvider });

  const result = deriveWithProviders(fixture, [primary, dependency]);
  expect(result.graph).toEqual(fixture.derive().graph);
  expect(result.graph.profile.providerSelections).toHaveLength(2);
  expect(() => deriveWithProviders(fixture, [primary, primary, dependency])).toThrow(TypeError);
  expect(() => deriveWithProviders(fixture, [dependency])).toThrow(TypeError);
  expect(fixture.calls).toEqual(zeroProcessResourceCalls);
});

test("derivation rejects erased and copied resource mismatches even without selected demand", () => {
  const fixture = processResourceFixture({ roots: "none" });
  const swapped: ProviderSelection = {
    resource: fixture.resource,
    provider: fixture.dependencyProvider,
  };
  const copy = { ...fixture.resource };
  const copied = providerSelection({ resource: copy, provider: fixture.provider });
  expect(copied.resource).toBe(copy);

  for (const selection of [swapped, providerSelection(swapped), copied]) {
    expect(() => deriveWithProviders(fixture, [selection])).toThrow(
      "A provider selection must use the provider's exact resource."
    );
  }
  // Raw profile records still need both references. Only the constructor infers one.
  expect(() => deriveWithProviders(fixture, [{ provider: fixture.provider }])).toThrow(TypeError);
  expect(fixture.calls).toEqual(zeroProcessResourceCalls);
});

test("selected process demand reaches named provider instances without widening plugin capabilities", () => {
  const fixture = processResourceFixture();
  const derived = fixture.derive();
  const roots = derived.graph.resourceRequirements.filter(({ owner }) => owner.kind === "process");
  expect(roots).toHaveLength(2);
  expect(roots.map(({ resource }) => resource.instance).sort()).toEqual(["primary", "secondary"]);
  expect(
    roots.every(({ owner }) => owner.kind === "process" && owner.processId === "selected-cli")
  ).toBe(true);
  expect(derived.topology.edges.filter(({ kind }) => kind === "process.resource")).toHaveLength(2);
  expect(derived.graph.resourceRequirements).toHaveLength(3);
  expect(derived.graph.profile.providerSelections).toHaveLength(3);
  expect(derived.graph.plugins[0]?.resourceRequirementIds).toEqual([]);
  expect(derived.graph.surfaceRuntimePlans[0]?.resourceRequirementIds).toEqual([]);
  expect(JSON.stringify(derived.graph)).not.toContain("sibling-resource");
  const handoff = readRuntimeDerivationHandoff(derived);
  for (const root of roots) {
    const expected = root.resource.instance === "primary" ? fixture.primary : fixture.secondary;
    expect(handoff.resourceReferences.find(([id]) => id === root.requirementId)?.[1]).toBe(
      expected
    );
  }
  const primary = derived.graph.profile.providerSelections.find(
    ({ resource }) => resource.instance === "primary"
  );
  expect(primary?.configRef).toEqual({
    kind: "runtime.config-ref",
    key: "primary.config",
    sources: [
      { kind: "runtime.config.env", key: "primary.config", name: "EXPLICIT_primary.config" },
      { kind: "runtime.config.file", key: "primary.config", path: "runtime.json", optional: true },
      { kind: "runtime.config.memory", key: "primary.config" },
    ],
  });
  expect(fixture.calls).toEqual(zeroProcessResourceCalls);
  expect(derived.graph).toEqual(processResourceFixture({ reverse: true }).derive().graph);
});

test("a reusable profile with no selected process demand leaves all candidates inert", () => {
  const fixture = processResourceFixture({ roots: "none" });
  const derived = fixture.derive();
  expect(derived.graph.resourceRequirements).toEqual([]);
  expect(derived.graph.profile.providerSelections).toEqual([]);
  expect(derived.topology.resourceRequirementIdentities).toEqual([]);
  expect(readRuntimeDerivationHandoff(derived).providers).toEqual([]);
  expect(fixture.calls).toEqual(zeroProcessResourceCalls);
});

test("missing required process supply refuses cold while optional absence remains a finding", () => {
  const required = processResourceFixture({ roots: "primary", missing: true });
  expect(required.derive).toThrow(TypeError);
  expect(required.calls).toEqual(zeroProcessResourceCalls);
  const optional = processResourceFixture({ roots: "primary", missing: true, optional: true });
  const derived = optional.derive();
  expect(derived.graph.profile.providerSelections).toEqual([]);
  expect(derived.graph.findings).toHaveLength(1);
  expect(derived.graph.findings[0]?.resource.instance).toBe("primary");
  expect(optional.calls).toEqual(zeroProcessResourceCalls);
});

for (const invalid of ["duplicate", "unselected role"] as const) {
  test(`process demand refuses ${invalid} without live work`, () => {
    const fixture = processResourceFixture();
    const process = defineProcessCatalog({
      cli: {
        id: fixture.entrypoint.process.id,
        roles: ["cli"],
        resourceRequirements:
          invalid === "duplicate"
            ? [fixture.primary, fixture.primary]
            : [
                requireResource({
                  resource: fixture.resource,
                  role: "server",
                  reason: "Unselected role",
                }),
              ],
      },
    }).cli;
    const entrypoint = defineEntrypoint({ ...fixture.entrypoint, process });
    expect(() => deriveRuntimeArtifacts({ entrypoint, profileId: entrypoint.profile.id })).toThrow(
      TypeError
    );
    expect(fixture.calls).toEqual(zeroProcessResourceCalls);
  });
}
