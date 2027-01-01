# Upgrade Greeting and restore the last working release

Try an application upgrade without installing Habitat, Nx or Node on the
target. You’ll start a process that answers requests, run two command hosts
while it serves, then install a version that **starts normally and answers
incorrectly**. Restore the previous release and prove a fresh process answers
from the same external data.

This exercise uses the published Habitat CLI and SDK **0.44.1**, Bun 1.5.0
and macOS arm64. On the development machine, install Git and Node 26.15.1.
Bun fetches Nx 24.2.1 in the first step. Use synthetic data in private
directories. The application owns the stop and start sequence. There’s a
service gap during replacement.
The exercise shuts down every child it starts, including the restored copy.

## Prepare the application

Get the [example files](../../apps/habitat/test/fixtures/standalone-greeting)
from the same revision as this guide. Review them and put them in a directory
outside your application. Set `KIT` to its absolute path. Keep this copy under
your control. The application archive must never supply the verifier.

Use an empty directory outside any workspace. This example uses the name
`demo` because the frozen lock includes the workspace name. The preset installs
dependencies. Review [Grit’s project installation](../../apps/habitat/README.md#run-policy-checks-offline)
before running the initializer.

```sh
umask 077
work=$PWD
bunx --package @nx/workspace@24.2.1 nx new \
  --nxWorkspaceRoot="$work" --name=demo --preset=@habitat-ai/cli@0.44.1 \
  --packageManager=bun --nxCloud=skip --interactive=false --aiAgents=none \
  --skipGitHubPush=true
cd demo
git init
bunx --no-install nx generate @habitat-ai/cli:init --no-interactive
bunx --no-install nx generate @habitat-ai/cli:example --no-interactive
git add -A
git commit -m "Generate Greeting"
```

Inspect `greeting.patch`. The existing service and command topic stay intact.
The application selects three processes. Each uses the same profile and
dictionary provider. The provider reads the external name once per acquisition.

| Program | What it owns |
| --- | --- |
| `bin/run.js` | Oclif command discovery, parsing and the application’s final hook |
| `plain.js` | A minimal argument parser and invocation of the mounted command |
| `local.js` | A private pipe with one request at a time. The `server/local` plugin opens a fresh invocation on each wake. |

The local plugin names its service map with `ServiceUse<typeof greetingService>`.
That keeps the emitted declaration tied to the public service handle. An
inferred export here can refer to a dependency available only to the service.

```sh
git apply --check "$KIT/greeting.patch"
git apply --index "$KIT/greeting.patch"
cp "$KIT/greeting.bun.lock" bun.lock
bun install --frozen-lockfile
bunx --no-install nx show projects
bunx --no-install nx show project greeting-tools --json
bunx --no-install habitat resolve --json
git diff --cached -- scripts/habitat/required-policy.json
bunx --no-install nx generate @habitat-ai/cli:review-policy --dry-run
```

Review the three additional targets. The new local plugin needs typecheck and
Effect diagnostics. The sample comparison (`greeting-tools:verify:sample`)
belongs to Nx and contributes no Habitat owner. The preview should add only
`@example/greeting-local` at `plugins/server/local/greeting` using `plugin@2`.
Check the selection before approving it. Stop if an existing owner disappears.

```sh
bunx --no-install nx generate @habitat-ai/cli:review-policy
git diff -- scripts/habitat/required-policy.json
git add bun.lock scripts/habitat/required-policy.json
git diff --cached --check
git commit -m "Run Greeting as a command and a local process"
git tag greeting-a
```

## Make the upgrade and the failed candidate

In `resources/words/providers/dictionary/index.ts`, change just the line that
constructs `message` in `say()`. Retain the counter on the next line.

| Release | Line | Decision |
| --- | --- | --- |
| A | ``const message = `${greeting}, ${name}`;`` | Original |
| B | ``const message = `${greeting}, ${name}!`;`` | Add punctuation |
| C | ``const message = `Wrong, ${name}!`;`` | Simulate a regression |

After editing B, run `git commit -am "Add punctuation"` and `git tag greeting-b`.
Then edit C, run `git commit -am "Simulate a wrong greeting"` and
`git tag greeting-c`. Check that each diff contains only that one change.

## Build and review the three releases

From `demo`, build each tag twice in separate clean clones. Stop on the
first failure. Use the same lock in every clone. The native CI command checks
the approved graph for six owners, runs the local targets and builds the app.

```sh
(
  set -eu
  for id in a b c; do
    for out in "$id" "$id-repeat"; do
      git clone --no-local --branch "greeting-$id" . "$work/build-$out"
      (
        cd "$work/build-$out"
        bun install --frozen-lockfile
        bun run ci --parallel=1
        bun --no-env-file --no-install "$KIT/pack.mjs" "$work/$out"
      )
    done
    git diff --no-index -I '^  "archive":' \
      "$work/$id/review.json" "$work/$id-repeat/review.json"
  done
)
```

[pack.mjs](../../apps/habitat/test/fixtures/standalone-greeting/pack.mjs)
uses [Bun’s build outputs](https://bun.com/docs/bundler) to collect every chunk.
It builds the Oclif entry and discovery module together so they share one
command class. It bundles the other processes separately. The directory
definition and external compiler follow the [command packaging recipe](../../apps/habitat/README.md#package-the-command).
Recheck these choices when changing dependencies or adding file reads.

Each output directory contains `greeting.tar` and a proposed `review.json`.
The tar contains the program files only.
Match the build to `git rev-parse greeting-a` for A and the corresponding
tag for B and C. Review the target, launcher, package, two Oclif entries,
four shared chunks, `plain.js` and `local.js`. The comparison checks every
file name and hash. It skips only the archive digest because tar timestamps
can differ.
Approve the digest of the **exact tar you intend to deliver**. Protect the
approved record separately. A matching digest sent by the same untrusted
party as the archive establishes nothing about approval.

## Run the exercise on the target

Use a fresh private directory with no ancestor workspace or `node_modules`.
Put the three reviewed operator files from the kit in `ops/` (`stage.mjs`,
`probe.mjs` and `rehearse.mjs`). Keep them separate from the application.
Deliver the three archives to `received/A.tar`, `received/B.tar` and
`received/C.tar`. Supply their independently approved records through a
trusted channel as `approved/A.json`, `approved/B.json` and `approved/C.json`.
For a local rehearsal, set `target` to a new private directory outside your
build roots. After approving the records, copy the files as follows.

```sh
(
  set -eu
  cd "$target"
  mkdir ops received approved
  cp "$KIT/stage.mjs" "$KIT/probe.mjs" "$KIT/rehearse.mjs" ops/
  for id in a b c; do
    key=$(printf '%s' "$id" | tr 'abc' 'ABC')
    cp "$work/$id/review.json" "approved/$key.json"
    cp "$work/$id/greeting.tar" "received/$key.tar"
  done
)
cd "$target"
```

From the target directory, choose a name you know independently of the child.
Keep configuration and versioned data outside every release.

```sh
printf '%s\n' '{"language":"ro"}' > config.json
printf '%s\n' '{"version":1,"name":"Ada"}' > state.json
chmod 400 config.json state.json
bun --no-env-file --no-install ops/rehearse.mjs "$PWD" Ada
```

The operator checks the target and the approved archive digest. It uses
[Bun.Archive](https://bun.com/reference/bun/Archive) to verify all ten
files in memory before writing a fresh directory. It starts Bun directly
and owns the child’s pipe.
Only a new request ID goes over the pipe. Check the release, process ID,
unique launch ID, language and returned greeting together. The initial
service call consumes number 1. The first request must return number 2.

1. A answers `Bună, Ada (#2)`. Both hosts exit 0 on success, 2 on invalid
   input before acquisition and 1 on an induced provider failure with release.
   A keeps answering after each command and after a rejected delivery.
2. B starts after A has stopped and exited. B answers `Bună, Ada! (#2)`.
3. C becomes ready but answers `Wrong, Ada! (#2)`. Only that deliberate
   failure triggers the exercise’s recovery. A timeout or unrelated error
   fails the exercise.
4. The operator verifies B again, stages it in a different directory and
   starts it with a new launch ID. The count restarts at 2. Both hosts run
   again and the operator compares the original state and configuration hashes.

## Diagnose a failed switch

* **Verification failed.** On a live target, keep the current process.
  This exercise checks one more answer from it, then shuts it down and
  exits with the verification error. Check Bun, platform, architecture
  and the approved tar and member digests. Obtain a matching delivery
  instead of updating the approval to fit the download.
* **No fresh answer.** Check the state format, language, child exit,
  release and launch IDs. A ready line alone cannot establish application
  health. Stop the failed child and await exit before replacing it.
* **Shutdown is late.** Check the provider release, the settled finalization
  result, the stopped line and process exit. A deadline only reports delay.
  The example stops an idle child by EOF or SIGTERM. It makes no claim
  about draining work in progress.
* **State changed format.** The provider refuses version 2 before readiness.
  Restore an older release only if it can read the current data. For an
  irreversible migration, plan and verify data recovery or a forward repair
  before deploying. Replacing the program cannot reverse a data migration.
