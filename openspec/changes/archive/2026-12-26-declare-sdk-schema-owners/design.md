## Context

The existing Nx graph has a private `runtime-schema` library and a terminal
`@habitat-ai/sdk` package. Both participate in every release. Neither project
selects a Habitat definition. Treating either root as outside the rules would
leave the distribution itself unaccounted for.

## Goals / Non-Goals

Give each root a checkable layout and prove that it reaches the ordinary Nx
schedule and the installed pack. Preserve the source graph and publication
contract. Establishing ownership of arbitrary files elsewhere in a repository
and following their runtime references are separate questions.

## Decisions

Use the existing project anchor and structure runner. A generic package
cannot express a private adapter that forbids a package manifest. A private
runtime definition cannot describe a public distribution, its pack or its
browser and restricted-build fixtures. Each project therefore selects its own
complete version 1 definition. Neither changes the catalog or introduces a
new selection mechanism.

Keep TypeScript modules and proof helpers open to growth inside closed
directories. Match the full paths of the SDK's mixed fixtures. A prefix such
as `web-native-helper` must still follow the ordinary TypeScript grammar.

Read the build copy set from `habitat-pack.json`. Nx needs the input paths
before the build starts. Check those paths and the copied bytes against one
independent inventory in package acceptance. A missing manifest entry must
still fail even when the build consistently copies an incomplete set.

## Risks / Trade-offs

A valid structure does not prove that an executable export points at product
source. The existing graph and package acceptance keep the actual producer
roots, private edges and public faces under test. A future placement check
must use admitted instances and their roles, without granting privileges
based on names, directories or inclusion in the SDK archive.
