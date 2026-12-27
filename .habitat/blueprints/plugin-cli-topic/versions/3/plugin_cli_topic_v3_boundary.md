---
level: error
tags: [plugin, cli, ownership]
---
# CLI Topic Boundary

The topic index calls the public SDK declaration directly. Topic implementation cannot import
application startup/profile selection, provider implementation subpaths, or
private runtime machinery. Public service/resource contracts, native Effect,
and import-safe host contracts are not prohibited.

This check recognizes the imported name or its alias and a direct call.
TypeScript checks the callable value and its command types. Import restrictions
inspect literal module sources and the first import or require argument.

```grit
language js(typescript)

or {
  program(statements=$statements) where {
    $filename <: r"(?:^|.*/)src/index\.ts$",
    not {
      $statements <: contains import_statement(source=$module) as $declaration where {
        $module <: r"^[\"']@habitat-ai/sdk/plugins/cli[\"']$",
        not { $declaration <: r"(?s)^import\s+type\b.*" },
        or {
          $declaration <: `import { $..., defineCliTopicPlugin, $... } from $module` where { $topic = `defineCliTopicPlugin` },
          $declaration <: `import { $..., defineCliTopicPlugin as $topic, $... } from $module`
        },
        not { $declaration <: contains import_specifier(name=`defineCliTopicPlugin`) as $member where { $member <: r"(?s)^type\b.*" } }
      },
      $statements <: contains `$topic($...)`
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
    $source <: r"^[\"'](?:@habitat-ai/sdk/(?:app|runtime/profiles)(?:/[^\"']*)?|[^\"']*/providers/[^\"']*|[^\"']*/runtime/(?:definition|derivation|compiler|bootgraph|substrate|process-runtime|mounting|observation)(?:/[^\"']*)?)[\"']$"
  }
}
```
