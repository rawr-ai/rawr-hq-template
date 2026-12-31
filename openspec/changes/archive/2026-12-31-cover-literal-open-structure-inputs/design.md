## Context

An open directory permits extra children. Its rule may still require a
name, forbid one or care whether the directory exists. A selector can
legitimately cover a different set of files. On 0.43.7 a TypeScript
selector missed both the first Markdown file under a forbidden child
and the last deletion under a required one. Full and forced checks
reported both violations.

## Goals / Non-Goals

Use the constraints the evaluator already admits. Keep selection local,
retain independent selectors, and avoid a second inventory. Match the
existing treatment of closed directories and the existing division
between selection and evaluation. Pattern equivalence, private source
placement and ignored input discovery stay outside this change.

## Decisions

1. During resolve, Catalog derives one sorted set of plain paths from
   local structure scopes. The list is independent of files currently
   present. The Nx plugin escapes these paths once and shares the
   resulting filesets with the owner. A plain Nx input covers both the
   path and descendants.
2. In a passing mandatory directory with a required literal, the last
   file witnessing that name must also disappear if the directory
   disappears. Watch the required and forbidden children. A permitted
   sibling stays outside these inputs.
3. For an optional directory the first file can create an obligation
   without touching the required child. A mandatory directory with
   only prohibitions can lose its last allowed name. In both cases use
   the directory if it has a usable literal constraint. Open `.` always
   exists, so watch its named children only.
4. Skip unsafe or overlong joined names without changing admission.
   Keep the existing closed path test. Accept only unambiguous literal
   syntax for new paths. In particular, a glob scanner alone may
   overlook a wildcard inside braces.
5. Keep patterned roots and children under explicit author control.
   Comparing glob spellings or enumerating today's matches cannot
   establish future coverage. The guide uses actual edits and checks
   selection and findings separately.

## Risks / Trade-offs

A root input also selects permitted edits within that directory. The
two presence cases justify this cost. Sibling edits outside the root
must stay independent. Ignored changes may still be absent from Nx.

The paired CLI and SDK replace `closedDirectoryPaths` with
`literalInputPaths` in resolve JSON. A second list would oblige every
reader to merge two versions of the same input. Rule manifests, authored
coverage and approval hashes do not change.

## Migration Plan

Upgrade the CLI and SDK together. Update direct readers of the optional
derived field. Keep explicit selectors unless an isolated comparison
shows the rule and owner still run on all intended edits. A rollback
returns to the previous pair with those explicit selectors intact.
