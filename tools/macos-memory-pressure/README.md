# Check macOS memory pressure recovery

Use this development tool to test what the observer can conclude from a
sequence of macOS pressure signals and VM counters. It records evidence on
disk. It cannot start a responder, change a workload or confirm receipt by
another service.

## Run the offline check

On macOS with the system Swift compiler available, run from the repository root.

```sh
sh tools/macos-memory-pressure/check.sh
```

The check builds two temporary binaries with one compiler job at a time.
It exercises the signal classifier, replays synthetic observations, interrupts
writers on both sides of checkpoint replacement and reads the result through
a new process. It checks that omitting the native time limit fails before
sampling. It removes its temporary directory on exit. No package download,
administrator access, registered service or induced memory pressure is needed.

This is the focused macOS check. The repository's Nx checks enforce the
[router](AGENTS.md). A successful Linux repository check cannot establish
macOS behavior.

## Read a recovery record

The observer opens an episode at the first warning or critical reading.
Repeated warnings keep the same identity. A later critical reading escalates
a warning once. A recovery ends that episode. A later warning starts another.

The candidate samples every 30 seconds in addition to Dispatch events. It
requires at least 60 seconds of sampled normal pressure with valid intervals
no longer than 45 seconds and no increase in swapouts. Missing evidence,
counter resets, a changed page size, a gap, a new swapout or a restart breaks
continuity. A valid normal reading may start a fresh interval. The duration
is a provisional qualification rule. It still needs field measurements.

| Evidence in a recovery receipt | What it covers |
| --- | --- |
| `paging` | The last valid interval, including the pageout and swapout deltas and rates. |
| `recoveryWindowMs` | The elapsed time between the first and last qualifying normal samples. |
| `recoveryPaging` | The local totals and rates over that complete window. Older records can lack these counters. |
| `evidence` and `observationLimits` | The sample, any explicitly requested process footprints and the limits of attribution. |

For example, 30,000 pageouts during the first half of a 60-second recovery
and none during the second half give a final rate of zero and a full-window
average of 500 pages per second. Both figures are correct. Pageouts remain
diagnostic. Occupied swap alone also cannot establish current pressure.
A process footprint identifies an observed process and its size. It does
not prove what caused a pressure event.

Keep the complete interval local. The existing v1 event projection uses
identity, occurrence time, state and severity, plus only `windowMs`,
`swapoutPages` and `pageoutPages` from the latest valid `paging` interval
when present. Sending a whole checkpoint would change that contract.

## Replay and inspect

The [command](main.swift) accepts these arguments when compiled for an
isolated check.

```text
macos-memory-pressure replay STATE_DIR HOST SYNTHETIC_BOOT < frames.json
macos-memory-pressure inspect STATE_DIR
macos-memory-pressure native STATE_DIR HOST --duration SECONDS [--pid PID]...
```

Use a dedicated, private directory under a trusted parent for each source
mode and host. The writer creates the leaf with mode `0700` and takes one
exclusive lock. It owns `observer.json` and `.observer.next` in that directory.
The checkpoint is a private file limited to 64 KiB and retains up to 16
transitions. Check `evictedReceipts` before treating it as a complete history.
A restart on the same boot preserves the active episode. A boot change
clears the active episode and leaves earlier records labeled with their
original boot.

Replay accepts a JSON array of 1–128 frames within 128 KiB. Start with a
`startup_snapshot` and supply an unused `synthetic-` episode ID whenever
a frame opens an episode. Dispatch frames must include a recognized signal.
The reported pressure must be at least as severe as that signal. On the
same boot, the first monotonic timestamp cannot precede the latest saved
startup or transition. The [process tests](test/main.swift) build complete
examples. The crash controls are for replay only. Retrying the same warning
can reproduce an uncommitted observation. A transient signal lost before
commit may never recur.

Native observation is a separate foreground qualification. It requires an
explicit duration of 1–3,600 seconds. The observer reads its own footprint
and accepts at most three additional process IDs. Without a stable boot
identity it reports a bounded sample without writing episode state. Keep
native reports private. Synthetic checks cannot qualify an actual Dispatch
transition, host overhead during an incident, installation, rollback or
[durable delivery](../../docs/projects/habitat-runtime-realignment/OBSERVABILITY.md#an-episode-a-responder-and-a-later-inquiry).
