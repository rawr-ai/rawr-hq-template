import { expect, test } from "bun:test";
import {
  SSH_SYNC_APPLY_PREFLIGHT_FLAG,
  SSH_SYNC_CODEX_DISABLED_PRESERVATION_FLAG,
  SSH_SYNC_REQUIRE_READ_ONLY_CODEX_FLAG,
  SSH_SYNC_STDIN_FLAG,
  serviceRuntimeExport,
} from "@habitat-ai/agent-plugin-lifecycle-service/client";
import { readOclifCommandSource } from "@habitat-ai/sdk/plugins/cli/oclif";
import { Effect } from "effect";
import { checkCommand } from "../src/commands/check.js";
import { listCommand } from "../src/commands/list.js";
import { packageCommand } from "../src/commands/package.js";
import { statusCommand } from "../src/commands/status.js";
import { syncCommand } from "../src/commands/sync.js";
import { testCommand } from "../src/commands/test.js";
import { vendorsUpdateCommand } from "../src/commands/vendors/update.js";
import { readReleaseInput } from "../src/flags.js";
import { plugin } from "../src/index.js";
import { services } from "../src/services.js";
import {
  clean,
  cleanArgv,
  commands,
  currentMainBody,
  locator,
  locatorArgv,
  parse,
  program,
  recordingBoundary,
  staged,
  stagedArgv,
  targetArgv,
  targets,
} from "./support/fixture.js";

test("cold topic exposes exactly seven commands sharing one managed lifecycle use", () => {
  expect(plugin.commands).toEqual(commands);
  expect(plugin.commands.map((command) => command.id)).toEqual([
    "agent:plugins:check",
    "agent:plugins:list",
    "agent:plugins:package",
    "agent:plugins:status",
    "agent:plugins:sync",
    "agent:plugins:test",
    "agent:plugins:vendors:update",
  ]);
  expect(plugin.services.lifecycle).toBe(services.lifecycle);
  expect(Object.keys(plugin.services)).toEqual(["lifecycle"]);
  expect(plugin.resourceRequirements).toEqual([]);
  expect(services.lifecycle.serviceId).toBe(serviceRuntimeExport.serviceId);
});

const currentMainText = `${JSON.stringify(currentMainBody, null, 2)}\n`;
const transitionCommits = {
  eventBaseCommit: "a".repeat(40),
  currentMainCommit: "a".repeat(40),
  testedCommit: "b".repeat(40),
};
const transitionArgv = [
  "--mode",
  "current-main-transition",
  ...locatorArgv,
  "--event-base-commit",
  transitionCommits.eventBaseCommit,
  "--tested-commit",
  transitionCommits.testedCommit,
  "--current-main-commit",
  transitionCommits.currentMainCommit,
];
const prHeadCommit = "c".repeat(40);
const cases = [
  {
    name: "release targeted",
    command: checkCommand,
    argv: ["--mode", "release", ...cleanArgv, "--plugin", "example"],
    operation: "releases.check",
    input: { contentWorkspace: clean, mode: { kind: "targeted", pluginId: "example" } },
  },
  {
    name: "release complete set",
    command: checkCommand,
    argv: ["--mode", "release", ...cleanArgv, "--complete-set"],
    operation: "releases.check",
    input: { contentWorkspace: clean, mode: { kind: "complete-set" } },
  },
  {
    name: "staged repository",
    command: checkCommand,
    argv: ["--mode", "repository-staged", ...stagedArgv],
    operation: "releases.checkRepository",
    input: { kind: "staged", contentWorkspace: staged },
  },
  {
    name: "clean repository",
    command: checkCommand,
    argv: ["--mode", "repository-clean", ...cleanArgv],
    operation: "releases.checkRepository",
    input: { kind: "clean", contentWorkspace: clean },
  },
  {
    name: "release refresh",
    command: checkCommand,
    argv: [
      "--mode",
      "release-input-refresh",
      ...stagedArgv,
      "--member",
      "beta",
      "--member",
      "alpha",
    ],
    operation: "releases.refreshReleaseInput",
    input: { contentWorkspace: staged, memberIds: ["beta", "alpha"] },
  },
  {
    name: "current-main encode body",
    command: checkCommand,
    argv: [
      "--mode",
      "current-main-record",
      "--current-main-body-json",
      JSON.stringify(currentMainBody),
    ],
    operation: "governance.currentMainRecord",
    input: { kind: "encode-body", body: currentMainBody },
  },
  {
    name: "current-main exact record bytes",
    command: checkCommand,
    argv: ["--mode", "current-main-record", "--current-main-record-json", currentMainText],
    operation: "governance.currentMainRecord",
    input: { kind: "validate-record", bytes: new TextEncoder().encode(currentMainText) },
  },
  {
    name: "current-main selection",
    command: checkCommand,
    argv: ["--mode", "current-main-selection", ...locatorArgv],
    operation: "governance.currentMainSelection",
    input: { locator },
  },
  {
    name: "current-main pull request transition",
    command: checkCommand,
    argv: [...transitionArgv, "--event", "pull_request", "--pr-head-commit", prHeadCommit],
    operation: "governance.currentMainTransition",
    input: { locator, event: { kind: "pull_request", ...transitionCommits, prHeadCommit } },
  },
  {
    name: "current-main merge group transition",
    command: checkCommand,
    argv: [...transitionArgv, "--event", "merge_group"],
    operation: "governance.currentMainTransition",
    input: { locator, event: { kind: "merge_group", ...transitionCommits } },
  },
  {
    name: "package targeted",
    command: packageCommand,
    argv: [
      ...cleanArgv,
      "--plugin",
      "example",
      "--format",
      "cowork-v1",
      "--output",
      "/out/plugin.zip",
    ],
    operation: "packaging.package",
    input: {
      contentWorkspace: clean,
      mode: { kind: "targeted", pluginId: "example" },
      format: "cowork-v1",
      outputPath: "/out/plugin.zip",
    },
  },
  {
    name: "package complete set",
    command: packageCommand,
    argv: [...cleanArgv, "--complete-set", "--format", "cowork-v1", "--output", "/out/plugins"],
    operation: "packaging.package",
    input: {
      contentWorkspace: clean,
      mode: { kind: "complete-set" },
      format: "cowork-v1",
      outputPath: "/out/plugins",
    },
  },
  {
    name: "local registrations without content selection",
    command: listCommand,
    argv: ["--target", "codex=/homes/codex"],
    operation: "providers.listLocal",
    input: { target: targets[0] },
  },
  {
    name: "status",
    command: statusCommand,
    argv: ["--channel", "current-main", ...locatorArgv, ...targetArgv],
    operation: "providers.status",
    input: { channel: "current-main", locator, targets },
  },
  {
    name: "sync",
    command: syncCommand,
    argv: ["--channel", "current-main", ...locatorArgv, ...targetArgv],
    operation: "providers.sync",
    input: { channel: "current-main", locator, targets },
  },
  {
    name: "sync dry-run",
    command: syncCommand,
    argv: ["--channel", "current-main", ...locatorArgv, ...targetArgv, "--dry-run"],
    operation: "providers.sync",
    input: { channel: "current-main", locator, targets, dryRun: true },
  },
  {
    name: "pinned sync from an older Claude tag",
    command: syncCommand,
    argv: [
      "--channel",
      "current-main",
      ...locatorArgv,
      ...targetArgv,
      "--selection-pin",
      `sp1_${"a".repeat(64)}`,
      "--claude-from-ref",
      "content-v4",
    ],
    operation: "providers.sync",
    input: {
      channel: "current-main",
      locator,
      targets,
      expectedSelectionPin: `sp1_${"a".repeat(64)}`,
      claudeFromRef: "content-v4",
    },
  },
  {
    name: "disposable targeted test",
    command: testCommand,
    argv: [
      ...cleanArgv,
      "--plugin",
      "beta",
      "--plugin",
      "alpha",
      "--disposable-root",
      "/disposable",
      ...targetArgv,
    ],
    operation: "providers.test",
    input: {
      contentWorkspace: clean,
      mode: { kind: "targeted", pluginIds: ["beta", "alpha"] },
      disposableRoot: "/disposable",
      targets,
    },
  },
  {
    name: "disposable complete-set test",
    command: testCommand,
    argv: [...cleanArgv, "--complete-set", "--disposable-root", "/disposable", ...targetArgv],
    operation: "providers.test",
    input: {
      contentWorkspace: clean,
      mode: { kind: "complete-set" },
      disposableRoot: "/disposable",
      targets,
    },
  },
  {
    name: "antigravity target projection",
    command: statusCommand,
    argv: [
      "--channel",
      "current-main",
      ...locatorArgv,
      "--target",
      "antigravity=/homes/antigravity",
    ],
    operation: "providers.status",
    input: {
      channel: "current-main",
      locator,
      targets: [{ provider: "antigravity", home: "/homes/antigravity" }],
    },
  },
  {
    name: "explicit vendor update",
    command: vendorsUpdateCommand,
    argv: [
      ...locatorArgv,
      "--content-authority",
      staged.contentAuthority,
      "--remote-url",
      staged.remoteUrl,
      "--ref",
      staged.refName,
      "--source-commit",
      clean.sourceCommit,
      "--source-tree",
      clean.sourceTree,
      "--release-input",
      staged.releaseInputPath,
      "--source",
      "upstream-b",
      "--source",
      "upstream-a",
    ],
    operation: "vendors.update",
    input: {
      contentWorkspace: {
        locator: clean.locator,
        repositoryIdentity: clean.repositoryIdentity,
        contentAuthority: clean.contentAuthority,
        remoteUrl: clean.remoteUrl,
        refName: clean.refName,
        sourceCommit: clean.sourceCommit,
        sourceTree: clean.sourceTree,
        releaseInputPath: clean.releaseInputPath,
      },
      sourceIds: ["upstream-b", "upstream-a"],
    },
  },
];

for (const entry of cases) {
  test(`${entry.name}: one native parse projects exactly one public service request`, async () => {
    const recording = recordingBoundary();
    const parsed = await parse(entry.command, [...entry.argv, "--json"]);
    const effect = program(entry.command, parsed, recording);
    expect(recording.calls).toEqual([]);
    expect(recording.invocations).toEqual([]);
    const outcome = await Effect.runPromise(effect);
    expect(recording.invocations).toEqual([{ invocation: undefined }]);
    expect(recording.calls).toStrictEqual([{ operation: entry.operation, input: entry.input }]);
    expect<unknown>(outcome).toEqual({
      operation: entry.operation,
      result: recording.result,
      json: true,
    });
    expect<unknown>(outcome?.result).toBe(recording.result);
  });
}

test("status and sync expose --remote-path in native Oclif help metadata while other commands reject it", async () => {
  for (const command of [statusCommand, syncCommand]) {
    const { flags } = readOclifCommandSource(command.source);
    expect(flags["remote-path"]).toMatchObject({
      type: "option",
      multiple: true,
    });
    expect(flags["remote-path"]?.hidden).not.toBe(true);
  }
  for (const command of commands) {
    if (command === statusCommand || command === syncCommand) continue;
    const entry = cases.find((candidate) => candidate.command === command);
    if (entry === undefined) throw new Error("Missing valid command arguments");
    await expect(
      parse(command, [...entry.argv, "--remote-path", "host-a=/abs/released/bin"])
    ).rejects.toThrow("--remote-path");
  }
});

test("sync exposes the preview flag in native Oclif help metadata", () => {
  const { flags } = readOclifCommandSource(syncCommand.source);
  expect(flags["dry-run"]).toMatchObject({
    type: "boolean",
    description: "Preview sync without applying changes",
  });
  expect(flags["dry-run"]?.hidden).not.toBe(true);
});

for (const command of commands) {
  if (command === syncCommand) continue;
  test(`${command.id} rejects --dry-run with otherwise valid arguments`, async () => {
    const entry = cases.find((candidate) => candidate.command === command);
    if (entry === undefined) throw new Error("Missing valid command arguments");
    await expect(parse(command, [...entry.argv, "--dry-run"])).rejects.toThrow("--dry-run");
  });
}

test("release-input mode forwards byte admission and the exact native service refusal", async () => {
  const malformed = Uint8Array.from([0x20, 0xff, 0x0a]);
  const input = await readReleaseInput(
    (async function* () {
      yield malformed;
    })(),
    false
  );
  const failure = new Error("typed service boundary refusal");
  const recording = recordingBoundary(failure);
  const effect = program(
    checkCommand,
    { args: {}, flags: { mode: { kind: "release-input-record", input } } },
    recording
  );
  expect(await Effect.runPromise(Effect.flip(effect))).toBe(failure);
  expect(recording.calls).toEqual([{ operation: "releases.releaseInputRecord", input }]);
  expect(recording.invocations).toEqual([{ invocation: undefined }]);
});

test("aggregate target and member conflicts pass native syntax unchanged for service validation", async () => {
  for (const entry of [
    {
      command: statusCommand,
      argv: [
        "--channel",
        "current-main",
        ...locatorArgv,
        "--target",
        "codex=/same",
        "--target",
        "codex=/same",
      ],
    },
    {
      command: checkCommand,
      argv: [
        "--mode",
        "release-input-refresh",
        ...stagedArgv,
        "--member",
        "alpha",
        "--member",
        "alpha",
      ],
    },
  ]) {
    const recording = recordingBoundary();
    await Effect.runPromise(
      program(entry.command, await parse(entry.command, entry.argv), recording)
    );
    expect(recording.calls).toHaveLength(1);
    const request = recording.calls[0].input as { targets?: unknown[]; memberIds?: unknown[] };
    const values = request.targets ?? request.memberIds;
    expect(values).toHaveLength(2);
    expect(values?.[0]).toEqual(values?.[1]);
  }
});

for (const target of ["codex=ssh://host/path", "claude=./local", "other=/home", "codex"]) {
  test(`invalid local list target ${target} is a usage error`, async () => {
    await expect(parse(listCommand, ["--target", target, "--json"])).rejects.toMatchObject({
      oclif: { exit: 2 },
    });
  });
}

const refusals = [
  { name: "no implicit check mode", command: checkCommand, argv: [] },
  { name: "unknown check mode", command: checkCommand, argv: ["--mode", "unknown"] },
  {
    name: "missing clean source",
    command: checkCommand,
    argv: ["--mode", "release", ...stagedArgv, "--plugin", "alpha"],
  },
  {
    name: "no implicit complete set",
    command: checkCommand,
    argv: ["--mode", "release", ...cleanArgv],
  },
  {
    name: "conflicting release selectors",
    command: checkCommand,
    argv: ["--mode", "release", ...cleanArgv, "--plugin", "alpha", "--complete-set"],
  },
  {
    name: "mixed staged and clean fields",
    command: checkCommand,
    argv: ["--mode", "repository-staged", ...cleanArgv],
  },
  {
    name: "unowned selection field",
    command: checkCommand,
    argv: ["--mode", "current-main-selection", ...locatorArgv, "--plugin", "alpha"],
  },
  {
    name: "current-main pull request transition without PR head",
    command: checkCommand,
    argv: [...transitionArgv, "--event", "pull_request"],
  },
  {
    name: "current-main merge group transition with a PR head",
    command: checkCommand,
    argv: [...transitionArgv, "--event", "merge_group", "--pr-head-commit", prHeadCommit],
  },
  {
    name: "current-main transition without independent current main",
    command: checkCommand,
    argv: [...transitionArgv.slice(0, -2), "--event", "merge_group"],
  },
  {
    name: "current-main transition with a nonexact commit",
    command: checkCommand,
    argv: [...transitionArgv.slice(0, -1), "refs/heads/main", "--event", "merge_group"],
  },
  {
    name: "current-main transition without a supported event",
    command: checkCommand,
    argv: [...transitionArgv, "--event", "push"],
  },
  {
    name: "current-main selection with transition evidence",
    command: checkCommand,
    argv: ["--mode", "current-main-selection", ...locatorArgv, "--event", "pull_request"],
  },
  {
    name: "missing refresh members",
    command: checkCommand,
    argv: ["--mode", "release-input-refresh", ...stagedArgv],
  },
  {
    name: "two current-main inputs",
    command: checkCommand,
    argv: [
      "--mode",
      "current-main-record",
      "--current-main-body-json",
      JSON.stringify(currentMainBody),
      "--current-main-record-json",
      currentMainText,
    ],
  },
  {
    name: "missing current-main input",
    command: checkCommand,
    argv: ["--mode", "current-main-record"],
  },
  {
    name: "invalid current-main body",
    command: checkCommand,
    argv: ["--mode", "current-main-record", "--current-main-body-json", "{}"],
  },
  {
    name: "relative content path",
    command: checkCommand,
    argv: [
      "--mode",
      "current-main-selection",
      "--content-workspace",
      "relative",
      "--repository-identity",
      staged.repositoryIdentity,
    ],
  },
  {
    name: "noncanonical repository identity",
    command: checkCommand,
    argv: [
      "--mode",
      "current-main-selection",
      "--content-workspace",
      "/content",
      "--repository-identity",
      "not-a-repository-id",
    ],
  },
  {
    name: "no default list home",
    command: listCommand,
    argv: [],
  },
  { name: "one list target only", command: listCommand, argv: [...targetArgv] },
  {
    name: "no content locator on list",
    command: listCommand,
    argv: ["--target", "antigravity=/home/agy", ...locatorArgv],
  },
  {
    name: "no implicit provider home",
    command: statusCommand,
    argv: ["--channel", "current-main", ...locatorArgv],
  },
  { name: "no implicit channel", command: statusCommand, argv: [...locatorArgv, ...targetArgv] },
  {
    name: "no Claude catch-up without a pinned destination",
    command: syncCommand,
    argv: ["--channel", "current-main", ...locatorArgv, ...targetArgv, "--claude-from-ref", "v4"],
  },
  {
    name: "unsupported channel",
    command: syncCommand,
    argv: ["--channel", "latest", ...locatorArgv, ...targetArgv],
  },
  {
    name: "unsupported provider",
    command: syncCommand,
    argv: ["--channel", "current-main", ...locatorArgv, "--target", "other=/home"],
  },
  {
    name: "relative provider home",
    command: statusCommand,
    argv: ["--channel", "current-main", ...locatorArgv, "--target", "codex=relative"],
  },
  {
    name: "missing package destination",
    command: packageCommand,
    argv: [...cleanArgv, "--complete-set", "--format", "cowork-v1"],
  },
  {
    name: "unsupported package format",
    command: packageCommand,
    argv: [...cleanArgv, "--complete-set", "--format", "zip", "--output", "/out"],
  },
  {
    name: "missing disposable root",
    command: testCommand,
    argv: [...cleanArgv, "--complete-set", ...targetArgv],
  },
  {
    name: "disposable test rejects ssh target",
    command: testCommand,
    argv: [
      ...cleanArgv,
      "--complete-set",
      "--disposable-root",
      "/disposable",
      "--target",
      "codex=ssh://host-a/disposable/codex",
    ],
  },
  {
    name: "ssh target option injection",
    command: syncCommand,
    argv: [
      "--channel",
      "current-main",
      ...locatorArgv,
      "--target",
      "codex=ssh://-oProxyCommand=evil/home/codex",
      "--remote-workspace",
      "host-a=/srv/rawr-hq",
    ],
  },
  {
    name: "ssh target credential userinfo",
    command: syncCommand,
    argv: [
      "--channel",
      "current-main",
      ...locatorArgv,
      "--target",
      "codex=ssh://alice:secret@host-a/home/codex",
      "--remote-workspace",
      "alice@host-a=/srv/rawr-hq",
    ],
  },
  {
    name: "ssh target invalid port",
    command: syncCommand,
    argv: [
      "--channel",
      "current-main",
      ...locatorArgv,
      "--target",
      "codex=ssh://host-a:70000/home/codex",
      "--remote-workspace",
      "host-a:70000=/srv/rawr-hq",
    ],
  },
  {
    name: "invalid selection pin",
    command: syncCommand,
    argv: [
      "--channel",
      "current-main",
      ...locatorArgv,
      ...targetArgv,
      "--selection-pin",
      "rs1_not-a-selection-pin",
    ],
  },
  {
    name: "ssh target missing explicit remote workspace",
    command: syncCommand,
    argv: [
      "--channel",
      "current-main",
      ...locatorArgv,
      "--target",
      "codex=ssh://host-a/Users/dev/.codex",
    ],
  },
  {
    name: "unused remote workspace binding",
    command: statusCommand,
    argv: [
      "--channel",
      "current-main",
      ...locatorArgv,
      ...targetArgv,
      "--remote-workspace",
      "host-a=/srv/rawr-hq",
    ],
  },
  {
    name: "duplicate remote workspace binding",
    command: syncCommand,
    argv: [
      "--channel",
      "current-main",
      ...locatorArgv,
      "--target",
      "codex=ssh://host-a/Users/dev/.codex",
      "--remote-workspace",
      "host-a=/srv/one",
      "--remote-workspace",
      "host-a=/srv/two",
    ],
  },
  {
    name: "empty remote path value",
    command: statusCommand,
    argv: [
      "--channel",
      "current-main",
      ...locatorArgv,
      "--target",
      "codex=ssh://host-a/Users/dev/.codex",
      "--remote-workspace",
      "host-a=/srv/rawr-hq",
      "--remote-path",
      "host-a=",
    ],
  },
  {
    name: "empty leading component in remote path",
    command: statusCommand,
    argv: [
      "--channel",
      "current-main",
      ...locatorArgv,
      "--target",
      "codex=ssh://host-a/Users/dev/.codex",
      "--remote-workspace",
      "host-a=/srv/rawr-hq",
      "--remote-path",
      "host-a=:/abs/runtime/bin",
    ],
  },
  {
    name: "empty trailing component in remote path",
    command: statusCommand,
    argv: [
      "--channel",
      "current-main",
      ...locatorArgv,
      "--target",
      "codex=ssh://host-a/Users/dev/.codex",
      "--remote-workspace",
      "host-a=/srv/rawr-hq",
      "--remote-path",
      "host-a=/abs/released/bin:",
    ],
  },
  {
    name: "empty middle component in remote path",
    command: statusCommand,
    argv: [
      "--channel",
      "current-main",
      ...locatorArgv,
      "--target",
      "codex=ssh://host-a/Users/dev/.codex",
      "--remote-workspace",
      "host-a=/srv/rawr-hq",
      "--remote-path",
      "host-a=/abs/released/bin::/abs/runtime/bin",
    ],
  },
  {
    name: "relative component in remote path",
    command: statusCommand,
    argv: [
      "--channel",
      "current-main",
      ...locatorArgv,
      "--target",
      "codex=ssh://host-a/Users/dev/.codex",
      "--remote-workspace",
      "host-a=/srv/rawr-hq",
      "--remote-path",
      "host-a=/abs/released/bin:relative/bin",
    ],
  },
  {
    name: "noncanonical component in remote path",
    command: syncCommand,
    argv: [
      "--channel",
      "current-main",
      ...locatorArgv,
      "--target",
      "codex=ssh://host-a/Users/dev/.codex",
      "--remote-workspace",
      "host-a=/srv/rawr-hq",
      "--remote-path",
      "host-a=/abs/released/../bin",
    ],
  },
  {
    name: "too many remote path entries",
    command: syncCommand,
    argv: [
      "--channel",
      "current-main",
      ...locatorArgv,
      "--target",
      "codex=ssh://host-a/Users/dev/.codex",
      "--remote-workspace",
      "host-a=/srv/rawr-hq",
      "--remote-path",
      `host-a=${Array.from({ length: 17 }, (_, index) => `/opt/bin-${index}`).join(":")}`,
    ],
  },
  {
    name: "unused remote path binding with local-only targets",
    command: statusCommand,
    argv: [
      "--channel",
      "current-main",
      ...locatorArgv,
      ...targetArgv,
      "--remote-path",
      "host-a=/abs/released/bin",
    ],
  },
  {
    name: "unused remote path binding for unmatched SSH host",
    command: syncCommand,
    argv: [
      "--channel",
      "current-main",
      ...locatorArgv,
      "--target",
      "codex=ssh://host-a/Users/dev/.codex",
      "--remote-workspace",
      "host-a=/srv/rawr-hq",
      "--remote-path",
      "host-b=/abs/released/bin",
    ],
  },
  {
    name: "contradictory duplicate remote path binding",
    command: syncCommand,
    argv: [
      "--channel",
      "current-main",
      ...locatorArgv,
      "--target",
      "codex=ssh://host-a/Users/dev/.codex",
      "--remote-workspace",
      "host-a=/srv/rawr-hq",
      "--remote-path",
      "host-a=/abs/one/bin",
      "--remote-path",
      "host-a=/abs/two/bin",
    ],
  },
  { name: "missing vendor sources", command: vendorsUpdateCommand, argv: [] },
];

for (const entry of refusals) {
  test(`native refusal: ${entry.name} never enters the service body`, async () => {
    const recording = recordingBoundary();
    await expect(
      (async () => {
        const parsed = await parse(entry.command, entry.argv);
        await Effect.runPromise(program(entry.command, parsed, recording));
      })()
    ).rejects.toThrow();
    expect(recording.calls).toEqual([]);
    expect(recording.invocations).toEqual([]);
  });
}

test("status and sync project mixed local and SSH targets with explicit remote workspaces and selection pin", async () => {
  const pin = `sp1_${"a".repeat(64)}`;
  const argv = [
    "--channel",
    "current-main",
    ...locatorArgv,
    "--selection-pin",
    pin,
    "--target",
    "codex=/Users/dev/.codex",
    "--target",
    "codex=ssh://host-a/Users/dev/.codex",
    "--target",
    "claude=ssh://alice@host-b:2222/Users/dev/.claude",
    "--target",
    "antigravity=ssh://[2001:db8::1]/Users/dev/.gemini/antigravity",
    "--remote-workspace",
    "host-a=/srv/a/rawr-hq",
    "--remote-workspace",
    "ssh://alice@host-b:2222=/srv/b/rawr-hq",
    "--remote-workspace",
    "[2001:db8::1]=/srv/v6/rawr-hq",
  ];
  const expectedTargets = [
    { provider: "codex", home: "/Users/dev/.codex" },
    {
      provider: "codex",
      home: "/Users/dev/.codex",
      location: { kind: "ssh", destination: "host-a", contentWorkspace: "/srv/a/rawr-hq" },
    },
    {
      provider: "claude",
      home: "/Users/dev/.claude",
      location: {
        kind: "ssh",
        destination: "alice@host-b",
        port: 2222,
        contentWorkspace: "/srv/b/rawr-hq",
      },
    },
    {
      provider: "antigravity",
      home: "/Users/dev/.gemini/antigravity",
      location: {
        kind: "ssh",
        destination: "[2001:db8::1]",
        contentWorkspace: "/srv/v6/rawr-hq",
      },
    },
  ];

  for (const [command, operation, extraArgv, extraInput] of [
    [statusCommand, "providers.status", [], {}],
    [syncCommand, "providers.sync", ["--dry-run"], { dryRun: true }],
  ] as const) {
    const recording = recordingBoundary();
    const parsed = await parse(command, [...argv, ...extraArgv, "--json"]);
    await Effect.runPromise(program(command, parsed, recording));
    expect(recording.calls).toEqual([
      {
        operation,
        input: {
          channel: "current-main",
          locator,
          targets: expectedTargets,
          expectedSelectionPin: pin,
          ...extraInput,
        },
      },
    ]);
  }
});

test("native SSH sync stdin is hidden and refuses status, missing pin, competing stdin and SSH targets", async () => {
  const flag = `--${SSH_SYNC_STDIN_FLAG}`;
  const pin = ["--selection-pin", `sp1_${"a".repeat(64)}`];
  const base = ["--channel", "current-main", ...locatorArgv];
  const local = [...base, ...targetArgv];
  const { flags } = readOclifCommandSource(syncCommand.source);
  expect(flags[SSH_SYNC_STDIN_FLAG]?.hidden).toBe(true);
  await expect(parse(statusCommand, [...local, ...pin, flag])).rejects.toThrow(flag);
  await expect(parse(syncCommand, [...local, flag])).rejects.toThrow("--selection-pin");
  await expect(
    parse(syncCommand, [...local, ...pin, flag, "--dry-run", "--codex-skills-observation-stdin"])
  ).rejects.toThrow();
  const recording = recordingBoundary();
  const remote = await parse(syncCommand, [
    ...base,
    ...pin,
    flag,
    "--target",
    "codex=ssh://host-a/homes/codex",
    "--remote-workspace",
    "host-a=/content",
  ]);
  await expect(Effect.runPromise(program(syncCommand, remote, recording))).rejects.toThrow(
    "requires local targets"
  );
  expect(recording.calls).toEqual([]);
  expect(recording.invocations).toEqual([]);
});

test("pinned sync passes hidden SSH preservation digests to the service in flag order", async () => {
  const flag = SSH_SYNC_CODEX_DISABLED_PRESERVATION_FLAG;
  const { flags } = readOclifCommandSource(syncCommand.source);
  expect(flags[flag]?.hidden).toBe(true);
  const pin = `sp1_${"a".repeat(64)}`;
  const digests = [`sha256_${"b".repeat(64)}`, `sha256_${"a".repeat(64)}`];
  const recording = recordingBoundary();
  const parsed = await parse(syncCommand, [
    "--channel",
    "current-main",
    ...locatorArgv,
    "--selection-pin",
    pin,
    "--target",
    "codex=/homes/a",
    "--target",
    "codex=/homes/b",
    ...digests.flatMap((digest) => [`--${flag}`, digest]),
    "--json",
  ]);
  expect(parsed.flags.json).toBe(true);
  await Effect.runPromise(program(syncCommand, parsed, recording));
  expect(recording.calls).toEqual([
    {
      operation: "providers.sync",
      input: {
        channel: "current-main",
        locator,
        targets: [
          { provider: "codex", home: "/homes/a" },
          { provider: "codex", home: "/homes/b" },
        ],
        expectedSelectionPin: pin,
        expectedCodexDisabledPreservation: digests,
      },
    },
  ]);
});

test("native sync refuses SSH preservation digests without a pin or with a preview mode", async () => {
  const flag = `--${SSH_SYNC_CODEX_DISABLED_PRESERVATION_FLAG}`;
  const digest = `sha256_${"a".repeat(64)}`;
  const base = ["--channel", "current-main", ...locatorArgv, ...targetArgv];
  const pinned = [...base, "--selection-pin", `sp1_${"a".repeat(64)}`];
  for (const argv of [
    [...base, flag, digest],
    [...pinned, flag, digest, "--dry-run"],
    [...pinned, flag, digest, `--${SSH_SYNC_APPLY_PREFLIGHT_FLAG}`],
    [...pinned, flag, digest, "--dry-run", `--${SSH_SYNC_REQUIRE_READ_ONLY_CODEX_FLAG}`],
    [...pinned, flag, digest, "--dry-run", "--codex-skills-observation-stdin"],
    [...pinned, flag, digest, digest],
  ]) {
    const recording = recordingBoundary();
    await expect(
      (async () => {
        const parsed = await parse(syncCommand, argv);
        await Effect.runPromise(program(syncCommand, parsed, recording));
      })()
    ).rejects.toThrow();
    expect(recording.calls).toEqual([]);
    expect(recording.invocations).toEqual([]);
  }
});

test("status and sync preserve optional --remote-path order per SSH endpoint while keeping omitted hosts unchanged", async () => {
  const argv = [
    "--channel",
    "current-main",
    ...locatorArgv,
    "--target",
    "codex=ssh://host-a/Users/dev/.codex",
    "--target",
    "claude=ssh://alice@host-b:2222/Users/dev/.claude",
    "--remote-workspace",
    "host-a=/srv/a/rawr-hq",
    "--remote-workspace",
    "alice@host-b:2222=/srv/b/rawr-hq",
    "--remote-path",
    "ssh://alice@host-b:2222=/abs/released/bin:/abs/runtime/bin",
  ];
  const expectedTargets = [
    {
      provider: "codex",
      home: "/Users/dev/.codex",
      location: { kind: "ssh", destination: "host-a", contentWorkspace: "/srv/a/rawr-hq" },
    },
    {
      provider: "claude",
      home: "/Users/dev/.claude",
      location: {
        kind: "ssh",
        destination: "alice@host-b",
        port: 2222,
        contentWorkspace: "/srv/b/rawr-hq",
        executableSearchPath: ["/abs/released/bin", "/abs/runtime/bin"],
      },
    },
  ];

  for (const [command, operation] of [
    [statusCommand, "providers.status"],
    [syncCommand, "providers.sync"],
  ] as const) {
    const recording = recordingBoundary();
    const parsed = await parse(command, [...argv, "--json"]);
    await Effect.runPromise(program(command, parsed, recording));
    expect(recording.calls).toEqual([
      {
        operation,
        input: {
          channel: "current-main",
          locator,
          targets: expectedTargets,
        },
      },
    ]);
  }
});

for (const command of commands) {
  test(`${command.id} does not advertise inherited mutation controls or aliases`, async () => {
    for (const flag of ["--yes", "--provider-home", "--rawr"]) {
      await expect(parse(command, [flag])).rejects.toThrow();
    }
  });
}
