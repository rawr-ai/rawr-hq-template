## Context

The boundary verifier checks each known file's effective ESLint rule and
each required target's scheduled work. Nx also uses its file map to
infer targets. An ignore can remove both a file and the only evidence
that a check was necessary. Keeping a visible sibling changes the task
count without closing the gap.

## Goals / Non-Goals

Catch the omission during the existing full check. Keep task selection,
approval, discovery and consumer lint configuration independent. Affected selection
still depends on which paths Nx sees.

## Decisions

1. Use the bounded Git observation that Catalog already makes for
   placement. Project candidate module paths from that observation
   before production placement filters directories. A reviewed test
   below `test/generated/` can still require ESLint. Transmit only
   names for verification and keep the public command output stable.
2. Let Nx resolve the closest project. Check coverage against the
   actual file map within the reviewed set. Preserve the existing rule
   and graph checks. A parent does not grant a nested project approval.
3. Check liveness only on misses. Git can retain an index entry after
   the working file disappears. Report inspection errors and skip
   confirmed nonfiles. Check each path component to avoid following
   a link. A link in the index might already be a regular file or a
   directory on disk. Git can list its new children before the
   developer stages the replacement.
   Filtering by the old mode would discard these paths.
4. Keep ignore decisions with the consumer. An exact `includeIgnored`
   input repaired the parent hash but did not bring the provider target
   back. Importing root Git ignores into ESLint hid a tracked violation
   even during an uncached run.

## Risks / Trade-offs

Comparing extra paths costs memory. Reuse the placement
request and its limits. Avoid another Git process, an ignored directory
walk or new work for each task. A separate output-only folder can
usually use the existing `dist/` exclusion. Mixed directories need a
narrower choice from their owner.

## Migration Plan

Advance the installed CLI and SDK together. If the ordinary check
reports a missing file, narrow the ignore, check the resolved task and
rerun the full check. No policy regeneration or new target is needed.
A rollback restores the earlier pins and lock together.
