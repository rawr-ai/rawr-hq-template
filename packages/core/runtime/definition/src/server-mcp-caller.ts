import { Context, Effect } from "effect";
import { McpErrorBase } from "effect/ai/McpSchema";
import { middleware } from "effect/ai/McpServer";

// Keep application services separate from the host's ambient Effect environment.
const requestBinding = Context.Reference<Context.Context<never>>(
  "@habitat-ai/sdk/mcp/request-binding",
  { defaultValue: Context.empty }
);

export class McpHttpBinding {
  constructor(private readonly value: Context.Context<never>) {}

  static context(result: true | McpHttpBinding) {
    return requestBinding.context(result === true ? Context.empty() : result.value);
  }
}

type Decision<I> = Response | Context.Context<I>;

/**
 * Bind one app-owned service to HTTP verification and dependent registrations.
 * Combine visibility with this middleware so it receives the same caller as the tool.
 */
export function mcpHttpCaller<I, S>(key: Context.Service<I, S>) {
  return {
    admit(verify: (request: Request, signal: AbortSignal) => Decision<I> | Promise<Decision<I>>) {
      return async (request: Request, signal: AbortSignal): Promise<Response | McpHttpBinding> => {
        const result = await verify(request, signal);
        if (result instanceof Response) return result;
        const value = Context.isContext(result) ? Context.getOrUndefined(result, key) : undefined;
        if (value == null) return new Response(null, { status: 403 });
        return new McpHttpBinding(key.context(value));
      };
    },
    middleware: middleware<{ provides: I }>()((next) =>
      Effect.flatMap(requestBinding, (binding) => {
        const value = Context.getOrUndefined(binding, key);
        return value == null
          ? Effect.fail(new McpErrorBase({ code: -32000, message: "Missing MCP caller." }))
          : Effect.provideService(next, key, value);
      })
    ),
  };
}
