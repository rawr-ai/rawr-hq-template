import { expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import {
  MAX_CODEX_SKILL_OBSERVATION_BYTES,
  MAX_CURRENT_MAIN_RECORD_BYTES,
  MAX_RELEASE_INPUT_ENVELOPE_BYTES,
  SSH_SYNC_APPLY_PREFLIGHT_FLAG,
  SSH_SYNC_REQUIRE_READ_ONLY_CODEX_FLAG,
  SSH_SYNC_STDIN_FLAG,
} from "@habitat-ai/agent-plugin-lifecycle-service/client";
import { Effect } from "effect";
import { checkCommand } from "../src/commands/check.js";
import { syncCommand } from "../src/commands/sync.js";
import { readCodexSkillObservation, readReleaseInput } from "../src/flags.js";
import {
  locator,
  locatorArgv,
  parse,
  program,
  recordingBoundary,
  targetArgv,
  targets,
} from "./support/fixture.js";

async function* chunks(...values: unknown[]) {
  yield* values;
}
const encode = (text: string) => new TextEncoder().encode(text);

test("envelope bytes retain whitespace, chunk boundaries and caller-owned buffers", async () => {
  const first = encode(' \n{"body":');
  const second = encode('{},"releaseInputDigest":"untrusted"}\n ');
  const expected = new Uint8Array([...first, ...second]);
  const input = await readReleaseInput(chunks(first, second), false);
  first.fill(0);
  second.fill(0);
  expect(input.kind).toBe("validate-envelope");
  if (input.kind !== "validate-envelope") throw new Error("Expected exact byte request");
  expect(input.bytes).toEqual(expected);
});

test("invalid UTF-8 and JSON remain domain byte-validation requests", async () => {
  for (const bytes of [Uint8Array.from([0x20, 0xff, 0x0a]), encode(" { broken json \n")]) {
    const input = await readReleaseInput(chunks(bytes), false);
    expect(input).toEqual({ kind: "validate-envelope", bytes });
  }
});

test("syntactic bodies keep service-owned domain validation, not a private codec", async () => {
  for (const body of [{ schemaVersion: 99 }, null, ["not", "a", "body"]]) {
    expect(await readReleaseInput(chunks(encode(JSON.stringify(body))), false)).toEqual({
      kind: "encode-body",
      body,
    });
  }
  for (const body of [{ body: null }, { releaseInputDigest: "invalid" }]) {
    const bytes = encode(JSON.stringify(body));
    expect(await readReleaseInput(chunks(bytes), false)).toEqual({
      kind: "validate-envelope",
      bytes,
    });
  }
});

test("each raw read is invocation-local and never consumes a prior cached value", async () => {
  const first = await readReleaseInput(chunks(encode('{"first":true}')), false);
  const second = await readReleaseInput(chunks(encode('{"second":true}')), false);
  expect(first).toEqual({ kind: "encode-body", body: { first: true } });
  expect(second).toEqual({ kind: "encode-body", body: { second: true } });
});

test("TTY, empty, non-byte and oversized transport refuse before service dispatch", async () => {
  await expect(readReleaseInput(chunks(), true)).rejects.toThrow("piped stdin");
  await expect(readReleaseInput(chunks(), false)).rejects.toThrow("nonempty stdin");
  await expect(readReleaseInput(chunks("already decoded"), false)).rejects.toThrow(
    "must contain bytes"
  );
  let closed = false;
  let reachedTail = false;
  const input = (async function* () {
    try {
      yield Uint8Array.of(1);
      yield new Uint8Array(MAX_RELEASE_INPUT_ENVELOPE_BYTES);
      reachedTail = true;
    } finally {
      closed = true;
    }
  })();
  await expect(readReleaseInput(input, false)).rejects.toThrow("protocol byte limit");
  expect(closed).toBe(true);
  expect(reachedTail).toBe(false);
});

test("current-main raw JSON is byte-bounded but content failures stay with governance", async () => {
  const text = "  not JSON\n";
  const parsed = await parse(checkCommand, [
    "--mode",
    "current-main-record",
    "--current-main-record-json",
    text,
  ]);
  expect(parsed.flags["current-main-record-json"]).toEqual({
    kind: "validate-record",
    bytes: encode(text),
  });
  await expect(
    parse(checkCommand, ["--mode", "current-main-record", "--current-main-record-json", ""])
  ).rejects.toThrow("nonempty");
  const multibyte = "\u00e9".repeat(MAX_CURRENT_MAIN_RECORD_BYTES / 2 + 1);
  expect(multibyte.length).toBeLessThan(MAX_CURRENT_MAIN_RECORD_BYTES);
  await expect(
    parse(checkCommand, ["--mode", "current-main-record", "--current-main-record-json", multibyte])
  ).rejects.toThrow("protocol byte limit");
});

async function nativeStdin(
  bytes: Uint8Array | undefined,
  script: string,
  argv: readonly string[],
  env?: NodeJS.ProcessEnv,
  keepOpen = false
) {
  const child = spawn(
    process.execPath,
    [fileURLToPath(new URL(script, import.meta.url)), ...argv],
    { stdio: ["pipe", "pipe", "pipe"], env }
  );
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
  child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
  child.stdin.on("error", () => undefined);
  const closed = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill("SIGKILL");
  }, 5_000);
  if (bytes !== undefined) {
    if (keepOpen) child.stdin.write(bytes);
    else child.stdin.end(bytes);
  }
  try {
    const code = await closed;
    if (timedOut) throw new Error("Native stdin parser did not settle");
    return {
      code,
      stdout: Buffer.concat(stdout).toString("utf8"),
      stderr: Buffer.concat(stderr).toString("utf8"),
    };
  } finally {
    clearTimeout(timer);
  }
}

test("actual native mode parser reads piped bytes rather than Oclif trimming or cache", async () => {
  const read = (bytes: Uint8Array) =>
    nativeStdin(bytes, "./support/parse-stdin.ts", ["--mode", "release-input-record"]);
  for (const bytes of [
    encode(' \n{"body":{},"releaseInputDigest":"untrusted"}\n '),
    Uint8Array.from([0xff, 0x0a]),
  ]) {
    const child = await read(bytes);
    expect(child.code).toBe(0);
    expect(child.stderr).toBe("");
    expect(JSON.parse(child.stdout)).toEqual({
      input: { kind: "validate-envelope", bytes: Array.from(bytes) },
      cacheUnchanged: true,
    });
  }
  const body = await read(encode('{"unknownDomainField":true}'));
  expect(body.code).toBe(0);
  expect(JSON.parse(body.stdout)).toEqual({
    input: { kind: "encode-body", body: { unknownDomainField: true } },
    cacheUnchanged: true,
  });
  const empty = await read(new Uint8Array());
  expect(empty.code).toBe(2);
  expect(empty.stderr).toContain("nonempty stdin");
  expect(empty.stdout).toBe("");
}, 15_000);

const observationFlag = "--codex-skills-observation-stdin";
const syncArgv = ["--channel", "current-main", ...locatorArgv, ...targetArgv];
const observation = {
  source: "codex.skills/list",
  forceReload: true,
  host: "test-host",
  userHome: "/homes",
  codexHome: "/homes/codex",
  cwd: "/content",
  codexVersion: "codex-cli 0.147.0",
  observedAtMs: 1_800_000_000_000,
  result: {
    data: [
      {
        cwd: "/content",
        skills: [
          {
            name: "sample",
            path: "/homes/.agents/skills/sample/SKILL.md",
            scope: "user",
            enabled: true,
            description: "Exemple accentué",
          },
        ],
        errors: [],
      },
    ],
  },
};

const syncStdin = (bytes: Uint8Array | undefined, flags: string[]) =>
  nativeStdin(bytes, "./support/sync-stdin.ts", [...syncArgv, ...flags]);

test("native sync requires --dry-run for the Codex observation flag", async () => {
  await expect(parse(syncCommand, [...syncArgv, observationFlag])).rejects.toThrow("--dry-run");
  await expect(
    parse(syncCommand, [...syncArgv, "--dry-run=false", observationFlag])
  ).rejects.toThrow();
});

test("native sync projects a piped Codex observation at the byte limit into one dry-run request", async () => {
  const json = JSON.stringify(observation);
  const bytes = encode(
    json.padEnd(json.length + MAX_CODEX_SKILL_OBSERVATION_BYTES - encode(json).byteLength, " ")
  );
  expect(bytes.byteLength).toBe(MAX_CODEX_SKILL_OBSERVATION_BYTES);
  const child = await syncStdin(bytes, ["--dry-run", observationFlag]);
  expect(child.code).toBe(0);
  expect(child.stderr).toBe("");
  expect(JSON.parse(child.stdout)).toEqual({
    calls: [
      {
        operation: "providers.sync",
        input: {
          channel: "current-main",
          locator,
          targets,
          dryRun: true,
          codexSkillObservation: observation,
        },
      },
    ],
    cacheUnchanged: true,
  });
});

test("a public selection pin leaves protection enabled even when apply preparation is available", async () => {
  const pin = `sp1_${"a".repeat(64)}`;
  const argv = [...syncArgv, "--dry-run", "--selection-pin", pin];
  const guard = `--${SSH_SYNC_REQUIRE_READ_ONLY_CODEX_FLAG}`;
  const legacy = "HABITAT_AGENT_PLUGIN_SYNC_APPLY_PREFLIGHT";
  const env = { ...process.env, [legacy]: "1" };
  for (const [flags, environment] of [
    [argv, { ...env, [legacy]: undefined }],
    [argv, env],
    [[...argv, guard], env],
  ] as const) {
    const child = await nativeStdin(undefined, "./support/sync-stdin.ts", flags, environment);
    expect(child.code, child.stderr).toBe(0);
    const input = JSON.parse(child.stdout).calls[0].input;
    expect(input).toMatchObject({ dryRun: true, expectedSelectionPin: pin });
    expect(input.applyPreflight).toBeUndefined();
  }
  const prepare = `--${SSH_SYNC_APPLY_PREFLIGHT_FLAG}`;
  const pinned = [...syncArgv, "--selection-pin", pin, prepare];
  for (const flags of [
    [...syncArgv, prepare],
    [...pinned, "--dry-run"],
    [...pinned, observationFlag],
  ]) {
    const refused = await nativeStdin(undefined, "./support/sync-stdin.ts", flags, env);
    expect(refused.code).toBe(2);
  }
  const prepared = await nativeStdin(undefined, "./support/sync-stdin.ts", pinned, env);
  expect(prepared.code, prepared.stderr).toBe(0);
  const request = JSON.parse(prepared.stdout).calls[0].input;
  expect(request).toMatchObject({ expectedSelectionPin: pin, applyPreflight: true });
  expect(request).not.toHaveProperty("dryRun");
}, 15_000);

test("native sync finishes with stdin still open unless the Codex observation flag is set", async () => {
  const child = await syncStdin(undefined, ["--dry-run"]);
  expect(child.code).toBe(0);
  expect(JSON.parse(child.stdout)).toEqual({
    calls: [
      {
        operation: "providers.sync",
        input: { channel: "current-main", locator, targets, dryRun: true },
      },
    ],
    cacheUnchanged: true,
  });
});

test("SSH sync uses an open one-byte stdin handshake in each remote sync mode", async () => {
  const pin = `sp1_${"a".repeat(64)}`;
  const argv = [...syncArgv, "--selection-pin", pin, `--${SSH_SYNC_STDIN_FLAG}`];
  for (const [mode, input] of [
    [[], {}],
    [["--dry-run"], { dryRun: true }],
    [[`--${SSH_SYNC_APPLY_PREFLIGHT_FLAG}`], { applyPreflight: true }],
  ] as const) {
    const child = await nativeStdin(
      Uint8Array.of(1),
      "./support/sync-stdin.ts",
      [...argv, ...mode],
      undefined,
      true
    );
    expect(child.code, child.stderr).toBe(0);
    expect(child.stderr).toBe("");
    expect(JSON.parse(child.stdout)).toEqual({
      calls: [
        {
          operation: "providers.sync",
          input: { channel: "current-main", locator, targets, expectedSelectionPin: pin, ...input },
        },
      ],
      cacheUnchanged: true,
    });
  }
}, 15_000);

test("SSH sync refuses a missing, malformed, or already closed handshake before dispatch", async () => {
  const argv = [
    ...syncArgv,
    "--selection-pin",
    `sp1_${"a".repeat(64)}`,
    `--${SSH_SYNC_STDIN_FLAG}`,
  ];
  for (const bytes of [
    new Uint8Array(),
    Uint8Array.of(1),
    Uint8Array.of(49),
    Uint8Array.of(1, 1),
  ]) {
    const child = await nativeStdin(bytes, "./support/sync-stdin.ts", argv);
    expect(child.code, child.stderr).toBe(1);
    expect(child.stdout).toBe("");
    expect(child.stderr).toMatch(/SSH sync stdin/);
  }
}, 15_000);

test("native sync rejects invalid piped observations without reporting their contents", async () => {
  const sentinel = "fixture-stdin-content";
  for (const [bytes, message] of [
    [new Uint8Array(), "requires nonempty stdin"],
    [new Uint8Array(MAX_CODEX_SKILL_OBSERVATION_BYTES + 1), "exceeds the protocol byte limit"],
    [Uint8Array.of(0xff), "requires valid UTF-8 JSON"],
    [encode(sentinel), "requires valid UTF-8 JSON"],
    [
      encode(JSON.stringify({ source: sentinel })),
      "requires a valid Codex skills/list observation",
    ],
  ] as const) {
    const child = await syncStdin(bytes, ["--dry-run", observationFlag]);
    expect(child.code).toBe(1);
    expect(child.stdout).toBe("");
    expect(child.stderr.replace(/\s+/g, " ").split(message)).toHaveLength(2);
    expect(child.stderr).not.toContain("Caused by:");
    expect(child.stderr).not.toContain(sentinel);
  }
}, 15_000);

test.each(["EIO", "EPIPE"])(
  "native sync retains the %s stdin failure before dispatch",
  async (code) => {
    const parsed = await parse(syncCommand, [...syncArgv, "--dry-run", observationFlag]);
    const original = Object.assign(new Error("stdin read failed"), { code, syscall: "read" });
    const stdin = new Readable({
      read() {
        this.destroy(original);
      },
    });
    const originalStdin = Object.getOwnPropertyDescriptor(process, "stdin");
    if (originalStdin === undefined) throw new Error("Expected process stdin.");
    const recording = recordingBoundary();

    Object.defineProperty(process, "stdin", { configurable: true, value: stdin });
    try {
      const outcome = await Effect.runPromise(
        Effect.result(program(syncCommand, parsed, recording))
      );
      if (outcome._tag !== "Failure" || !(outcome.failure instanceof Error)) {
        throw new Error("Expected the command to fail with an error.");
      }
      expect(outcome.failure.message).toBe(original.message);
      expect(outcome.failure).toHaveProperty("code", code);
      expect(outcome.failure).toHaveProperty("original", original);
      expect(outcome.failure.cause).toBeUndefined();
      expect(recording.invocations).toEqual([]);
      expect(recording.calls).toEqual([]);
    } finally {
      Object.defineProperty(process, "stdin", originalStdin);
      stdin.destroy();
    }
  }
);

test("Codex observation stdin requires piped bytes", async () => {
  await expect(readCodexSkillObservation(chunks(), true)).rejects.toThrow("requires piped stdin");
  await expect(readCodexSkillObservation(chunks("{}"), false)).rejects.toThrow(
    "must contain bytes"
  );
});
