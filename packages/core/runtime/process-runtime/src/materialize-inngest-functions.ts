import type { GetFunctionInput, Inngest, InngestFunction, Middleware } from "inngest";

import {
  type AsyncStepMembership,
  type AsyncStepResult,
  attachAsyncStepBridge,
} from "../../definition/src/async-context";
import { claimInngestFunctionBundles, type InngestRegistration } from "./async-function-bundle";
import type { InngestMountPayload } from "./async-payload";
import type { Continuation, InvocationTracker } from "./invocation-tracker";

export interface InngestFunctionCohort {
  readonly functions: readonly InngestFunction.Any[];
  trackHandler<T>(request: Request, operation: () => Promise<T>): Promise<T>;
  closeAndDrain(): Promise<void>;
  uninstallMiddleware(): void;
}

const nativeInvocation = Symbol("habitat.inngest-native-invocation");

class NativeInvocation {
  constructor(
    readonly cohort: object,
    readonly fn: object,
    readonly continuation: Continuation
  ) {
    Object.freeze(this);
  }
}

function invoke(
  { declaration, boundaries, execution }: InngestRegistration,
  native: GetFunctionInput<Inngest>,
  admission: InvocationTracker,
  parent: Continuation
): unknown {
  const schema =
    declaration.kind === "async.workflow"
      ? declaration.inputSchema
      : declaration.kind === "async.consumer"
        ? declaration.eventSchema
        : undefined;
  const decoded = schema?.decode(native.event.data);
  if (decoded?.success === false)
    throw new TypeError("Native async event data failed its owning schema.");
  const event = {
    ...native.event,
    data: decoded === undefined ? native.event.data : decoded.value,
  };
  const context = attachAsyncStepBridge(
    { ...native, event },
    {
      run: <D extends AsyncStepMembership[number]>(descriptor: D): Promise<AsyncStepResult<D>> => {
        admission.assertAdmission(parent);
        const boundary = boundaries.get(descriptor);
        if (boundary === undefined)
          throw new TypeError("Async step requires an exact descriptor declared by this function.");
        const result = native.step.run(descriptor.id, () =>
          execution.executeWithin(parent, {
            boundary,
            invocation: { input: event.data, context: { event: event.data } },
          })
        );
        // The table erases success types; native step.run owns standard-JSON projection and replay.
        return result as Promise<AsyncStepResult<D>>;
      },
    }
  );
  return declaration.run(context);
}

export async function materializeInngestFunctions(
  payloads: readonly InngestMountPayload[],
  { client }: { readonly client: Inngest }
): Promise<InngestFunctionCohort> {
  const { admission, registrations } = claimInngestFunctionBundles(payloads);
  const { Middleware } = await import("inngest");
  admission.assertOpen();
  const group = admission.group();
  const cohort = Object.freeze({});
  const functions = new Set<object>();
  const requests = new WeakMap<object, Continuation>();
  class InvocationMiddleware extends Middleware.BaseMiddleware {
    readonly id = "habitat.native-invocation";
    #continuation: Continuation | undefined;

    wrapRequest(args: Middleware.WrapRequestArgs): Promise<Middleware.Response> {
      if (args.fn === null || !functions.has(args.fn)) return args.next();
      const request = args.requestArgs[0];
      const parent =
        typeof request === "object" && request !== null ? requests.get(request) : undefined;
      return group.run(async (continuation) => {
        this.#continuation = continuation;
        return args.next();
      }, parent);
    }

    transformFunctionInput(
      args: Middleware.TransformFunctionInputArgs
    ): Middleware.TransformFunctionInputArgs {
      if (!functions.has(args.fn)) return args;
      if (this.#continuation === undefined)
        throw new TypeError("Native async execution is outside its admitted request.");
      const witness = new NativeInvocation(cohort, args.fn, this.#continuation);
      // Enumerable symbol survives ordinary native middleware context copies without a public key.
      const ctx = { ...args.ctx, [nativeInvocation]: witness };
      return { ...args, ctx };
    }
  }
  function continuation(context: object, fn: object): Continuation {
    const witness = nativeInvocation in context ? context[nativeInvocation] : undefined;
    if (!(witness instanceof NativeInvocation) || witness.cohort !== cohort || witness.fn !== fn)
      throw new TypeError("Native async callback requires its exact admitted invocation.");
    const parent = witness.continuation;
    admission.assertAdmission(parent);
    return parent;
  }
  const uninstallMiddleware = () => {
    const index = client.middleware.indexOf(InvocationMiddleware);
    if (index !== -1) client.middleware.splice(index, 1);
  };
  client.middleware.unshift(InvocationMiddleware);
  try {
    const materialized = registrations.map((registration) => {
      const { declaration } = registration;
      const onFailure = declaration.options?.onFailure;
      const fn: InngestFunction.Any = client.createFunction(
        {
          ...declaration.options,
          ...(onFailure === undefined
            ? {}
            : {
                onFailure: (context: Parameters<typeof onFailure>[0]) => {
                  continuation(context, fn);
                  return onFailure(context);
                },
              }),
          id: declaration.id,
          triggers:
            declaration.kind === "async.schedule"
              ? [{ cron: declaration.cron }]
              : [{ event: declaration.eventName }],
        },
        (native) => invoke(registration, native, admission, continuation(native, fn))
      );
      functions.add(fn);
      return fn;
    });
    return Object.freeze({
      functions: Object.freeze(materialized),
      trackHandler<T>(request: Request, operation: () => Promise<T>): Promise<T> {
        return group.run(async (parent) => {
          requests.set(request, parent);
          try {
            return await operation();
          } finally {
            requests.delete(request);
          }
        });
      },
      closeAndDrain: group.closeAndDrain,
      uninstallMiddleware,
    });
  } catch (error) {
    await group.closeAndDrain();
    uninstallMiddleware();
    throw error;
  }
}
