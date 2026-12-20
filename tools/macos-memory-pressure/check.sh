#!/bin/sh
# Build only temporary binaries. All observations in this check are synthetic.
set -eu
umask 077

cd "$(dirname "$0")"
if [ "$(uname -s)" != Darwin ]; then
  echo "The memory pressure workbench requires macOS and swiftc." >&2
  exit 1
fi

build=$(mktemp -d "${TMPDIR:-/tmp}/habitat-pressure.XXXXXXXX")
trap 'rm -rf "$build"' EXIT
trap 'exit 1' HUP INT TERM

compile() {
  swiftc -j 1 -module-cache-path "$build/modules" Native.swift Observer.swift StateStore.swift "$@"
}

compile main.swift -o "$build/macos-memory-pressure"
compile test/ObserverChecks.swift test/main.swift -o "$build/check"
"$build/check" "$build/macos-memory-pressure" "$build"
