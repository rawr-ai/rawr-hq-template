# Ship one Calendar process without its sibling

The peer prints a preview. The writer prepares a draft. Each calls the same
service, but the peer must never ship the writer's implementation or data.
A selector controls which plugin starts. Bun controls which code ships.

## Try the example

Copy this directory outside any workspace. From the copy, use Bun 1.5.0
to build both processes. Here `B` stands for an immutable build ID. Use
your release system's ID in both commands and a fresh output directory for
each build. Keep the lockfile to repeat the install.

```sh
bun add --exact --ignore-scripts @habitat-ai/sdk@0.38.1 @orpc/contract@2.0.0-beta.54 @orpc/server@2.0.0-beta.54 effect@4.2.2
bun --no-env-file --no-install build.ts dist B
bun --no-env-file --no-install verify.ts
```

Neither process needs Inngest or the Habitat CLI. After the checks pass,
review `dist/peer.json` for the peer. It names the release, entry, Bun
version, OS and architecture, and gives the SHA-256 of each script and
`schedule.txt`. The inspector compares the schedule with
[`assets/peer.txt`](assets/peer.txt) byte for byte. It checks source maps
before the build removes them. Treat any retained maps as source code.

## Verify the peer before launch

Approve the record from the trusted build. Deliver it and
[`check-release.ts`](check-release.ts) through a trusted channel independent
of the staged files. Never regenerate approval from what arrived. These
commands simulate the two transfers to a fresh directory on the same host.

```sh
host=$(mktemp -d)
cp check-release.ts dist/peer.json "$host/"
cp -R dist/peer "$host/staged"
chmod -R a-w "$host/staged"
cd "$host"
bun --no-env-file --no-install check-release.ts peer.json staged B server.js &&
  bun --no-env-file --no-install ./staged/server.js
```

The checker takes the approved record, staged directory, expected release
and expected entry. Take the ID and entry from the approved release decision.
Run the checker from a trusted working directory with stock Bun.
Keep staging read-only and unchanged from the start of verification through
launch. The checker reads files as data and rejects extra paths, missing
files, changed bytes, links and directories. It never loads the candidate.
A successful launch prints

```text
acquire-aurora-21a5
preview-aurora-21a5 provider-aurora-21a5 dependency-aurora-21a5 ASSET-AURORA-21A5
```

On refusal, leave release A in place. For a writer target use the separate
`writer.json`, `writer/` and `dev.js`. The example ends with a one-shot
service call. Your deployment system owns approval authenticity, supervised
activation, health checks and rollback.

## Keep one source of membership

| Question | Source |
| --- | --- |
| What belongs to Calendar? | The [app](app/calendar.app.ts) combines [both membership lists](app/runtime/members.ts). |
| Which instance starts? | The [process catalog](app/runtime/processes.ts) selects by plugin ID and instance. |
| Which provider supplies data? | [server.ts](app/server.ts) and [dev.ts](app/dev.ts) choose different [profiles](app/runtime/profiles). |
| Which code ships? | The [build](build.ts) selects one membership file using the entrypoint's process ID. |

Each entrypoint exports its cold declaration. The main guard keeps startup
out of the build. Keep shared code independent of both implementations.

1. Derive **every entrypoint against the complete app**. Checking the peer
   alone can miss a duplicate writer. Confirm each selected member is the
   exact object in its process's file. A replacement with the same name can
   produce the same plan and run a different handler.
2. Give [Bun.build](https://bun.com/reference/globals/bun/BuildConfig/files)
   the absolute path to `app/runtime/members.ts` in `files`. Replace its
   contents in memory with a re-export of one process's members. A relative
   key can silently miss the module. The source on disk stays intact.
3. Check the actual output before shipping. [The inspector](inspect.ts)
   compares input contributions and reads every emitted file, including lazy
   chunks, maps and copied data. It scans JavaScript for surviving imports
   because an external dynamic import can escape the
   [metafile](https://bun.com/docs/bundler#metafile).

Using `runtime/<process-id>.ts` is a convention in this app. Move an
implementation by changing what that file exports. Leave the process and
profile alone. The inspector's filenames and unique markers belong to this
example. Choose evidence specific to your dependencies and assets.

### When several launchers use the server role

Both processes already have the server role. One `server.ts` can call
`defineEntrypoint` in a cold helper. Put each invocation in a separate
`src/start-<process-id>.ts` file that imports its profile, exports the
returned entrypoint and guards startup with `import.meta.main`. Import
those objects in the build and point Bun at their actual launch files.
Habitat checks the role file. It does not discover launch files under `src`.
With `root: appRoot`, use `naming: { entry: "[name].[ext]" }` for flat
output, or copy the asset beside the nested executable.

## What the tests establish

[verify.ts](verify.ts) builds both directions with and without splitting and
checks an unminified build. It runs the outputs outside the source tree with
automatic installs disabled. It compares the selected graph and portable
artifact with the full app's result. Selecting the missing instance fails
before a provider starts. Eight deliberately faulty variants on each side
still launch, including one with a workflow middleware marker. The
inspection must reject each for the intended reason.

The target rehearsal stages B beside a verified A whose handler prints
`previous-aurora-21a5` instead of `preview-aurora-21a5`. It tries a missing
schedule even with a regenerated inventory, a symlink, changed data and
code, an unused writer executable, and mismatched release, entry and host
settings. After each refusal it verifies and calls A again. Only a verified
B gets the final preview call.

Public instance names may still appear in the catalog. They confer no right
to invoke a service. Enforce caller permissions in the application and
service. Check computed imports, native libraries and downloads separately
if your app uses them.

## When to use a separate package

A workflow dispatcher holds a reference to the exact worker in its app.
Removing it or substituting a copy breaks that contract. When the API may
ship the worker's code, retain the real member. When it must exclude those
bytes, build an independent app and use an explicit contract across the
boundary. A process selector cannot remove a required import.
