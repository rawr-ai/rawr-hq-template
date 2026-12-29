---
level: error
tags: [service, spine, client, composition, orpc]
---
# Require Service Client Lineage

Keep the root router and aggregate contract private. Export a native
`createClient`, a sealed service or both. Either may call the native constructor
directly or share a private factory. A named factory may define the service
from caller-supplied dependencies and return the sealed service directly.
A named factory can require a service-owned host port directly or through
a callback result. Import that type by name from the root model's ports
and publish the same name with a local `export type { Port }`. Keep the
operation's schemas and DTOs private. The rule checks the declared use of
the port and cannot determine the meaning of types in another file.

For a restricted service, declare one private top-level selection such as
`const wakeView = { work: { wake: router.work.wake } }`. Pass that same
value as `contract: wakeView` and to `createRouterClient(wakeView, options)`
inside `clients.bind`. List each procedure explicitly so that adding a sibling
to the router leaves the selection unchanged. A full managed client still
uses the aggregate contract and root router.

The rule checks each seal's source paths and bindings. TypeScript checks
the signatures and context. Test the intended operations independently.
Adding a matching path is valid even when a particular caller should never
receive that operation.

```grit
language js(typescript)

predicate service_v9_client_lineage_native($statements, $create) {
  or {
    and {
      $create <: `createRouterClient`,
      $statements <: some `import { $..., createRouterClient, $... } from "@orpc/server"`
    },
    $statements <: some `import { $..., createRouterClient as $create, $... } from "@orpc/server"`
  }
}

predicate service_v9_client_lineage_direct($statements, $create) {
  or {
    $statements <: some `export function createClient($args) { return $create(router, $options); }`,
    $statements <: some `export function createClient($args): $return_type { return $create(router, $options); }`
  }
}

predicate service_v9_client_lineage_bound($statements, $create, $factory) {
  or {
    $statements <: some `const $factory = ($create<typeof router>).bind(undefined, router)`,
    $statements <: some `const $factory = ($create<typeof router, $caller>).bind(undefined, router)`
  }
}

// A composition site may supply ready dependencies to a named factory.
// Follow only a direct seal or a local definition returned through sealService.
predicate service_v9_client_lineage_selected($item, $call) {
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

predicate service_v9_client_lineage_no_seal($statements) {
  service_v9_client_lineage_absent(statements=$statements, public=`serviceRuntimeExport`),
  not {
    $statements <: some $item where {
      service_v9_client_lineage_selected(item=$item, call=$call)
    }
  }
}

predicate service_v9_client_lineage_seal($item, $factory) {
  service_v9_client_lineage_selected(item=$item, call=$call),
  $call <: `sealService($definition, { contract, construct: $construct })`,
  or {
    $construct <: `($args) => ({ $..., withInvocation: $invoke, $... })`,
    $construct <: arrow_function(body=$block) where {
      $block <: or {
        `{ return { $..., withInvocation: $invoke, $... }; }`,
        `{ const $local = $ready; return { $..., withInvocation: $invoke, $... }; }`
      }
    }
  },
  $invoke <: `($...) => clients.bind($options)`,
  or {
    and {
      $options <: `{ $..., createNativeClient, $... }`,
      $factory <: `createNativeClient`
    },
    $options <: `{ $..., createNativeClient: $factory, $... }`
  }
}

// Check the shape here. Each path mismatch is reported on its own pair.
// A whole module or a spread would also admit future operations.
predicate service_v9_client_lineage_module($row) {
  $row <: pair(value=`{ $leaves }`),
  not { $row <: contains optional_chain() },
  $leaves <: some pair(),
  not {
    $leaves <: some $leaf where {
      not { $leaf <: pair() }
    }
  }
}

predicate service_v9_client_lineage_view($modules) {
  $modules <: some pair(),
  not {
    $modules <: some $row where {
      not { service_v9_client_lineage_module(row=$row) }
    }
  }
}

predicate service_v9_client_lineage_unshadowed($item, $name) {
  not {
    $item <: contains or {
      variable_declarator(name=$binding),
      required_parameter(pattern=$binding),
      optional_parameter(pattern=$binding),
      arrow_function(parameters=$binding)
    } where { $binding <: contains $name }
  }
}

predicate service_v9_client_lineage_selection($item, $view, $construct) {
  service_v9_client_lineage_selected(item=$item, call=$call),
  $call <: `sealService($definition, { contract: $view, construct: $construct })`,
  $view <: identifier()
}

// Capture a fresh selection and native constructor for each seal.
// The public factory, when present, still constructs the full router.
predicate service_v9_client_lineage_restricted($item, $statements) {
  service_v9_client_lineage_selection(item=$item, view=$view, construct=$construct),
  $statements <: some `const $view = { $modules }`,
  service_v9_client_lineage_view(modules=$modules),
  $construct <: `({ $..., clients, $... }) => $body`,
  or {
    $body <: `({ $fields })`,
    $body <: `{ return { $fields }; }`,
    $body <: `{ const $local = $ready; return { $fields }; }`
  },
  $fields <: some pair(key=`withInvocation`, value=$invoke),
  not { $fields <: some or { spread_element(), pair(key=computed_property_name()) } },
  $invoke <: arrow_function(body=$bind),
  $bind <: `clients.bind($args)`,
  $args <: or {
    `{ context: $_, createNativeClient: $factory }`,
    `{ context, createNativeClient: $factory }`
  },
  $factory <: `($options) => $create($view, $options)`,
  not { $factory <: arrow_function(body=$creation) where { $creation <: r"(?s).*\?\..*" } },
  not { $bind <: call_expression(function=$receiver) where { $receiver <: contains optional_chain() } },
  service_v9_client_lineage_native(statements=$statements, create=$create),
  not {
    $statements <: some import_statement() as $import where {
      $import <: r"(?s)^import\s+type\b.*",
      $import <: contains $create
    }
  },
  service_v9_client_lineage_unshadowed(item=$item, name=$view),
  service_v9_client_lineage_unshadowed(item=$item, name=$create),
  service_v9_client_lineage_unshadowed(item=$body, name=`clients`),
  not {
    $statements <: some $other where {
      $other <: contains $view,
      not {
        or {
          $other <: `const $view = $_`,
          service_v9_client_lineage_selected(item=$other, call=$otherCall),
          $other <: export_statement(declaration=function_declaration(parameters=$params)) where {
            $params <: some required_parameter(pattern=$view)
          }
        }
      }
    }
  }
}

predicate service_v9_client_lineage_candidate($item) {
  or {
    service_v9_client_lineage_selected(item=$item, call=$call),
    $item <: export_statement(declaration=lexical_declaration(declarations=$decls)) where {
      $decls <: some variable_declarator(name=`serviceRuntimeExport`)
    }
  }
}

// Only full seals need the aggregate value import and a shared root factory.
predicate service_v9_client_lineage_only_restricted($statements) {
  $statements <: some `import { $..., sealService, $... } from "@habitat-ai/sdk/service"`,
  not {
    $statements <: some $other where {
      service_v9_client_lineage_candidate(item=$other),
      not { service_v9_client_lineage_restricted(item=$other, statements=$statements) }
    }
  }
}

predicate service_v9_client_lineage_managed($statements, $factory) {
  $statements <: some `import { $..., sealService, $... } from "@habitat-ai/sdk/service"`,
  $statements <: some `import { $..., contract, $... } from $source` where {
    $source <: r"^[\"']\./service/contract(?:\.js)?[\"']$"
  },
  $statements <: some $item where {
    service_v9_client_lineage_seal(item=$item, factory=$factory)
  },
  not {
    $statements <: some $other where {
      service_v9_client_lineage_candidate(item=$other),
      not { service_v9_client_lineage_seal(item=$other, factory=$factory) },
      not { service_v9_client_lineage_restricted(item=$other, statements=$statements) }
    }
  }
}

predicate service_v9_client_lineage_absent($statements, $public) {
  not { $statements <: some or {
    export_statement(declaration=function_declaration(name=$public)),
    export_statement(declaration=lexical_declaration(declarations=$decls)) where {
      $decls <: some variable_declarator(name=$public)
    }
  } }
}

// Parsers may validate against private schemas inside the body. Keep the
// private roots out of the returned expression, including nested selections.
predicate service_v9_client_lineage_parser($item, $statements) {
  not {
    or {
      $item <: contains `return $result`,
      $item <: arrow_function(body=call_expression() as $result)
    },
    $result <: or {
      contains or { `contract`, `router`, `definition` },
      contains identifier() as $alias where {
        or {
          $statements <: some `const $alias = $root`,
          $item <: contains `const $alias = $root`
        },
        $root <: or { `contract`, `router`, `definition` }
      },
      r"^[a-zA-Z_$][a-zA-Z0-9_$]*Schema$",
      `Type.$constructor($...)`
    }
  }
}

// Name only what a host must supply to the selected service. A mention
// in a different function, a nested alias or an unrelated import is insufficient.
predicate service_v9_client_lineage_port($item, $statements) {
  $item <: `export type { $port }`,
  $item <: r"(?s)^export\s+type\s*[{].*",
  $port <: r"^[a-zA-Z_$][a-zA-Z0-9_$]*$",
  $statements <: some `import type { $..., $port, $... } from $source` where {
    $source <: r"^[\"']\./service/model/ports(?:/index)?(?:\.js)?[\"']$"
  },
  $statements <: some $producer where {
    $producer <: export_statement(declaration=function_declaration(parameters=$params)),
    service_v9_client_lineage_selected(item=$producer, call=$seal),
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
predicate service_v9_client_lineage_caller($item, $statements) {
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
    service_v9_client_lineage_selected(item=$item, call=$call),
    service_v9_client_lineage_port(item=$item, statements=$statements),
    $item <: export_statement(declaration=type_alias_declaration(value=generic_type(name=`ReturnType`))) where {
      $item <: r"^export\s+type\s+[a-zA-Z_$][a-zA-Z0-9_$]*\s*=\s*ReturnType\s*<\s*typeof\s+[a-zA-Z_$][a-zA-Z0-9_$]*\s*>\s*;?$",
      $item <: contains type_query() as $query where {
        $query <: contains identifier() as $factory
      },
      $statements <: some $producer where {
        $producer <: export_statement(declaration=function_declaration(name=$factory)),
        service_v9_client_lineage_selected(item=$producer, call=$seal)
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
        and { $name <: r"^parse[A-Z].*", service_v9_client_lineage_parser(item=$item, statements=$statements) }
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
          service_v9_client_lineage_parser(item=$value, statements=$statements)
        }
      }
    }
  }
}

predicate service_v9_client_lineage_invalid($statements) {
  not {
    $statements <: some `import { $..., router, $... } from $router_source` where {
      $router_source <: r"^[\"']\./service/router(?:\.js)?[\"']$"
    },
    not {
      $statements <: some $item where {
        $item <: export_statement(),
        not { service_v9_client_lineage_caller(item=$item, statements=$statements) }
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
    not {
      service_v9_client_lineage_absent(statements=$statements, public=`createClient`),
      service_v9_client_lineage_no_seal(statements=$statements)
    },
    or {
      and {
        or {
          service_v9_client_lineage_absent(statements=$statements, public=`createClient`),
          service_v9_client_lineage_direct(statements=$statements, create=$create)
        },
        or {
          service_v9_client_lineage_no_seal(statements=$statements),
          service_v9_client_lineage_only_restricted(statements=$statements),
          and {
            service_v9_client_lineage_managed(statements=$statements, factory=$factory),
            or {
              $factory <: `($arg) => $create(router, $arg)`,
              and {
                $factory <: `createClient`,
                service_v9_client_lineage_direct(statements=$statements, create=$create)
              }
            }
          }
        }
      },
      and {
        service_v9_client_lineage_bound(statements=$statements, create=$create, factory=$factory),
        or {
          service_v9_client_lineage_absent(statements=$statements, public=`createClient`),
          $statements <: some `export function createClient($args) { return $factory($options); }`,
          $statements <: some `export function createClient($args): $return_type { return $factory($options); }`
        },
        or {
          service_v9_client_lineage_no_seal(statements=$statements),
          service_v9_client_lineage_only_restricted(statements=$statements),
          service_v9_client_lineage_managed(statements=$statements, factory=$factory)
        }
      }
    },
    service_v9_client_lineage_native(statements=$statements, create=$create)
  }
}

or {
  program(statements=$statements) where {
    service_v9_client_lineage_invalid(statements=$statements)
  },
  // Walk from the actual leaf to its top-level declaration. Equal literals
  // in a different binding or a nested scope do not select an operation.
  pair() as $leaf where {
    $leaf <: within pair(key=$module, value=`{ $..., $leaf, $... }`) as $row,
    not { $leaf <: pair(key=$op, value=`router.$module.$op`) },
    $row <: within `const $view = { $..., $row, $... }` as $declaration,
    $declaration <: within program(statements=$statements) until not program(),
    $statements <: some $item where {
      service_v9_client_lineage_selection(item=$item, view=$view, construct=$construct)
    }
  }
} where { $filename <: r"(?:^|.*/)src/client\.ts$" }

```

## Canonical

```typescript
import { createRouterClient } from "@orpc/server";
import { router } from "./service/router.js";
export function createClient(options) {
  return createRouterClient(router, options);
}
```

## Rejected

```typescript
export function createClient(options) {
  return createRouterClient(preview, options);
}
```
