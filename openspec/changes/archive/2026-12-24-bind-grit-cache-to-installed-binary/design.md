## Context

Nx can replay a successful rule without starting Habitat. The existing runtime
input records only the operating system. Losing the native executable inside
an otherwise unchanged installation leaves the dependency version and that
input untouched. The provider's installation check never gets a chance to run.

## Goals / Non-Goals

Make cached Grit results depend on the installed executable. Preserve the
existing owner union and reuse across equivalent installations. Leave
installation, policy selection, task scheduling and failure reporting with
their current owners.

## Decisions

1. Use the [Nx runtime input](https://nx.dev/docs/reference/inputs#runtime-inputs)
   on Grit application and compatibility targets. Reuse the same input object
   so an owner with several Grit rules inherits one input. Structure rules
   retain their current inputs.
2. Run a private entry in the installed CLI. Share the CLI's package resolution,
   target platform and release pins. Check the file type, execute permission
   and byte count before a bounded, streaming SHA-256 read. Emit platform,
   architecture and the matching digest. Paths and modification times would
   invalidate equivalent reinstalls and can miss a same-size replacement.
   The vendor version string also omits the build.
3. Give an inconclusive observation a fresh identity, including when the entry
   itself fails to load. Nx can hash the same output from commands with
   different exit codes. A reusable fallback would let a successful check
   with a missing helper cover a later loss of Grit. Let the actual check run
   and retain provider verification and its repair advice on every miss.

## Risks / Trade-offs

A warm invocation reads one executable per distinct runtime observation.
Measure this cost in a real application. Keep hashing out of graph discovery
and avoid loading the application or running the evaluator from the probe.
A file can change after hashing, as with other task inputs. The key describes
the installation at observation time. It cannot certify a future invocation.

The released CLI and its private entry travel together. Updating the pinned
package activates the input. Reverting to the previous release restores the
older platform-only behavior, so use an uncached check after changing Grit
on that release.
