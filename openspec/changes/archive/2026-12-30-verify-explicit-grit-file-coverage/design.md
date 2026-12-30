## Context

Catalog resolves each subject to an absolute path and a kind. It currently
discards the kind when constructing a batch. The provider checks the loaded
paths only when mapping workspace-relative arguments back to caller paths.
Consequently a program can pass after loading just one of two absolute files.

## Goals / Non-Goals

Every explicitly selected file needs evidence from each program. Keep the
existing typed failure channel, one native invocation per program, and the
current path, time and output budgets. Grit owns directory traversal and
ignores. Nx owns scheduling and caching.

## Decisions

1. Pass the existing ordered subjects through the private resource request.
   Keep the kind in the grouping key. A second filesystem lookup could
   reclassify a file replaced by a directory between selection and execution.
2. Use each explicit file's actual argument as the key for coverage. Preserve
   absolute names, the scoped workspace prefix, Windows path rendering and
   literal POSIX backslashes. Keep duplicates and ordering in the command.
   Two spellings of the same physical file can match different `$filename`
   expressions.
3. Compare distinct explicit keys with each native report before accepting
   findings. An omitted file produces `InvalidOutput` with its path. Additional
   files from a walk cannot stand in for missing keys. With only file
   arguments, the report and findings stay within that exact set.
4. Exercise the existing CLI and Nx paths. Cold checks already ran on the
   skipped input and returned a pass. Correct the verdict at its source so
   no new cache layer or witness file is necessary.

## Risks / Trade-offs

A repository that relied on silent skips will now see an actionable failure.
Restore readability or supply source in an encoding the engine can load.
Changing a rule's scope is a policy decision for its owner.

A walk alone makes no claim about an individually ignored child. Requiring a
walk to list the directory itself or independently enumerating its contents
would change native ignore behavior. When the caller also names a child
explicitly, its file obligation still applies.
