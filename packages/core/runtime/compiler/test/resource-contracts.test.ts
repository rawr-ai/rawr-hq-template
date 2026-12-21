import { expect, test } from "bun:test";
import {
  defineApp,
  defineEntrypoint,
  definePlugin,
  defineProcessCatalog,
  defineRuntimeProfile,
  defineRuntimeProvider,
  defineRuntimeResource,
  defineService,
  providerFx,
  providerSelection,
  requireResource,
  resourceDep,
  useService,
} from "../../definition/src/index";
import { deriveRuntimeArtifacts } from "../../derivation/src/index";
import { coldService } from "../../derivation/test/support/cold-service";
import { compileRuntimePlan } from "../src/index";

const conflicts = [
  ["incompatible clock", "service", "other"],
  ["independent copy", "service", "system"],
  ["second service slot", "service", "system"],
  ["plugin", "plugin", "system"],
  ["bound optional", "plugin", "system"],
  ["provider dependency", "provider", "system"],
] as const;

function clockHandoff(scenario: (typeof conflicts)[number][0] | "system" | "fixed") {
  const calls = { build: 0, acquire: 0 };
  function build<T>(value: T) {
    return () => {
      calls.build++;
      return providerFx.acquireRelease({
        acquire: providerFx.tryPromise({
          try: () => {
            calls.acquire++;
            return value;
          },
          catch: (cause) => cause,
        }),
        release: () => providerFx.succeed(undefined),
      });
    };
  }
  const metadata = { id: "clock", title: "Clock", purpose: "Read the time" } as const;
  const clock = defineRuntimeResource<"clock", { now(): Date }>(metadata);
  const copy = defineRuntimeResource<"clock", { now(): Date }>(metadata);
  const other = defineRuntimeResource<"clock", { read(): number }>(metadata);
  const system = defineRuntimeProvider({
    id: "system",
    title: "System",
    provides: scenario === "independent copy" ? copy : clock,
    requires: [],
    build: build({ now: () => new Date() }),
  });
  const fixed = defineRuntimeProvider({
    ...system,
    id: "fixed",
    build: build({ now: () => new Date(0) }),
  });
  const incompatible = defineRuntimeProvider({
    ...system,
    id: "other",
    provides: other,
    build: build({ read: () => 0 }),
  });
  const selectedClock =
    scenario === "incompatible clock"
      ? providerSelection({ provider: incompatible })
      : providerSelection({ provider: scenario === "fixed" ? fixed : system });

  const report = defineRuntimeResource<"report", string>({
    id: "report",
    title: "Report",
    purpose: "Read the time through a provider dependency",
  });
  const reporter = defineRuntimeProvider({
    id: "reporter",
    title: "Reporter",
    provides: report,
    requires: [requireResource({ resource: copy, reason: "Report clock" })],
    build: build("report"),
  });
  const today = coldService(
    defineService({
      id: "today",
      deps: {
        clock: resourceDep(clock),
        ...(scenario === "second service slot" ? { second: resourceDep(copy) } : {}),
      },
    })
  );
  const plugin = definePlugin({
    id: "api",
    role: "server",
    surface: "api.public",
    capability: "calendar",
    services: { today: useService(today) },
    resourceRequirements:
      scenario === "provider dependency"
        ? [requireResource({ resource: report, reason: "Report" })]
        : scenario === "plugin" || scenario === "bound optional"
          ? [
              requireResource({
                resource: copy,
                reason: "Clock",
                optional: scenario === "bound optional",
              }),
            ]
          : [],
    project: () => ({ kind: "plugin.projection", facts: {} }),
  });
  const app = defineApp({ id: "calendar", plugins: [plugin] });
  const profile = defineRuntimeProfile({
    id: "local",
    providers: [selectedClock, providerSelection({ provider: reporter })],
  });
  const process = defineProcessCatalog({ main: { id: "main", roles: ["server"] } }).main;
  const entrypoint = defineEntrypoint({
    id: "main",
    app,
    profile,
    process,
    identity: {
      app: app.id,
      process: process.id,
      entrypoint: "main",
      deployment: "test",
      source: "test",
    },
  });
  return { derivation: deriveRuntimeArtifacts({ entrypoint, profileId: profile.id }), calls };
}

for (const [scenario, owner, provider] of conflicts) {
  test(`refuses a different descriptor before any build or acquisition: ${scenario}`, () => {
    const { derivation, calls } = clockHandoff(scenario);
    let refusal: unknown;
    try {
      compileRuntimePlan({ derivation });
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(TypeError);
    expect(String(refusal)).toContain(
      `${owner} requirement for "clock" and provider "${provider}" use different resource descriptors`
    );
    expect(String(refusal)).toContain("Import the same contract export or deduplicate its package");
    expect(calls).toEqual({ build: 0, acquire: 0 });
  });
}

for (const scenario of ["system", "fixed"] as const) {
  test(`a shared clock admits the ${scenario} provider and ignores unused dependencies`, () => {
    const { derivation, calls } = clockHandoff(scenario);
    const { plan } = compileRuntimePlan({ derivation });
    expect(plan.compiledResources.map(({ providerId }) => providerId)).toEqual([scenario]);
    expect(calls).toEqual({ build: 0, acquire: 0 });
  });
}
