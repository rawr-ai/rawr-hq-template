import { createEffectClient } from "@orpc/effect";
import { Context, Fiber, Logger } from "effect";

import type { ServiceClientAssembly } from "../../definition/src/service";
import { type InvocationTracker, invocationContinuationContext } from "./invocation-tracker";
import { withNativeEffectTracing } from "./native-effect-tracing";

export function createServiceClientAssembly(admission: InvocationTracker): ServiceClientAssembly {
  return Object.freeze<ServiceClientAssembly>({
    bind({ context: serviceContext, createNativeClient }) {
      // Capture before the native client's first await leaves the calling Effect fiber.
      const parent = admission.captureContinuation();
      admission.assertAdmission(parent);
      const context =
        Fiber.getCurrent()?.getRef(Logger.LogToStderr) === true
          ? Context.make(Logger.LogToStderr, true)
          : Context.empty();
      return createEffectClient(
        createNativeClient({
          context: () => {
            admission.assertAdmission(parent);
            return {
              ...serviceContext(),
              "effect/context": context,
              "effect/wrap": (program, options) =>
                withNativeEffectTracing(program, "service.operation", {
                  "rpc.method": options.path.join("."),
                }),
            };
          },
          interceptors: [
            ({ next, ...options }) =>
              admission.run(
                (lease) =>
                  next({
                    ...options,
                    context: {
                      ...options.context,
                      "effect/context": Context.merge(
                        context,
                        invocationContinuationContext(lease)
                      ),
                    },
                  }),
                parent
              ),
          ],
        })
      );
    },
  });
}
