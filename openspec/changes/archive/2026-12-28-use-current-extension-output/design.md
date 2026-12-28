## Context

The CLI and Nx share a generator. The only users of the writer's historical
content list are the extension README and manifest. Official command creation
separately uses an inspected preimage to update a registration.

## Goals / Non-Goals

Keep one output and protect an author's files, including local edits to the
current template. Leave command registration, native Nx publication, plugin
trust and compiler selection with their existing owners.

## Decisions

1. Remove the historical list. Compare every existing planned file byte for
   byte before staging any missing files. A refusal identifies the path and
   directs the author to compare a new destination. Parsing JSON for
   equivalence would silently accept formatting changes.
2. Keep the extension standalone. Generate the current Node requirement and
   the Bun development commands. Build and exercise one installed extension.
3. Keep the SDK peer optional for consumers without CLI topics. Check the
   physical package identities in a fresh process for integrated topics.
   A version mismatch alone cannot establish a discovery failure.

## Risks / Trade-offs

An older complete extension may still run. Repeating creation in it now
fails safely. To migrate, generate into an empty sibling directory, compare
the result and copy only the changes the extension owner wants.
