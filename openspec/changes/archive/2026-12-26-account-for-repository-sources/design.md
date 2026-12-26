## Context

[HAB-190](https://linear.app/mateic/issue/HAB-190) requires an owner even for a worker without callers. In an installed example a closed structure rule rejected an extra file beside a checked renderer, even after the renderer imported it. Moving the same file to a different top-level directory defeated the rule. Checking the command with Grit caught a redirected entry but still missed that disconnected worker.

## Goals / Non-Goals

Give each source a positive home while keeping repository activities outside product composition. Keep the existing check, inventory, user review and cache boundaries. Do not parse shell programs, execute repository code, infer intent from reachability, or create a second project list. Native extensions, generated provenance and runtime-only loads need independent evidence.

## Decisions

1. Use the existing structure reader for qualified local overlays. A version-three repository structure can mark a named scope with `sourceRole = "repository"`. Limit the role to an exact file or the exact required direct files of a closed directory. Give no rights to descendants, optional globs, path coverage or the enclosing project. Preserve the meanings of existing version-one and version-two documents. Keep the overlay's owner and fingerprint in the existing review flow.
2. Account for each live Git-visible JavaScript or TypeScript module during full placement. Retain specific missing selection and provider diagnostics. Reject unclaimed source anywhere else, including at the root and in a newly named directory. Reserve root `src/`. Keep repository-only roles out of the production owner map. The closest project still decides whether a package or production import may address a file.
3. Recognize the two generated check inputs through their specific installed roles. Pin the check caller to the preset's text and verify the declared tooling task. Require the configured boundary target for the workspace ESLint file. Keep consumer-specific ESLint settings and shell wrappers usable. Never launch a command or evaluate a configuration file to determine these roles.
4. Keep the source observation private to the request. Share structure admission between explicit placement resolution and ordinary checks. Read each selected structure once in a full check. Check that each declared member is live and canonical during placement. A cached rule with narrow path coverage otherwise misses a deleted member. Give discovery and focused repair commands no obligation to evaluate unrelated scopes.

## Risks / Trade-offs

Requiring an exact set costs one review when a helper is added. A broad directory rule or automatic import closure would also have excused an unrelated worker. In the consumer trial, 112 of 145 direct files in a test directory had a common test suffix. A suffix rule would also admit a worker renamed to `worker.test.ts`. Keep tests under their project when possible. A repository declaration establishes structural membership. Code review and the native runner still determine what a declared test does.

Compare a generated workspace, the producer, a wrapped Agent Bus check and the separate Instance Manager extension before rollout. A tool that builds or tests an extension does not own the extension's product source. Separate migration and release evidence from implementation evidence.
