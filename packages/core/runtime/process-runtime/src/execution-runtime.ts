import { Clock, Effect, Tracer } from "effect";
import { ReadonlyObject, type Static, Type } from "typebox";
import { Check } from "typebox/value";
import type { RuntimeCompilationResult } from "../../compiler/src/compile-runtime-plan";
import type { CompiledSurfacePlan } from "../../compiler/src/compiled-process-plan";
import type { HabitatTimeoutError } from "../../definition/src/effect";
import type {
  BoundaryTelemetry,
  EffectExecutionExit,
  ProcedureExecutionContext,
} from "../../definition/src/execution-context";
import type { WebEffectExecutionContext } from "../../definition/src/web";
import { applyExecutionPolicy } from "../../substrate/effect/src/execution-policy";
import type { ProvisionedResourceValues } from "../../substrate/effect/src/provider-lifecycle";
import type { ProvisionedProcess } from "../../substrate/effect/src/provisioned-process";
import {
  type CompiledExecutableBoundary,
  type ExecutionRegistry,
  readCompiledExecutableBoundary,
} from "./execution-registry";
import {
  type Continuation,
  type InvocationTracker,
  invocationContinuationContext,
} from "./invocation-tracker";
import { withNativeEffectTracing } from "./native-effect-tracing";
import type { createSurfaceCapabilities } from "./surface-capabilities";

export const ExecutionTraceParentSchema = ReadonlyObject(
  Type.Object({
    traceId: Type.String({ pattern: "^(?!0{32}$)[0-9a-f]{32}$" }),
    spanId: Type.String({ pattern: "^(?!0{16}$)[0-9a-f]{16}$" }),
    sampled: Type.Optional(Type.Boolean()),
  }),
  { additionalProperties: false }
);
export type ExecutionTraceParent = Static<typeof ExecutionTraceParentSchema>;

export interface ProcessExecutionInvocation<Input, Context> {
  readonly input: Input;
  readonly context: Context;
  readonly requestId?: string;
  readonly parentSpan?: ExecutionTraceParent;
  readonly signal?: AbortSignal;
}

export interface ProcessExecutionInput<I, A, E, C> {
  readonly boundary: CompiledExecutableBoundary<I, A, E, C>;
  readonly invocation: ProcessExecutionInvocation<I, C>;
}

export interface ProcessExecutionRuntime {
  execute<I, A, E, C>(input: ProcessExecutionInput<I, A, E, C>): Promise<A>;
  executeExit<I, A, E, C>(
    input: ProcessExecutionInput<I, A, E, C>
  ): Promise<EffectExecutionExit<A, E | HabitatTimeoutError>>;
}

export interface ProcessExecutionAssembly {
  readonly runtime: ProcessExecutionRuntime;
  executeWithin<I, A, E, C>(
    parent: Continuation,
    input: ProcessExecutionInput<I, A, E, C>
  ): Promise<A>;
}

function nativeTraceParent(parent: ExecutionTraceParent | undefined) {
  if (parent === undefined) return undefined;
  // Check own names before projection, then validate the exact values Effect will see.
  if (
    typeof parent === "object" &&
    parent !== null &&
    !Array.isArray(parent) &&
    Object.getOwnPropertyNames(parent).every((key) =>
      Object.hasOwn(ExecutionTraceParentSchema.properties, key)
    )
  ) {
    const { traceId, spanId, sampled } = parent;
    const identity = sampled === undefined ? { traceId, spanId } : { traceId, spanId, sampled };
    if (Check(ExecutionTraceParentSchema, identity)) return Tracer.externalSpan(identity);
  }
  throw new TypeError("Execution received an invalid native trace parent.");
}

const telemetry: BoundaryTelemetry = Object.freeze({
  span: <A, E, R>(
    name: string,
    program: Effect.Effect<A, E, R>,
    attributes?: Readonly<Record<string, string | number | boolean>>
  ) => Effect.withSpan(program, name, { attributes }),
  event: (name: string, attributes?: Readonly<Record<string, string | number | boolean | null>>) =>
    Effect.gen(function* () {
      const span = yield* Effect.currentSpan;
      const time = yield* Clock.currentTimeNanos;
      span.event(name, time, attributes);
    }).pipe(Effect.ignoreCause),
});

// The setter expires with the handler. Response reads retain the resource
// lease independently and must not reset a timeout already applied by the host.
function webIdleAllowance(
  binding: WebEffectExecutionContext["context"]["trySetIdleTimeoutSeconds"] | undefined,
  signal: AbortSignal | undefined
) {
  function revoke() {
    binding = undefined;
  }
  signal?.addEventListener("abort", revoke, { once: true });
  return {
    trySetIdleTimeoutSeconds(seconds: number) {
      if (!binding || signal?.aborted || !Number.isInteger(seconds) || seconds < 1 || seconds > 255)
        return false;
      try {
        return binding(seconds) === true;
      } catch {
        return false;
      }
    },
    close() {
      revoke();
      signal?.removeEventListener("abort", revoke);
    },
  };
}

export function createProcessExecutionRuntime(input: {
  readonly compilation: RuntimeCompilationResult;
  readonly provisioned: ProvisionedProcess;
  readonly registry: ExecutionRegistry;
  readonly admission: InvocationTracker;
  readonly surfaceCapabilities: (
    surface: CompiledSurfacePlan,
    continuation: Continuation
  ) => ReturnType<typeof createSurfaceCapabilities>;
}): ProcessExecutionAssembly {
  function prepare<I, A, E, C>(
    request: ProcessExecutionInput<I, A, E, C>,
    continuation: Continuation
  ) {
    const boundary = readCompiledExecutableBoundary(input.registry, request.boundary, continuation);
    const invocation = request.invocation;
    const surface = input.compilation.plan.surfaces.find(
      (candidate) =>
        candidate.pluginOwnerId === boundary.ref.ownerId &&
        candidate.executionDescriptorRefs.some(
          (ref) => ref.executionId === boundary.ref.executionId
        )
    );
    if (surface === undefined)
      throw new TypeError("Executable boundary is outside the selected process surfaces.");
    if (boundary.ref.boundary === "plugin.async-step" && invocation.signal !== undefined) {
      throw new TypeError("Native async steps do not accept a synthetic interruption signal.");
    }
    const parent = nativeTraceParent(invocation.parentSpan);
    const { identity, profileId } = input.compilation.plan;
    const program = Effect.gen(function* () {
      const span = yield* Effect.orDie(Effect.currentSpan);
      const idle =
        boundary.ref.boundary === "plugin.web-surface"
          ? webIdleAllowance(
              (invocation.context as WebEffectExecutionContext["context"]).trySetIdleTimeoutSeconds,
              invocation.signal
            )
          : undefined;
      const context: ProcedureExecutionContext<I, C> = {
        input: invocation.input,
        context: (idle
          ? {
              resources: input.surfaceCapabilities(surface, continuation).resources,
              trySetIdleTimeoutSeconds: idle.trySetIdleTimeoutSeconds,
            }
          : boundary.ref.boundary === "plugin.agent-tool" ||
              boundary.ref.boundary === "plugin.desktop-background" ||
              boundary.ref.boundary === "plugin.server-local" ||
              boundary.ref.boundary === "plugin.cli-command" ||
              boundary.ref.boundary === "plugin.async-step"
            ? { ...invocation.context, ...input.surfaceCapabilities(surface, continuation) }
            : invocation.context) as C,
        execution: Object.freeze({
          appId: identity.app,
          processId: identity.process,
          entrypointId: identity.entrypoint,
          profileId,
          role: surface.role,
          surface: surface.surface,
          capability: surface.capability,
          ownerId: boundary.ref.ownerId,
          executionId: boundary.ref.executionId,
          ...(invocation.requestId === undefined ? {} : { requestId: invocation.requestId }),
          traceId: span.traceId,
        }),
        telemetry,
      };
      // One invocation constructs one cold program; native policy may evaluate it repeatedly.
      const body = boundary.descriptor.run(context);
      if (!Effect.isEffect(body))
        throw new TypeError("Execution descriptor returned a non-Effect value.");
      const execution = applyExecutionPolicy(body, boundary.plan.policy);
      const result = yield* idle ? Effect.ensuring(execution, Effect.sync(idle.close)) : execution;
      if (boundary.ref.boundary === "plugin.web-surface" && !(result instanceof Response))
        throw new TypeError("A web execution must return a native Response.");
      return result;
    });
    const traced = withNativeEffectTracing(
      program,
      "runtime.execution",
      {
        "habitat.app": identity.app,
        "habitat.process": identity.process,
        "habitat.execution": boundary.ref.executionId,
      },
      parent
    );
    // The cold descriptor table erases R. Native Effect still refuses any unavailable requirement.
    return traced as Effect.Effect<A, E | HabitatTimeoutError, ProvisionedResourceValues>;
  }

  function execute<I, A, E, C>(
    request: ProcessExecutionInput<I, A, E, C>,
    parent?: Continuation
  ): Promise<A> {
    return input.admission.run(
      (lease) =>
        input.provisioned.managedRuntime.run(
          Effect.provideContext(prepare(request, lease), invocationContinuationContext(lease)),
          { signal: request.invocation.signal }
        ),
      parent,
      { responseBody: request.boundary.ref.boundary === "plugin.web-surface" }
    );
  }

  const runtime = Object.freeze<ProcessExecutionRuntime>({
    execute,
    executeExit(request) {
      const run = (lease: Continuation) =>
        input.provisioned.managedRuntime.runExit(
          Effect.provideContext(prepare(request, lease), invocationContinuationContext(lease)),
          { signal: request.invocation.signal }
        );
      if (request.boundary.ref.boundary === "plugin.server-local") {
        // The interrupted Effect caller can finish before its native service client.
        // A pass returns no stream. Join just its descendants before waking or unsubscribing.
        const pass = input.admission.group();
        return pass.run(run).finally(() => pass.closeAndDrain());
      }
      return input.admission.runExit(run, undefined, {
        responseBody: request.boundary.ref.boundary === "plugin.web-surface",
      });
    },
  });
  return Object.freeze({
    runtime,
    executeWithin<I, A, E, C>(parent: Continuation, request: ProcessExecutionInput<I, A, E, C>) {
      return execute(request, parent);
    },
  });
}
