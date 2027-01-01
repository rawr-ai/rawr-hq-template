# Upgrade Greeting and restore the last working release

Try an application upgrade without installing Habitat, Nx or Node on the
target. You’ll start a process that answers requests, run two command hosts
while it serves, then install a version that **starts normally and answers
incorrectly**. Restore the previous release and prove a fresh process answers
from the same external data.

This exercise uses the published Habitat CLI and SDK **0.44.1**, Bun 1.5.0
and macOS arm64. The dependency upgrade starts on **0.44.0**.
On the development machine, install Git and Node 26.15.1.
Bun fetches Nx 24.2.1 in the first step. Use synthetic data in private
directories. The application owns the stop and start sequence. There’s a
service gap during replacement.
The exercise shuts down every child it starts, including the restored copy.

Start both exercises with [the same 0.44.1 scaffold](#prepare-the-application).
Choose which change to test after you copy the lockfile. The application
upgrade changes the greeting. The Habitat upgrade keeps the answer identical,
so you’ll use the running build to tell releases apart.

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
```

For the Habitat upgrade, [continue with the published pair](#upgrade-habitat-without-changing-the-greeting)
now. For the application change, continue here.

```sh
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
Continue with [Build and review](#build-and-review-the-three-releases).

## Upgrade Habitat without changing the greeting

Start just after copying the kit’s lockfile. Use the same scaffold for both
versions. Pin the published CLI and SDK to **0.44.0** for A. Add the four
files in [Add one rule to the service](extend-policy.md#add-one-rule-to-the-service)
for the `no_debug` overlay. Skip the separate copy tool in that guide.

```sh
bun update --recursive --exact @habitat-ai/cli@0.44.0 @habitat-ai/sdk@0.44.0 --lockfile-only
bun install --frozen-lockfile
bunx --no-install habitat resolve --json
bunx --no-install nx generate @habitat-ai/cli:review-policy --dry-run
git diff --cached -- scripts/habitat/required-policy.json
```

Expect only the new local plugin and the overlay on the existing service.
The kit adds typecheck and Effect diagnostics for the plugin, plus the
independent sample check. Review all six owners and eleven required targets
before committing.

```sh
bunx --no-install nx generate @habitat-ai/cli:review-policy
git add -A
git diff --cached --check
git diff --cached -- scripts/habitat/required-policy.json
bun run ci --parallel=1
git commit -m "Run Greeting on Habitat 0.44.0"
git tag greeting-a
```

Upgrade that same checkout to **0.44.1** for B. [Nx plans the change](https://nx.dev/docs/features/automate-updating-dependencies)
with the installed toolchain. For this pair it changes only the root CLI
and produces no `migrations.json`. Review that diff before using
[Bun’s recursive update](https://bun.com/docs/pm/cli/update) for the remaining pins.

```sh
NX_USE_LOCAL=true bunx nx migrate @habitat-ai/cli@0.44.1
git diff
test ! -e migrations.json
bun update --recursive --exact @habitat-ai/cli@0.44.1 @habitat-ai/sdk@0.44.1 --lockfile-only
git diff --stat
cmp "$KIT/greeting.bun.lock" bun.lock
bun install --frozen-lockfile
bun run check --parallel=1
```

Check the two CLI and five SDK pins across six manifests. Only those pins
and the lock should change. If the check reports missing inputs, compare
the affected target with and without the [Nx daemon](../../apps/habitat/README.md#upgrade-the-cli-and-sdk).
Project names alone can agree while the policy inputs differ.

Commit B with `git commit -am "Upgrade Habitat to 0.44.1"` and tag it
with `git tag greeting-b`. Leave the greeting unchanged. For C make only the
`Wrong,` edit from [the release table](#make-the-upgrade-and-the-failed-candidate).
Commit it and run `git tag greeting-c`.

### Test the checks on A and B

After [building the releases](#build-and-review-the-three-releases), try
these changes in `build-a` and `build-b`. Make one change at a time and
restore it before the next. Keep `scripts/habitat/required-policy.json` fixed.

| Change | Command | Expected result |
| --- | --- | --- |
| [Re-export the contract](extend-policy.md#confirm-the-selection-and-run-it) in the service client | `bunx nx run @example/greeting-service:check:policy` | `service_v11_client_lineage` fails |
| Add `console.debug("trace")` to the same file | Same command | `no_debug` fails |
| Move `.habitat/index.json` aside | `bun run check` | Changed overlay |
| Move `plugins/server/local/greeting/habitat.toml` aside | `bun run check` | Missing owner |
| Change the name in `tools/greeting/sample.json` | `bunx nx run greeting-tools:verify:sample` | Nx reports the difference |

Run `bun run check` again after restoring the files. The sample belongs
to Nx and has no Habitat owner.

## Build and review the three releases

From `demo`, build each tag twice in separate clean clones. Stop on the
first failure. Use the committed lock for each tag in both builds. The
native CI command checks the approved graph for six owners, runs the local
targets and builds the app.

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
```

For the application change, run the default rehearsal.

```sh
bun --no-env-file --no-install ops/rehearse.mjs "$PWD" Ada
```

For the Habitat upgrade, run this command instead.

```sh
bun --no-env-file --no-install ops/rehearse.mjs "$PWD" Ada --upgrade-habitat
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
2. B starts after A has stopped and exited. B answers `Bună, Ada! (#2)`
   for the application change or `Bună, Ada (#2)` for the Habitat upgrade.
   Match its reported build to the approved B revision even when the answer
   is identical to A’s.
3. C becomes ready but answers `Wrong, Ada! (#2)`. Only that deliberate
   failure triggers the exercise’s recovery. A timeout or unrelated error
   fails the exercise.
4. The operator verifies B again, stages it in a different directory and
   starts it with a new launch ID. The count restarts at 2. Both hosts run
   again.

With `--upgrade-habitat`, the operator then verifies and restarts the saved
A archive as well. Expect a fifth fresh launch, the original 0.44.0 build
and both command hosts working again. Neither recovery installs packages
or rebuilds the app. Both exercises finish by comparing the original
state and configuration hashes with the files left on the target.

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
