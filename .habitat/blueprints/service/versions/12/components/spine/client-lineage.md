---
level: error
tags: [service, spine, client, composition, orpc]
---
# Require Service Client Lineage

Keep the root router and aggregate contract private. Give each managed
service one view of its final operations. Use `view: router` for the full
service or list individual procedures inline at their original paths.
Use named value imports from `@habitat-ai/sdk/service` and call `sealService`
directly. This applies to exported services, private dependencies and seals
inside factories. Keep `router`, `defineService` and `sealService` bound to
their imports. For example, a factory can bind an input field as
`{ router: host }`. Binding it as `{ router }` would hide the final router.
The SDK builds the client from that view. Use `project` to adapt ready
dependencies, scope and config. Use `captureInvocation` to retain the
invocation values a later call should see.

A separate direct `createClient` can still call the native constructor
over the full router or use a private bound factory. A named factory can
define a service and return its seal. It can require a service-owned
host port directly or through a callback result. Import that type by
name from the root model's ports and publish the same name with a local
`export type { Port }`. Keep the operation's schemas and DTOs private.
The rule checks how the factory uses the port. Review the port's meaning
in its defining module.

The rule checks each seal's source paths and bindings. TypeScript checks
the signatures and context. Test the intended operations independently.
Adding a matching path is valid even when a particular caller should never
receive that operation.

```grit
language js(typescript)

predicate service_v12_client_lineage_native($statements, $create) {
  or {
    and {
      $create <: `createRouterClient`,
      $statements <: some `import { $..., createRouterClient, $... } from "@orpc/server"`
    },
    $statements <: some `import { $..., createRouterClient as $create, $... } from "@orpc/server"`
  }
}

predicate service_v12_client_lineage_direct($statements, $create) {
  or {
    $statements <: some `export function createClient($args) { return $create(router, $options); }`,
    $statements <: some `export function createClient($args): $return_type { return $create(router, $options); }`
  }
}

predicate service_v12_client_lineage_bound($statements, $create, $factory) {
  or {
    $statements <: some `const $factory = ($create<typeof router>).bind(undefined, router)`,
    $statements <: some `const $factory = ($create<typeof router, $caller>).bind(undefined, router)`
  }
}

// A composition site may supply ready dependencies to a named factory.
// Follow only a direct seal or a local definition returned through sealService.
predicate service_v12_client_lineage_selected($item, $call) {
  or {
    $item <: `export const $name = $call`,
    and {
      $item <: export_statement(declaration=function_declaration(body=$body)),
      not { $item <: r"^export\s+default\b" },
      $body <: `{ const $definition = defineService($options); return $call; }`,
      $call <: `sealService($definition, $_)`
    }
  },
  $call <: `sealService($...)`
}

// Check the shape here. Each path mismatch is reported on its own pair.
// A whole module or a spread would also admit future operations.
predicate service_v12_client_lineage_module($row) {
  $row <: pair(value=`{ $leaves }`),
  not { $row <: contains optional_chain() },
  $leaves <: some pair(),
  not {
    $leaves <: some $leaf where {
      not { $leaf <: pair() }
    }
  }
}

predicate service_v12_client_lineage_view($modules) {
  $modules <: some pair(),
  not {
    $modules <: some $row where {
      not { service_v12_client_lineage_module(row=$row) }
    }
  }
}

// Check the bound name, skipping property keys and reads in default values.
// In { router: host } the local is host. In { router } the local is router.
predicate service_v12_client_lineage_shadow($binding) {
  $binding <: contains or { identifier(), shorthand_property_identifier_pattern() } as $local where {
    or {
      $local <: $binding,
      $local <: shorthand_property_identifier_pattern(),
      $local <: within or {
        assignment_pattern(left=$local),
        pair_pattern(value=$local),
        rest_pattern(),
        array_pattern(elements=[$..., $local, $...])
      }
    },
    $local <: r"^(?:router|defineService|sealService)$"
  }
}

// Check every seal, including a private service reached through serviceDep.
// Public exports have a separate shape check. Only the view selects operations.
predicate service_v12_client_lineage_options($call, $statements) {
  $statements <: some `import { $..., sealService, $... } from "@habitat-ai/sdk/service"`,
  not {
    $call <: within statement_block() as $block where {
      $block <: `{ $locals }`,
      $locals <: some or {
        lexical_declaration(declarations=$decls),
        variable_declaration(declarations=$decls)
      } where {
        $decls <: some variable_declarator(name=$binding) where {
          service_v12_client_lineage_shadow(binding=$binding)
        }
      }
    }
  },
  not {
    $call <: within or {
      function_declaration(parameters=$params),
      function(parameters=$params),
      arrow_function(parameters=$params),
      method_definition(parameters=$params)
    },
    $params <: some or {
      required_parameter(pattern=$binding),
      optional_parameter(pattern=$binding),
      identifier() as $binding
    } where {
      service_v12_client_lineage_shadow(binding=$binding)
    }
  },
  $call <: `sealService($definition, { $fields })`,
  $fields <: some pair(key=`view`, value=$view),
  not { $call <: `sealService($_, { $..., view: $_, $..., view: $_, $... })` },
  not {
    $fields <: some $field where {
      not {
        $field <: or {
          pair(key=or { `view`, `project`, `captureInvocation` }),
          // A method may supply a hook. Accessors and computed names cannot.
          method_definition() where { $field <: r"(?s)^(?:project|captureInvocation)\s*[(].*" },
          shorthand_property_identifier() where { $field <: or { `project`, `captureInvocation` } }
        }
      }
    }
  },
  or {
    $view <: `router`,
    and {
      $view <: `{ $modules }`,
      service_v12_client_lineage_view(modules=$modules)
    }
  }
}

predicate service_v12_client_lineage_absent($statements, $public) {
  not { $statements <: some or {
    export_statement(declaration=function_declaration(name=$public)),
    export_statement(declaration=lexical_declaration(declarations=$decls)) where {
      $decls <: some variable_declarator(name=$public)
    }
  } }
}

// Follow private roots and one named selection. A parser can call validation
// and return the decoded result without exposing the selected schema.
predicate service_v12_client_lineage_private($name, $statements) {
  or {
    $name <: or { `contract`, `router`, `definition` },
    $statements <: some `import { $..., router as $name, $... } from $source` where {
      $source <: r"^[\"']\./service/router(?:\.js)?[\"']$"
    },
    $statements <: some `import { $..., contract as $name, $... } from $source` where {
      $source <: r"^[\"']\./service/contract(?:\.js)?[\"']$"
    }
  }
}

predicate service_v12_client_lineage_parser($item, $statements) {
  not {
    or {
      $item <: contains `return $result`,
      $item <: arrow_function(body=call_expression() as $result)
    },
    $result <: or {
      contains identifier() as $name where {
        service_v12_client_lineage_private(name=$name, statements=$statements)
      },
      contains identifier() as $alias where {
        or {
          $statements <: some `const $alias = $root`,
          $item <: contains `const $alias = $root`
        },
        $root <: or { identifier(), member_expression(), subscript_expression() },
        not { $root <: contains call_expression() },
        $root <: contains identifier() as $origin where {
          service_v12_client_lineage_private(name=$origin, statements=$statements)
        }
      },
      r"^[a-zA-Z_$][a-zA-Z0-9_$]*Schema$",
      `Type.$constructor($...)`
    }
  }
}

// Name only what a host must supply to the selected service. A mention
// in a different function, a nested alias or an unrelated import is insufficient.
predicate service_v12_client_lineage_port($item, $statements) {
  $item <: `export type { $port }`,
  $item <: r"(?s)^export\s+type\s*[{].*",
  $port <: r"^[a-zA-Z_$][a-zA-Z0-9_$]*$",
  $statements <: some `import type { $..., $port, $... } from $source` where {
    $source <: r"^[\"']\./service/model/ports(?:/index)?(?:\.js)?[\"']$"
  },
  $statements <: some $producer where {
    $producer <: export_statement(declaration=function_declaration(parameters=$params)),
    service_v12_client_lineage_selected(item=$producer, call=$seal),
    $params <: some required_parameter(type=$annotation) where {
      or {
        and {
          $annotation <: r"^:\s*[a-zA-Z_$][a-zA-Z0-9_$]*$",
          $annotation <: contains $port
        },
        and {
          $annotation <: r"^:\s*\([^()]*\)\s*=>\s*[a-zA-Z_$][a-zA-Z0-9_$]*$",
          $annotation <: contains function_type(return_type=$port)
        }
      }
    }
  }
}

// Examine each export, including type-only declarations. A second barrel,
// default export or renamed binding must not widen the caller surface.
predicate service_v12_client_lineage_caller($item, $statements) {
  or {
    $item <: `export type $alias = RouterContractClient<Contract>`,
    $item <: `export type $alias = RouterClient<typeof router, $context>`,
    $item <: `export type $alias = RouterClient<typeof router>`,
    $item <: export_statement(declaration=type_alias_declaration(name=`Client`, value=intersection_type())) where {
      $item <: contains generic_type(name=`Omit`),
      not { $item <: contains type_query() },
      not { $item <: contains type_identifier() as $ref where { $ref <: `Contract` } }
    },
    $item <: `export type $alias = Pick<$context, $fields>` where {
      $context <: or { `Context`, `RouterInitialContext` }
    },
    $item <: `export type $alias = Context["deps"]`,
    $item <: `export type $alias = Context["config"]`,
    $item <: `export type $alias = Context["scope"]`,
    $item <: `export type $alias = Context["invocation"]`,
    service_v12_client_lineage_selected(item=$item, call=$call),
    service_v12_client_lineage_port(item=$item, statements=$statements),
    $item <: export_statement(declaration=type_alias_declaration(value=generic_type(name=`ReturnType`))) where {
      $item <: r"^export\s+type\s+[a-zA-Z_$][a-zA-Z0-9_$]*\s*=\s*ReturnType\s*<\s*typeof\s+[a-zA-Z_$][a-zA-Z0-9_$]*\s*>\s*;?$",
      $item <: contains type_query() as $query where {
        $query <: contains identifier() as $factory
      },
      $statements <: some $producer where {
        $producer <: export_statement(declaration=function_declaration(name=$factory)),
        service_v12_client_lineage_selected(item=$producer, call=$seal)
      }
    },
    $item <: `export const $name: number = $limit`,
    $item <: `export const $name = $limit satisfies number`,
    $item <: `export const $name = $flag satisfies string`,
    $item <: `export function createClient($args): $result;`,
    $item <: export_statement(declaration=function_declaration(name=$name)) where {
      not { $item <: `export default function $name($args) { $... }` },
      or {
        $name <: `createClient`,
        and { $name <: r"^parse[A-Z].*", service_v12_client_lineage_parser(item=$item, statements=$statements) }
      }
    },
    $item <: `export const $name = $value` where {
      or {
        $value <: or { string(), number(), `true`, `false` },
        and {
          $name <: r"^parse[A-Z].*",
          $value <: or {
            arrow_function(body=statement_block()),
            arrow_function(body=call_expression(function=identifier())),
            `$parser($_)` where {
              $statements <: some function_declaration(name=$parser, body=$body) where {
                $body <: `{ return ($input) => (Value.Check($schema, $input) ? $input : undefined); }`
              }
            }
          },
          service_v12_client_lineage_parser(item=$value, statements=$statements)
        }
      }
    }
  }
}

predicate service_v12_client_lineage_invalid($statements) {
  not {
    $statements <: some `import { $..., router, $... } from $router_source` where {
      $router_source <: r"^[\"']\./service/router(?:\.js)?[\"']$"
    },
    // A namespace can supply a second callee through a property or destructuring.
    not {
      $statements <: some import_statement(source=`"@habitat-ai/sdk/service"`) as $import where {
        $import <: contains namespace_import(),
        not { $import <: r"(?s)^import\s+type\b.*" }
      }
    },
    not {
      $statements <: contains identifier() as $use where {
        $use <: `sealService`,
        not { $use <: within type_query() },
        not { $use <: within import_specifier() as $spec where { $spec <: r"^sealService$" } },
        not {
          $use <: within call_expression(function=$use) as $seal,
          service_v12_client_lineage_options(call=$seal, statements=$statements)
        }
      }
    },
    not {
      $statements <: some $item where {
        $item <: export_statement(),
        not { service_v12_client_lineage_caller(item=$item, statements=$statements) }
      }
    },
    not {
      $statements <: some $statement where {
        $statement <: expression_statement(),
        $statement <: contains or {
          assignment_expression(left=member_expression()),
          assignment_expression(left=subscript_expression()),
          `Object.assign($...)`,
          `Object.defineProperty($...)`
        }
      }
    },
    or {
      $statements <: some $item where {
        service_v12_client_lineage_selected(item=$item, call=$call)
      },
      not { service_v12_client_lineage_absent(statements=$statements, public=`createClient`) }
    },
    or {
      service_v12_client_lineage_absent(statements=$statements, public=`createClient`),
      and {
        or {
          service_v12_client_lineage_direct(statements=$statements, create=$create),
          and {
            service_v12_client_lineage_bound(statements=$statements, create=$create, factory=$factory),
            or {
              $statements <: some `export function createClient($args) { return $factory($options); }`,
              $statements <: some `export function createClient($args): $return_type { return $factory($options); }`
            }
          }
        },
        service_v12_client_lineage_native(statements=$statements, create=$create)
      }
    }
  }
}

or {
  program(statements=$statements) where {
    service_v12_client_lineage_invalid(statements=$statements)
  },
  // Anchor diagnostics to the actual inline view, even beside identical literals.
  pair() as $leaf where {
    $leaf <: within pair(key=$module, value=`{ $..., $leaf, $... }`) as $row,
    not { $leaf <: pair(key=$op, value=`router.$module.$op`) },
    $row <: within pair(key=`view`, value=`{ $..., $row, $... }`) as $view,
    $view <: within `sealService($_, { $..., $view, $... })`
  }
} where { $filename <: r"(?:^|.*/)src/client\.ts$" }

```

## Canonical

```typescript
import { sealService } from "@habitat-ai/sdk/service";
import { router } from "./service/router.js";
export const worker = sealService(definition, {
  view: { work: { wake: router.work.wake } },
});
```

## Rejected

```typescript
export const worker = sealService(definition, {
  view: { work: { wake: router.work.inspect } },
});
```
