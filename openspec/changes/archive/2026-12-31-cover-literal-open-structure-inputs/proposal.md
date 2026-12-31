## Why

A local rule can forbid a child of an open directory or require one to
remain. Nx can skip the rule when the only changed file is Markdown and
the author's selector covers TypeScript. An unrelated rule may still
select the owner, which makes this easy to miss.

## What Changes

- Infer native Nx inputs from names the structure rule already checks.
- Keep the input as narrow as possible while catching a directory that
  first appears or loses its last visible file.
- Show authors how to check the focused task separately from its owner
  and how to cover paths with patterns explicitly.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `habitat-check-cache-precision` covers affected selection for named
  children of open local directories.

## Impact

The Catalog service and Nx plugin use one derived list of literal inputs.
**BREAKING** Consumers reading `runner.closedDirectoryPaths` from resolve
JSON must switch to `runner.literalInputPaths`. Its entries can also name
children of open directories. Authored rules and approvals stay valid.
Users upgrading the paired CLI and SDK need no policy migration.
