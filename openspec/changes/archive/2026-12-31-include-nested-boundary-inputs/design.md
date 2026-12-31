## Context

The boundary target runs `eslint .` from each project. ESLint can read
a provider under the resource directory. Nx assigns the provider's files
to its own project, so the resource's `default` input omits them.
An independent provider task can fail while a direct request for the
same resource check returns a stale pass.

## Goals / Non-Goals

Make affected selection and the cache reflect the directory each
boundary command reads. Keep the same commands, graph, approvals and
project ownership. Keep external configuration dependencies explicit.

## Decisions

1. Append `{ "fileset": "{workspaceRoot}/{projectRoot}/**/*" }` to
   the shared boundary inputs. The workspace anchor includes nested
   projects. The project token limits each task to its directory. An
   explicit fileset keeps the value independent of named inputs.
2. Retain native ESLint inference. A provider-only TypeScript input
   misses JavaScript. Listing all eight preset source extensions still
   misses a custom flat config that lints another extension. Excluding
   child projects from ESLint would change the command's behavior.
3. Check the resolved task using the same required inputs. A project
   override can replace workspace defaults. A second scan for nested
   projects would add a separate definition of the files to check.

## Risks / Trade-offs

A change to a nested README can rerun the parent. This cost follows
the scope of the command, including a root task that lints the whole
workspace. Edits outside the subtree still follow the existing dependency
and shared inputs. Nx ignores continue to apply.

## Migration Plan

Use a versioned Nx migration to append the input to an adopted local
preset default. Leave custom commands and unrecognized declarations
alone. Check the resolved inputs and run the ordinary check after the
upgrade. If the migration skips a custom default, extend it explicitly
and retain its additional inputs. To roll back, restore the prior
package manifests, lock and workspace configuration together.
