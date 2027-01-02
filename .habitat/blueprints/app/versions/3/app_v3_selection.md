---
level: error
tags: [app, selection, entrypoint]
---
# App selection lineage

Call the named SDK builder directly or through its import alias. The profile
directory takes precedence over role and app filenames. Only root role files
are barred from importing or re-exporting provider implementations here.
TypeScript and runtime admission check identity and value flow.

```grit
language js(typescript)

predicate app_v3_role() {
  $filename <: r".*/(?:cli|server|web|agent|desktop|async|dev)\.ts$",
  not { $filename <: r".*/runtime/profiles/[^/]+\.ts$" }
}

or {
  program(statements=$statements) where {
    or {
      and { $filename <: r".*/runtime/profiles/[^/]+\.ts$", $builder = `defineRuntimeProfile` },
      and { $filename <: r".*\.app\.ts$", $builder = `defineApp` },
      and { $filename <: r".*/runtime/processes\.ts$", $builder = `defineProcessCatalog` },
      and { app_v3_role(), $builder = `defineEntrypoint` }
    },
    not {
      $statements <: contains import_statement(source=$module) as $declaration where {
        or {
          and { $builder <: `defineRuntimeProfile`, $module <: r"^[\"']@habitat-ai/sdk/runtime/profiles[\"']$" },
          and { not { $builder <: `defineRuntimeProfile` }, $module <: r"^[\"']@habitat-ai/sdk/app[\"']$" }
        },
        not { $declaration <: `import type { $... } from $module` },
        $declaration <: contains import_specifier(name=$builder) as $member where {
          not { $member <: r"(?s)^type\b.*" },
          or {
            and { $member <: import_specifier(alias=$local), $local <: identifier() },
            and { $member <: $builder, $local = $builder }
          },
          $statements <: contains `$local($...)`
        }
      }
    }
  },
  or {
    import_statement(source=$source),
    export_statement(source=$source) where { $source <: string() },
    `$callee($source, $...)` where {
      $callee <: r"^(?:import|require)$",
      $source <: string()
    }
  } where {
    app_v3_role(),
    $source <: r"^[\"'][^\"']*/providers/[^\"']*[\"']$"
  }
}
```
