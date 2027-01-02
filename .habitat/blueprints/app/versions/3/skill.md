---
name: habitat-app-selection-frame
description: Compose one app through declared profiles, process catalog, and thin entrypoints.
---

# App selection

For `app@3`, import the named SDK builder for each file and call it by its
local name. Either quote style works. For example, a profile can use
`import { defineRuntimeProfile as profile } from '@habitat-ai/sdk/runtime/profiles'`
and call `profile(...)`.

| File | Builder | Import source |
| --- | --- | --- |
| `<name>.app.ts` at the project root | `defineApp` | `@habitat-ai/sdk/app` |
| `runtime/processes.ts` | `defineProcessCatalog` | `@habitat-ai/sdk/app` |
| `runtime/profiles/*.ts` | `defineRuntimeProfile` | `@habitat-ai/sdk/runtime/profiles` |
| Root role file such as `web.ts` | `defineEntrypoint` | `@habitat-ai/sdk/app` |

Keep provider selection in profiles. A profile such as
`runtime/profiles/web.ts` or `runtime/profiles/local.app.ts` can import a
provider. Root role files select the app, process and profile. They cannot
import or re-export provider implementations.

TypeScript and runtime admission check identity, provider coverage and the
selected artifacts.
