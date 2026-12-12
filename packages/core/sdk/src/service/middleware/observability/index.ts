import type { Middleware } from "@orpc/server";

import type { BaseMetadata } from "../../metadata";
import { getProcedureMetadata } from "../../metadata";
import type { Logger } from "../../ports";
import { getErrorDetails } from "./errors";
import { getActiveSpan, getTraceId, setSpanError } from "./otel";
import type { ResolvedObservabilityProfile } from "./profiles";
import { resolveObservabilityProfile } from "./profiles";
import type { ObservabilityMiddlewareInput } from "./types";

export type {
  ObservabilityErrorDetails,
  ObservabilityMiddlewareInput,
} from "./types";

type ObservabilityContext = {
  deps: {
    logger: Logger;
  };
};

function observe(action: () => unknown): void {
  try {
    const result = action();
    if (result !== undefined) {
      void Promise.resolve(result).catch(() => {
        // Observability is evidence, never procedure-result authority.
      });
    }
  } catch {
    // Observability is evidence, never procedure-result authority.
  }
}

function createObservabilityHandler<
  TMeta extends BaseMetadata,
  TContext extends ObservabilityContext,
  TPolicyEvents extends Record<string, string | undefined> | undefined,
>(options: {
  metadataDefaults: TMeta;
  profile: ResolvedObservabilityProfile<TMeta, TContext, TPolicyEvents>;
  policyEvents: TPolicyEvents | undefined;
}): Middleware<TContext, object, unknown, unknown, Record<never, never>> {
  return async ({ context, path, procedure, next }) => {
    let span: ReturnType<typeof getActiveSpan>;
    observe(() => {
      span = getActiveSpan();
    });
    const startedAt = Date.now();
    const meta = {
      ...options.metadataDefaults,
      ...getProcedureMetadata(procedure),
    };
    const pathLabel = path.join(".");
    let spanTraceId: string | undefined;

    observe(() => {
      spanTraceId = getTraceId(span);
      span?.setAttributes(options.profile.getSpanAttributes({ context, meta, path, pathLabel }));
      span?.addEvent(options.profile.startedEvent, {
        path: pathLabel,
        ...options.profile.getStartEventAttributes?.({ context, meta, path, pathLabel }),
      });
      observe(() => options.profile.onStart?.({ span, context, meta, path, pathLabel }));
    });

    try {
      const result = await next();
      const durationMs = Date.now() - startedAt;

      observe(() => {
        span?.addEvent(options.profile.succeededEvent, {
          path: pathLabel,
          durationMs,
          ...options.profile.getSuccessEventAttributes?.({
            context,
            meta,
            path,
            pathLabel,
            durationMs,
          }),
        });
        observe(() =>
          options.profile.onSuccess?.({
            span,
            context,
            meta,
            path,
            pathLabel,
            durationMs,
          })
        );

        context.deps.logger.info(options.profile.loggerEvent, {
          outcome: "success",
          path: pathLabel,
          durationMs,
          ...options.profile.getLogFields({
            context,
            meta,
            path,
            pathLabel,
            durationMs,
            spanTraceId,
          }),
        });
      });

      return result;
    } catch (error) {
      const durationMs = Date.now() - startedAt;
      observe(() => {
        const details = getErrorDetails(error);

        span?.recordException(
          error instanceof Error
            ? error
            : new Error(String(details.errorMessage ?? "procedure failed"))
        );
        setSpanError(
          span,
          typeof details.errorMessage === "string" ? details.errorMessage : "procedure failed"
        );
        span?.addEvent(options.profile.failedEvent, {
          path: pathLabel,
          durationMs,
          ...(details.code ? { code: details.code } : {}),
          ...(typeof details.status === "number" ? { status: details.status } : {}),
          ...options.profile.getErrorEventAttributes?.({
            context,
            meta,
            path,
            pathLabel,
            durationMs,
            error: details,
          }),
        });
        observe(() =>
          options.profile.onError?.({
            span,
            context,
            meta,
            path,
            pathLabel,
            durationMs,
            error: details,
            policyEvents: options.policyEvents,
          })
        );

        context.deps.logger.error(options.profile.loggerEvent, {
          outcome: "error",
          path: pathLabel,
          durationMs,
          ...options.profile.getLogFields({
            context,
            meta,
            path,
            pathLabel,
            durationMs,
            spanTraceId,
          }),
          ...details,
        });
      });

      throw error;
    }
  };
}

/**
 * Creates optional service-semantic observability enrichment.
 *
 * @remarks
 * Habitat runtime and harness owners supply foundational instrumentation once;
 * service authors do not bootstrap a telemetry provider. This callback consumes
 * only the logger capability needed to add service-specific fields at the
 * native oRPC execution boundary.
 */
export function createObservabilityMiddlewareCallback<
  TContext extends ObservabilityContext,
  TMeta extends BaseMetadata = BaseMetadata,
  TPolicyEvents extends Record<string, string | undefined> | undefined = undefined,
>(
  metadataDefaults: TMeta,
  input: ObservabilityMiddlewareInput<TMeta, TContext, TPolicyEvents> = {}
): Middleware<TContext, object, unknown, unknown, Record<never, never>> {
  const profile = resolveObservabilityProfile(metadataDefaults, input);

  return createObservabilityHandler({
    metadataDefaults,
    profile,
    policyEvents: input.policyEvents,
  });
}
