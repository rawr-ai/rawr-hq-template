# Ship Greeting with Bun

Build once and move the archive to another machine. This recipe uses
Bun 1.5.0 on macOS arm64, with `tar` and `shasum` for delivery. Running
Greeting needs only Bun. Leave Nx, Node, TypeScript and the checkout on
the build machine.

## Package the command

Start from a clean clone of your [Greeting workspace](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.48.0/apps/habitat/README.md#run-a-first-command)
with its committed lockfile. Run `bun install --frozen-lockfile` and
`bun run ci` at the workspace root. After both pass, use a fresh directory
outside the workspace for the release. Keep the same shell for the review.

```sh
out=$(mktemp -d "${TMPDIR:-/tmp}/greeting.XXXXXXXX") && (
  set -eu
  cd apps/greeting
  bun build dist/src/index.js dist/cli.js --target=bun --splitting \
    --external=typescript --define=__dirname:import.meta.dir --outdir="$out/dist"
  cp package.json "$out/"
  mkdir "$out/bin"
  printf '%s\n' 'import "../dist/src/index.js";' > "$out/bin/run.js"
  cd "$out"
  COPYFILE_DISABLE=1 tar -cf greeting.tar package.json bin/run.js dist
  tar -tvf greeting.tar
  printf '%s/greeting.tar\n' "$out"
)
```

Keep the [Oclif package layout](https://oclif.io/docs/command_discovery_strategies/#bundling).
The launcher finds the app root two levels above `dist/src/index.js`.
The root `package.json` points both `COMMANDS` and `FINALLY_HOOK` at
`dist/cli.js`. Building both entries together with splitting lets the host
and Oclif load the same command class.

These flags are specific to Greeting. It disables automatic transpilation,
so Oclif's optional TypeScript reader can stay external. The define removes
absolute build paths by making CommonJS directory references relative to
the emitted chunk. Oclif's engine check then reads the app's package
metadata, which has no Node engine range. Check the runtime yourself.
Requalify after changing dependencies or adding file reads or plugins.

## Review the archive before approval

Compare the listing with the intended launcher, root package, two entries
and every shared chunk reported by Bun. Reject missing or extra files,
links and unexpected paths. Extract this archive into a clean directory
with no ancestor `node_modules` and try it from outside the app.

```sh
(
  set -eu
  trial=$(mktemp -d "${TMPDIR:-/tmp}/greeting.XXXXXXXX")
  tar -xf "$out/greeting.tar" -C "$trial"
  cd "$out"
  run_greeting_trial() { bun --no-env-file --no-install "$trial/bin/run.js" hello "$@"; }
  export GREETING_LANGUAGE=en
  run_greeting_trial
  run_greeting_trial --help
  if run_greeting_trial --json; then exit 1; else test "$?" = 2; fi
  DEBUG='oclif:@example/greeting-app:hooks:finally' GREETING_LANGUAGE=ro run_greeting_trial
  shasum -a 256 greeting.tar
)
```

Expect `Hello`, usage, a rejected `--json` flag and then `Bună`. Check the
app's `hooks:finally` trace for a start at the extracted `dist/cli.js` and
one `done`. A greeting and the generic hook log can both survive a missing
app hook. Approve the SHA-256 of this exact archive with the revision,
`bun --version` and `uname -sm`. Send that approval independently of the
archive. Keep the approved bytes unchanged.

## Verify and run on the target

Compare the target's runtime and platform with the approval. In a private
directory containing only the delivered `greeting.tar`, set `APPROVED_SHA256`
from the trusted record. Stop on any mismatch. Leave the current release
in place.

```sh
(
  set -eu
  printf '%s  greeting.tar\n' "${APPROVED_SHA256:?}" | shasum -a 256 -c -
  release=$(mktemp -d "${TMPDIR:-/tmp}/greeting.XXXXXXXX")
  tar -xf greeting.tar -C "$release"
  GREETING_LANGUAGE=en bun --no-env-file --no-install "$release/bin/run.js" hello
)
```

The command prints `Hello` and exits. The application owns supervision,
activation, health checks and recovery.

To keep a local process running while commands come and go, follow
[Upgrade Greeting and restore the last working release](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.48.0/docs/product/standalone-greeting.md).
You’ll verify the delivered files and catch a process that starts normally
but gives the wrong answer.
