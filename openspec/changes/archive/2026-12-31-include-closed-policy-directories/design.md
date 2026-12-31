## Context

Structure evaluates the direct children of a directory. A commit can
create a child directory by adding a file several levels down. Nx sees
the file path. A narrow extension selector alone can miss that change.

## Goals / Non-Goals

Select the rule and its owner for an Nx-visible change at or below an
admitted literal closed directory. Preserve the independent full check
and the observation of Git-visible topology once a check runs. Keep
authored coverage for open and patterned scopes.

## Decisions

1. Use the request's existing Catalog structure reader for local rules.
   Catalog owns admission and knows which paths are literal. Preserve
   admitted optional paths before any match. Reuse the existing error
   path for malformed or unreadable data.
2. Project each distinct literal directory as an escaped Nx fileset.
   [Nx directory inputs](https://nx.dev/docs/reference/inputs#directory-paths)
   include the path itself and descendants. A bare path caught the first
   nested file and a file at the root in an installed workspace. Only a
   closed workspace root warrants a workspace-wide input here.
3. Keep selectors and derived paths independent. Combine them through
   the existing focused projection and owner union. This preserves
   authored patterns, explicit filesets and graph verification without
   enumerating files, translating arbitrary globs or invoking Grit.

## Risks / Trade-offs

A directory input also includes content changes to allowed files. Limit
that cost to the scopes that close the directory. Check an unrelated edit
separately. Run the focused task explicitly as well as the owner. A broad
sibling can select the owner and conceal a missing focused input.

## Migration Plan

Update the CLI and SDK together. Existing reviewed rules require no
changes. Keep explicit coverage for open and patterned scopes and run
the full check for approval.
