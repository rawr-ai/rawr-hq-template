---
level: error
tags: [service, funnel, router, composition]
---
# Require Service Router Composition

Authored operations ascend through the module-root router into the service
root router. Each join is local and preserves the module as the sole router
composition face. Check every exported operation, including local aliases.
A group can share one named, file-local middleware built from a fresh native
`os.$context<T>()`. Attach it once per guarded procedure. The configured
module already carries its parent middleware. Reusing `module.middleware`
would run those parents twice. Keep pre-projection middleware in its module.

The rule checks local syntax. TypeScript owns compatibility. Mounted tests
must exercise the denial declared by each guarded contract, invocation order
and cleanup. A well-typed undeclared denial can reach the caller with
`defined: false`. Recheck mutable ownership after an asynchronous wait.

```grit
language js(typescript)

// Bind the exact name at the top level. A configured implementer would replay
// the parent middleware. A catalog import does not reveal the selected body.
predicate service_v12_router_composition_policy($statements, $policy) {
  $policy <: identifier(),
  $statements <: some `import { $..., os, $... } from "@orpc/server"`,
  $statements <: some `const $policy = os.$method<$type>().middleware($check)`,
  $method <: r"^\$context$",
  $check <: arrow_function()
}

// Match the receiver on the same terminal as the inline callback.
predicate service_v12_router_composition_terminal($statements, $operation, $value) {
  or {
    and {
      $value <: `$receiver.handler($handler)`,
      $handler <: or {
        arrow_function(),
        `function ($args) { $body }`,
        `async function ($args) { $body }`,
        `function $name($args) { $body }`,
        `async function $name($args) { $body }`
      }
    },
    $value <: `$receiver.effect(function* ($args) { $body })`
  },
  or {
    $receiver <: `module.$operation`,
    and {
      $receiver <: `module.$operation.use($policy)`,
      service_v12_router_composition_policy(statements=$statements, policy=$policy)
    }
  }
}

predicate service_v12_router_composition_export($statements, $item) {
  or {
    and {
      $item <: `export const $operation = $value`,
      service_v12_router_composition_terminal(statements=$statements, operation=$operation, value=$value)
    },
    and {
      $item <: `export { $... }`,
      $item <: contains export_specifier(),
      not {
        $item <: contains export_specifier() as $spec where {
          not {
            $spec <: export_specifier(name=$local, alias=$key),
            $key <: identifier(),
            $statements <: some `const $local = $body`,
            service_v12_router_composition_terminal(statements=$statements, operation=$key, value=$body)
          }
        }
      }
    }
  }
}

or {
  program(statements=$statements) where {
    $filename <: r"(?:^|.*/)src/service/modules/[^/]+/router\.ts$",
    not {
      or {
        and {
          $statements <: contains `import { $..., $leaf, $... } from $leaf_source` where {
            $leaf_source <: r"^[\"']\./router/[^/]+(?:\.js)?[\"']$"
          },
          $statements <: contains `export const router = { $..., $leaf, $... }`
        },
        and {
          $statements <: contains `import { $..., $imported as $leaf, $... } from $leaf_source` where {
            $leaf_source <: r"^[\"']\./router/[^/]+(?:\.js)?[\"']$"
          },
          $statements <: contains `export const router = { $..., $key: $leaf, $... }`
        }
      }
    }
  },
  program(statements=$statements) where {
    $filename <: r"(?:^|.*/)src/service/modules/[^/]+/router/[^/]+\.ts$",
    not {
      $statements <: contains `import { $..., module, $... } from $module_source` where {
        $module_source <: r"^[\"']\.\./module(?:\.js)?[\"']$"
      },
      $statements <: some export_statement(),
      not {
        $statements <: some export_statement() as $item where {
          not service_v12_router_composition_export(statements=$statements, item=$item)
        }
      }
    }
  },
  program(statements=$statements) where {
    $filename <: r"(?:^|.*/)src/service/router\.ts$",
    not {
      $statements <: contains `import { $..., impl, $... } from $impl_source` where {
        $impl_source <: r"^[\"']\./impl(?:\.js)?[\"']$"
      },
      $statements <: contains `import { $..., router as $module, $... } from $module_source` where {
        $module_source <: r"^[\"']\./modules/[^/]+/router(?:\.js)?[\"']$"
      },
      $statements <: contains `export const router = impl.router($routes)` where {
        $routes <: contains `$module`
      }
    }
  }
}
```

## Canonical

```typescript
// src/service/modules/inventory/router/items.ts
import { ORPCError, os } from "@orpc/server";
import { module } from "../module.js";

const requireOwner = os.$context<{ owns: (id: string) => boolean }>().middleware(
  ({ context, next }, input: { id: string }) => {
    if (!context.owns(input.id)) throw new ORPCError("FORBIDDEN");
    return next();
  }
);
export const count = module.count.handler(({ input }) => input.values.length);
export const read = module.read.use(requireOwner).handler(({ input }) => input.id);
export const save = module.save.use(requireOwner).effect(function* ({ context, input }) {
  return yield* context.inventory.save(input);
});
```

## Rejected

```typescript
const requireOwner = module.middleware(({ next }) => next());
export const save = module.save.use(requireOwner).handler(({ input }) => input.id);
```
