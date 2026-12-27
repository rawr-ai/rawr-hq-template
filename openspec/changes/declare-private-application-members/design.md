## Context

The native builder owns its route table. A route imports a component from another directory. Both may import CSS. The current private command scope checks every direct child of a closed directory. A required path containing a slash cannot express a nested source file. Closing one scope per directory would also turn a stylesheet into an ownership decision.

## Goals and limits

Let an author review the exact source of a native application in one place. Leave route selection, public package design, test and tool callers, asset delivery, deployment and the proof of what ran with their existing owners.

## Decisions

### Keep one application and one list

The two private forms share a literal `<project>/src` root and the same project and private package checks.

| Directory mode | Declaration | What must match |
| --- | --- | --- |
| Closed | `required` | All direct entries are named source files. |
| Open | `members` | Every visible source module at any depth belongs to the list. |

The closed command stays strict. The open form permits adjacent assets and guidance. It never grants membership by directory. Its paths are exact names relative to the source root. A bracket or parenthesis in a route filename names that file only. Never expand patterns. Reject wildcards, traversal, absolute paths, non-module entries and excluded locations. Include declarations such as `vite-env.d.ts` because the compiler can read them.

Keep `required`, `allowed` and `forbidden` on ordinary directory scopes when the private declaration uses `members`. They already have direct-child matching semantics. This avoids a second meaning for a required entry and preserves independent constraints on assets.

The open form can also list files in a flat application. Use the closed form when adding *any* file, including a stylesheet, should fail. Replacing that form with a single list of source modules would silently drop this guarantee.

### Check the closest owner

Use the existing Git inventory, live files, canonical reads and declared owners. A private module cannot cross a package, a project or a tracked non-file on its way to the application. A local Git trial staged a link and then replaced it with a directory. Git reported the link and an untracked descendant together. Reuse the structure check’s ancestor rule for that case. An unrelated fixture outside the module’s ancestry confers no ownership and causes no conflict.

The ordinary check already has the Nx graph. Use its existing private project comparison to reject a closer inferred project even without a manifest. Placement alone cannot observe an inferred Nx project. No second project scan or scheduler is necessary.

### Follow the loaded module

An application can have a private `ui/index.mjs` even though its own package has no entry. Bun loaded that file through a relative import of `ui`. Both Node and Bun loaded `ui/index.js` through a workspace package’s `main` field. Keep the compiler’s result and check the local runtime destination as well. Use the existing workspace file observation. An explicit `exports` destination does not receive the directory fallback.

An adjacent file can win before a directory lookup. For example, `fixtures.mjs` can sit beside `fixtures/package.json`. Apply the manifest boundary only to the directory fallback. Resolve declarations through the existing compiler policy. This change does not interpret arbitrary package redirects.

### Keep the product evidence separate

Return the same sorted workspace-relative members. The parent project can have a different name from its package. Private callers can use siblings and eligible public packages. Other production callers and checked package entries cannot expose private code. Keep the existing selected web plugin when its selection controls a route.

## Risks and verification

A new unimported file can escape a check based only on imports. Seed a module beside a stylesheet after a warm pass and require both placement surfaces and the ordinary check to catch it. A declaration file can lack emitted JavaScript. Check type inputs separately from the native builder’s selected artifacts. Placement makes no claim about either build output or runtime selection.

## Adoption and rollback

Upgrade the aligned pair before adopting the new list. Preview the existing overlay, review the complete set, run the ordinary check and verify the native app. Existing direct-file declarations need no edit. Roll back the declaration and any moved files together before restoring an earlier package pair.
