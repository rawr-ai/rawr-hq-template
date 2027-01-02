---
level: error
tags: [runtime, harness, ownership]
---
# Native Harness Import Boundary

Harness contracts and native hosts consume bounded process access and lowered
payloads. They do not acquire providers or import SDK assembly, substrate,
mounting or observation owners. Native vendor integration stays in its owning
host. Hosts may import native Effect and contracts from definition, compiler
and process-runtime. The exact relative `definition/src/observation` leaf
belongs to definition.

The blueprint acquires `desktop/*.ts`, `elysia/**/*.ts`, `inngest/**/*.ts`,
`local/**/*.ts`, `mcp/**/*.ts`, `src/**/*.ts` and `web/**/*.ts`. The structure
rule limits Swift to the Mac host and its trial. This rule checks literal import
sources and the first argument of dynamic imports and require calls. The
owner's tests and acceptance targets cover native behavior.

```grit
language js(typescript)

or {
  import_statement(source=$source),
  export_statement(source=$source) where { $source <: string() },
  `$callee($source, $...)` where {
    $callee <: r"^(?:import|require)$",
    $source <: string()
  }
} where {
  $source <: r"^[\"'](?:@habitat-ai/sdk(?:/[^\"']*)?|[^\"']*/(?:substrate|mounting|observation)(?:/[^\"']*)?|[^\"']*/providers/[^\"']*)[\"']$",
  not { $source <: r"^[\"'](?:\.\./)+definition/src/observation(?:\.(?:js|ts))?[\"']$" }
}
```
