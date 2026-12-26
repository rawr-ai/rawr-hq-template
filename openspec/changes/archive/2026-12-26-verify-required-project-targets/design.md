## Context

In the [Instance Manager reproduction](https://linear.app/mateic/issue/HAB-203#comment-9f70cbe2)
a native project depends on `check:effect`. After deletion, both the command
and hook passed. The string dependency selected another project named
`check` and its `effect` target. The [local object form](https://nx.dev/docs/reference/project-configuration#dependson)
avoided redirection but left no edge. Deleting a package script can also
leave a task whose executor is `nx:noop`. The remaining graph cannot tell us
which of these tasks the team intended to require.

## Goals and non-goals

Detect a lost requirement from within the single scheduled check. Preserve
native projects, optional checks, authored commands, focused Nx invocations
and the independent approval boundary. The meaning of a consumer's command,
source ownership and hosted CI remain separate decisions.

## Decisions

### Keep one reviewed record

Use a top-level optional `requiredTargets` list alongside `owners` in
`scripts/habitat/required-policy.json`. A row has a project and either a
`target` name or a `preset` name. Each project and task pair is unique.

```json
{
  "schemaVersion": 1,
  "owners": [],
  "requiredTargets": [
    { "project": "manager-tools", "target": "check:effect" },
    { "project": "search", "target": "typecheck" },
    { "project": "search", "preset": "diagnostics:effect" }
  ]
}
```

This keeps project identity separate from rule selection. Putting tasks
under each owner would require a fake manifest for native tools. Inferring
a complete list at review time would silently approve deletions and bind
optional tasks. Keep explicit rows through selection review. Only add
requirements the generator itself provides when creating a new package.
A provider compiled by its parent has no independent typecheck.

### Verify the path Nx actually runs

Use the uncached verifier's [task graph](https://nx.dev/docs/reference/devkit/TaskGraph).
Match a unique finite task by the structured project and target fields.
Require its executable to be connected to that project's own `check`.
Keep existing direct edges for the preset. Other named tasks may sit
behind local grouping targets. Only traverse ordinary dependencies through
same-project no-ops. A no-op may group tasks but cannot fulfill an
executable requirement. A second scheduler or a list of task IDs could
accept work that only another project invokes.

For `nx:run-script`, read the selected script from the project's
`package.json`. Nx can keep the original script in metadata when the
selected configuration runs a different one. For `nx:run-commands`,
require a nonblank command or a nonempty list of commands.

### Identify the promise before checking the implementation

An authored task promises a scheduled executable. An author choosing
`preset` also chooses Habitat's effective diagnostics configuration.
Use the same option, selected configuration, override and input checks as
other preset tasks, with the project's resolved working directory.
When a resource also checks its nested providers, keep the workspace
input that covers those files. Nx excludes nested projects from the
parent's project input, so a provider edit could otherwise reuse an old
diagnostic result.
A custom diagnostic command may use the same target name. Preserve that
choice. Do not parse command strings to infer what an author means.

## Risks and trade-offs

- Changes to both the requirement and implementation can agree locally.
  Protect the reviewed copy and caller independently.
- Native task names can change. Restore the task or review the intended
  rename together with its dependency and the corresponding row.
- Previously installed packages cannot read the new field. Keep package
  pins, review records and approvals together for upgrades and rollback.

## Migration

Update the paired packages, review the existing owner selection and add the
few tasks the application requires. Run the ordinary check and the real
hook after a warm success and after removing a required task. Restore the
matching record and packages together if rolling back.

## Open questions

None for this change.
