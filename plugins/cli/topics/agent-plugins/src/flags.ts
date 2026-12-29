import { posix } from "node:path";
import type { Readable } from "node:stream";
import {
  type Client,
  MAX_CODEX_SKILL_OBSERVATION_BYTES,
  MAX_CURRENT_MAIN_RECORD_BYTES,
  MAX_RELEASE_INPUT_ENVELOPE_BYTES,
  parseCodexSkillObservation,
  parseContentAuthority,
  parseCurrentMainRecordInput,
  parseGitCommitId,
  parseGitTreeId,
  parsePluginId,
  parseReleaseRelativePath,
  parseRepositoryIdentity,
  parseSelectionPin,
  parseSshDestination,
} from "@habitat-ai/agent-plugin-lifecycle-service/client";
import { Errors, Flags } from "@oclif/core";
import { Deferred, Effect } from "effect";
import type { LifecycleClient } from "./services.js";

function scalar(parse: (value: unknown) => string | undefined) {
  return Flags.custom<string>({
    allowStdin: false,
    async parse(value) {
      const admitted = parse(value);
      if (admitted === undefined) throw new Error("Expected a canonical value.");
      return admitted;
    },
  });
}

/** Native scalar parsers reuse the service's intentional public admission helpers. */
export const pluginFlag = scalar(parsePluginId);
/** Native text transport is bounded but does not replace service domain validation. */
export const textFlag = scalar((value) =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= 16_384 &&
  !/[\u0000-\u001f\u007f]/u.test(value)
    ? value
    : undefined
);
/** Rejects relative or normalized-away path input without discovering any filesystem state. */
export const absolutePathFlag = scalar(absolutePath);

function absolutePath(value: unknown): string | undefined {
  return typeof value === "string" &&
    value.length > 1 &&
    value.length <= 16_384 &&
    posix.isAbsolute(value) &&
    posix.normalize(value) === value &&
    !value.endsWith("/") &&
    !/[\\\u0000-\u001f\u007f]/u.test(value)
    ? value
    : undefined;
}

/** Common explicit source values; commands select only their applicable fields. */
export const workspaceFlags = {
  "content-workspace": absolutePathFlag({ description: "Absolute content workspace" }),
  "repository-identity": scalar(parseRepositoryIdentity)({
    description: "Expected repository identity",
  }),
  "content-authority": scalar(parseContentAuthority)({ description: "Declared content authority" }),
  "remote-name": textFlag({ description: "Expected Git remote name" }),
  "remote-url": textFlag({ description: "Expected Git remote URL" }),
  ref: textFlag({ description: "Qualified Git branch ref" }),
  "source-commit": scalar(parseGitCommitId)({ description: "Exact Git commit" }),
  "source-tree": scalar(parseGitTreeId)({ description: "Exact Git tree" }),
  "release-input": scalar(parseReleaseRelativePath)({
    description: "Repository-relative release input",
  }),
  "plugin-root": scalar(parseReleaseRelativePath)({
    description: "Repository-relative plugin root",
  }),
};

/** Required source fields for release and packaging operations. */
export const cleanFlags: {
  readonly [K in keyof typeof workspaceFlags]: (typeof workspaceFlags)[K];
} = {
  "content-workspace": { ...workspaceFlags["content-workspace"], required: true },
  "repository-identity": { ...workspaceFlags["repository-identity"], required: true },
  "content-authority": { ...workspaceFlags["content-authority"], required: true },
  "remote-name": { ...workspaceFlags["remote-name"], required: true },
  "remote-url": { ...workspaceFlags["remote-url"], required: true },
  ref: { ...workspaceFlags.ref, required: true },
  "source-commit": { ...workspaceFlags["source-commit"], required: true },
  "source-tree": { ...workspaceFlags["source-tree"], required: true },
  "release-input": { ...workspaceFlags["release-input"], required: true },
  "plugin-root": { ...workspaceFlags["plugin-root"], required: true },
} as const;

/** Native mutually exclusive release selectors preserve the service's discriminated union. */
export const releaseFlags = {
  plugin: pluginFlag({ exactlyOne: ["plugin", "complete-set"] }),
  "complete-set": Flags.boolean({ exactlyOne: ["plugin", "complete-set"] }),
};

type LocalTarget = Parameters<Client["providers"]["test"]>[0]["targets"][number];
export type ParsedChannelTarget =
  | LocalTarget
  | Readonly<{
      provider: LocalTarget["provider"];
      home: string;
      ssh: Readonly<{ destination: string; port?: number }>;
    }>;
const MAX_REMOTE_PATH_ENTRIES = 16;

export type ParsedRemoteWorkspace = Readonly<{
  destination: string;
  port?: number;
  contentWorkspace: string;
}>;
export type ParsedRemotePath = Readonly<{
  destination: string;
  port?: number;
  executableSearchPath: readonly string[];
}>;

function parseSshEndpoint(
  raw: string
): Readonly<{ destination: string; port?: number }> | undefined {
  const at = raw.indexOf("@");
  if (at !== -1 && raw.indexOf("@", at + 1) !== -1) return undefined;
  const userPart = at === -1 ? "" : raw.slice(0, at + 1);
  const hostAndPort = at === -1 ? raw : raw.slice(at + 1);
  let host: string;
  let portText: string | undefined;
  if (hostAndPort.startsWith("[")) {
    const close = hostAndPort.indexOf("]");
    if (close < 2) return undefined;
    host = hostAndPort.slice(0, close + 1);
    const rest = hostAndPort.slice(close + 1);
    if (rest === "") {
      portText = undefined;
    } else if (rest.startsWith(":")) {
      portText = rest.slice(1);
    } else {
      return undefined;
    }
  } else {
    const colon = hostAndPort.indexOf(":");
    if (colon === -1) {
      host = hostAndPort;
    } else {
      if (hostAndPort.indexOf(":", colon + 1) !== -1) return undefined;
      host = hostAndPort.slice(0, colon);
      portText = hostAndPort.slice(colon + 1);
    }
  }
  const destination = parseSshDestination(`${userPart}${host}`);
  if (destination === undefined) return undefined;
  if (portText === undefined) return { destination };
  if (!/^[1-9][0-9]{0,4}$/u.test(portText)) return undefined;
  const port = Number(portText);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) return undefined;
  return { destination, port };
}

function parseProviderName(value: string): LocalTarget["provider"] | undefined {
  return value === "codex" || value === "claude" || value === "antigravity" ? value : undefined;
}

/** Local-only tuple parser for list and disposable provider tests. */
export const targetFlag = Flags.custom<LocalTarget>({
  allowStdin: false,
  async parse(value) {
    const separator = value.indexOf("=");
    const provider = parseProviderName(value.slice(0, separator));
    const home = value.slice(separator + 1);
    if (separator < 1 || provider === undefined) {
      throw new Errors.CLIError(
        "Expected provider=absolute-home with codex, claude, or antigravity.",
        { exit: 2 }
      );
    }
    const parsedHome = absolutePath(home);
    if (parsedHome === undefined) {
      throw new Errors.CLIError("Expected an absolute provider home.", { exit: 2 });
    }
    return { provider, home: parsedHome };
  },
});

/** Local or SSH target tuple parser for canonical status and sync operations. */
export const channelTargetFlag = Flags.custom<ParsedChannelTarget>({
  allowStdin: false,
  async parse(value) {
    const separator = value.indexOf("=");
    const provider = parseProviderName(value.slice(0, separator));
    const locationValue = value.slice(separator + 1);
    if (separator < 1 || provider === undefined) {
      throw new Error(
        "Expected provider=absolute-home or provider=ssh://[user@]host[:port]/absolute-home with codex, claude, or antigravity."
      );
    }
    if (locationValue.startsWith("ssh://")) {
      const rest = locationValue.slice("ssh://".length);
      const slash = rest.indexOf("/");
      if (slash < 1) {
        throw new Error(
          "Expected provider=ssh://[user@]host[:port]/absolute-home with a canonical remote provider home."
        );
      }
      const endpoint = parseSshEndpoint(rest.slice(0, slash));
      if (endpoint === undefined) {
        throw new Error(
          "Expected a valid SSH destination [user@]host[:port] without credentials or option prefixes."
        );
      }
      const parsedHome = absolutePath(rest.slice(slash));
      if (parsedHome === undefined) throw new Error("Expected an absolute remote provider home.");
      return { provider, home: parsedHome, ssh: endpoint };
    }
    const parsedHome = absolutePath(locationValue);
    if (parsedHome === undefined) throw new Error("Expected an absolute provider home.");
    return { provider, home: parsedHome };
  },
});

/** Explicit remote content workspace binding for SSH provider targets. */
export const remoteWorkspaceFlag = Flags.custom<ParsedRemoteWorkspace>({
  allowStdin: false,
  async parse(value) {
    const separator = value.indexOf("=");
    if (separator < 1) {
      throw new Error("Expected [ssh://][user@]host[:port]=/absolute/remote-workspace.");
    }
    const rawEndpoint = value.slice(0, separator);
    const endpoint = parseSshEndpoint(
      rawEndpoint.startsWith("ssh://") ? rawEndpoint.slice("ssh://".length) : rawEndpoint
    );
    if (endpoint === undefined) {
      throw new Error(
        "Expected a valid SSH destination [user@]host[:port] for --remote-workspace."
      );
    }
    const parsedWorkspace = absolutePath(value.slice(separator + 1));
    if (parsedWorkspace === undefined) {
      throw new Error("Expected an absolute path for --remote-workspace.");
    }
    return { ...endpoint, contentWorkspace: parsedWorkspace };
  },
});

/** Optional remote executable search-path prefix for SSH provider targets. */
export const remotePathFlag = Flags.custom<ParsedRemotePath>({
  allowStdin: false,
  async parse(value) {
    const separator = value.indexOf("=");
    if (separator < 1) {
      throw new Error("Expected [ssh://][user@]host[:port]=/abs/dir1[:/abs/dir2...].");
    }
    const rawEndpoint = value.slice(0, separator);
    const endpoint = parseSshEndpoint(
      rawEndpoint.startsWith("ssh://") ? rawEndpoint.slice("ssh://".length) : rawEndpoint
    );
    if (endpoint === undefined) {
      throw new Error("Expected a valid SSH destination [user@]host[:port] for --remote-path.");
    }
    const rawPaths = value.slice(separator + 1);
    if (rawPaths.length === 0) {
      throw new Error(
        "Expected one or more colon-separated canonical absolute directories for --remote-path."
      );
    }
    const components = rawPaths.split(":");
    if (components.length > MAX_REMOTE_PATH_ENTRIES) {
      throw new Error(
        `Too many --remote-path entries; at most ${MAX_REMOTE_PATH_ENTRIES} directories are allowed per SSH destination.`
      );
    }
    const parsed: string[] = [];
    for (const component of components) {
      const directory = absolutePath(component);
      if (directory === undefined) {
        throw new Error(
          "Expected colon-separated canonical non-root absolute directories without empty entries for --remote-path."
        );
      }
      parsed.push(directory);
    }
    return { ...endpoint, executableSearchPath: Object.freeze(parsed) };
  },
});

/** Optional selection pin binding preview and apply to one exact reviewed release set and tag ref. */
export const selectionPinFlag = scalar(parseSelectionPin);

function sshEndpointKey(endpoint: Readonly<{ destination: string; port?: number }>): string {
  return endpoint.port === undefined
    ? endpoint.destination
    : `${endpoint.destination}:${endpoint.port}`;
}

/** Validates SSH target pairings with --remote-workspace and optional --remote-path during parse. */
export function validateChannelTargetWorkspaces(
  targets: readonly ParsedChannelTarget[] | undefined,
  remoteWorkspaces: readonly ParsedRemoteWorkspace[] | undefined,
  remotePaths?: readonly ParsedRemotePath[]
): void {
  const workspacesByEndpoint = new Map<string, string>();
  for (const entry of remoteWorkspaces ?? []) {
    const key = sshEndpointKey(entry);
    if (workspacesByEndpoint.has(key)) {
      throw new Error(`Duplicate --remote-workspace binding for SSH destination ${key}.`);
    }
    workspacesByEndpoint.set(key, entry.contentWorkspace);
  }
  const pathsByEndpoint = new Map<string, readonly string[]>();
  for (const entry of remotePaths ?? []) {
    const key = sshEndpointKey(entry);
    if (pathsByEndpoint.has(key)) {
      throw new Error(`Duplicate --remote-path binding for SSH destination ${key}.`);
    }
    pathsByEndpoint.set(key, entry.executableSearchPath);
  }
  const usedEndpoints = new Set<string>();
  for (const entry of targets ?? []) {
    if (!("ssh" in entry)) continue;
    const key = sshEndpointKey(entry.ssh);
    if (!workspacesByEndpoint.has(key)) {
      throw new Error(
        `SSH target ${entry.provider}=ssh://${key}${entry.home} requires an explicit --remote-workspace ${key}=/abs/workspace.`
      );
    }
    usedEndpoints.add(key);
  }
  for (const key of workspacesByEndpoint.keys()) {
    if (!usedEndpoints.has(key)) {
      throw new Error(`Unused --remote-workspace binding for SSH destination ${key}.`);
    }
  }
  for (const key of pathsByEndpoint.keys()) {
    if (!usedEndpoints.has(key)) {
      throw new Error(`Unused --remote-path binding for SSH destination ${key}.`);
    }
  }
}

/** Status and sync accept only an explicit fixed channel, locator, optional pin, and provider homes. */
export const channelFlags = {
  json: Flags.boolean(),
  channel: Flags.option({
    required: true,
    options: ["current-main"] as const,
    allowStdin: false,
  })(),
  "content-workspace": cleanFlags["content-workspace"],
  "repository-identity": cleanFlags["repository-identity"],
  "selection-pin": selectionPinFlag({
    description:
      "Require the reviewed current-main selection (release set, tag ref, and source URL) to match this pin",
  }),
  target: channelTargetFlag({
    required: true,
    multiple: true,
    multipleNonGreedy: true,
    description: "Target as provider=/abs/home or provider=ssh://[user@]host[:port]/abs/home",
    relationships: [
      {
        type: "all",
        flags: [
          {
            name: "target",
            when: async (flags) => {
              validateChannelTargetWorkspaces(
                flags.target as readonly ParsedChannelTarget[] | undefined,
                flags["remote-workspace"] as readonly ParsedRemoteWorkspace[] | undefined,
                flags["remote-path"] as readonly ParsedRemotePath[] | undefined
              );
              return false;
            },
          },
        ],
      },
    ],
  }),
  "remote-workspace": remoteWorkspaceFlag({
    multiple: true,
    multipleNonGreedy: true,
    description: "Explicit remote content workspace as [ssh://][user@]host[:port]=/abs/workspace",
  }),
  "remote-path": remotePathFlag({
    multiple: true,
    multipleNonGreedy: true,
    description:
      "Optional remote PATH prefix as [ssh://][user@]host[:port]=/abs/dir1[:/abs/dir2...]",
  }),
};

/** Closed native check selector; release-input bytes are admitted during that same parse. */
export const CHECK_MODES = [
  "release",
  "repository-staged",
  "repository-clean",
  "release-input-record",
  "release-input-refresh",
  "current-main-record",
  "current-main-selection",
  "current-main-transition",
] as const;
type ModeName = (typeof CHECK_MODES)[number];
type CurrentMainInput = Parameters<LifecycleClient["governance"]["currentMainRecord"]>[0];
type ReleaseRecordInput = Parameters<Client["releases"]["releaseInputRecord"]>[0];
export type ParsedMode =
  | { readonly kind: Exclude<ModeName, "release-input-record"> }
  | { readonly kind: "release-input-record"; readonly input: ReleaseRecordInput };

const stagedFields = [
  "content-workspace",
  "repository-identity",
  "content-authority",
  "remote-name",
  "remote-url",
  "ref",
  "release-input",
  "plugin-root",
];
const cleanFields = [...stagedFields, "source-commit", "source-tree"];
const requiredByMode: Record<ModeName, readonly string[]> = {
  release: cleanFields,
  "repository-staged": stagedFields,
  "repository-clean": cleanFields,
  "release-input-record": [],
  "release-input-refresh": [...stagedFields, "member"],
  "current-main-record": [],
  "current-main-selection": ["content-workspace", "repository-identity"],
  "current-main-transition": [
    "content-workspace",
    "repository-identity",
    "event",
    "event-base-commit",
    "tested-commit",
    "current-main-commit",
  ],
};
const allowedByMode: Record<ModeName, readonly string[]> = {
  ...requiredByMode,
  release: [...cleanFields, "plugin", "complete-set"],
  "current-main-record": ["current-main-body-json", "current-main-record-json"],
  "current-main-transition": [...requiredByMode["current-main-transition"], "pr-head-commit"],
};
const domainFields = [...new Set(Object.values(allowedByMode).flat())];
function modeName(flags: Record<string, unknown>): ModeName {
  // This is called by native relationships only after the mode custom parser succeeds.
  return (flags.mode as ParsedMode).kind;
}

async function readPipedBytes(
  chunks: AsyncIterable<unknown>,
  isTTY: boolean | undefined,
  maximumBytes: number,
  record: string,
  input: string
): Promise<Uint8Array> {
  if (isTTY === true) throw new Error(`${record} requires piped stdin.`);
  const parts: Uint8Array[] = [];
  let length = 0;
  for await (const chunk of chunks) {
    if (!(chunk instanceof Uint8Array)) throw new Error(`${input} stdin must contain bytes.`);
    if (chunk.byteLength > maximumBytes - length)
      throw new Error(`${input} stdin exceeds the protocol byte limit.`);
    if (chunk.byteLength === 0) continue;
    parts.push(new Uint8Array(chunk));
    length += chunk.byteLength;
  }
  if (length === 0) throw new Error(`${record} requires nonempty stdin.`);
  return Buffer.concat(parts, length);
}

/** Reads raw invocation-local bytes; malformed record contents remain typed service failures. */
export async function readReleaseInput(
  chunks: AsyncIterable<unknown>,
  isTTY: boolean | undefined
): Promise<ReleaseRecordInput> {
  const bytes = await readPipedBytes(
    chunks,
    isTTY,
    MAX_RELEASE_INPUT_ENVELOPE_BYTES,
    "Release-input record",
    "Release-input"
  );
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return { kind: "validate-envelope", bytes };
  }
  return body !== null &&
    typeof body === "object" &&
    !Array.isArray(body) &&
    (Object.hasOwn(body, "body") || Object.hasOwn(body, "releaseInputDigest"))
    ? { kind: "validate-envelope", bytes }
    : { kind: "encode-body", body };
}

/** Reads one bounded JSON observation and admits it through the public lifecycle client. */
export async function readCodexSkillObservation(
  chunks: AsyncIterable<unknown>,
  isTTY: boolean | undefined
): Promise<NonNullable<ReturnType<typeof parseCodexSkillObservation>>> {
  const bytes = await readPipedBytes(
    chunks,
    isTTY,
    MAX_CODEX_SKILL_OBSERVATION_BYTES,
    "--codex-skills-observation-stdin",
    "Codex skills observation"
  );
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new Error("--codex-skills-observation-stdin requires valid UTF-8 JSON.");
  }
  const observation = parseCodexSkillObservation(value);
  if (observation === undefined)
    throw new Error(
      "--codex-skills-observation-stdin requires a valid Codex skills/list observation."
    );
  return observation;
}

/** Rejects a malformed or interrupted stdin exchange at the CLI boundary. */
export class SyncInputError extends Error {
  readonly _tag = "SyncInputError";
  readonly code?: string;

  constructor(
    message: string,
    readonly original?: Error
  ) {
    // Oclif prints every cause. Forward the original chain without repeating its first message.
    super(message, { cause: original?.cause });
    if (original && "code" in original && typeof original.code === "string") {
      this.code = original.code;
    }
  }
}

/** Admits the one-byte SSH handshake and interrupts sync if its stdin transport closes. */
export function withSshSyncStdin<A, E, R>(
  stdin: Readable,
  isTTY: boolean | undefined,
  sync: Effect.Effect<A, E, R>
): Effect.Effect<A, E | SyncInputError, R> {
  return Effect.scoped(
    Effect.gen(function* () {
      if (isTTY === true)
        return yield* Effect.fail(new SyncInputError("SSH sync requires piped stdin."));
      const ready = yield* Deferred.make<void>();
      const disconnected = yield* Deferred.make<never, SyncInputError>();
      const isClosed = () => !stdin.readable || stdin.destroyed || stdin.readableEnded;
      const reject = (message: string) => {
        Deferred.doneUnsafe(disconnected, Effect.fail(new SyncInputError(message)));
      };
      const onClose = () => reject("SSH sync stdin closed.");
      const onError = () => reject("SSH sync stdin failed.");
      let receivedHandshake = false;
      let admission: ReturnType<typeof setImmediate> | undefined;
      const onData = (chunk: unknown) => {
        if (
          receivedHandshake ||
          !(chunk instanceof Uint8Array) ||
          chunk.byteLength !== 1 ||
          chunk[0] !== 1
        ) {
          reject("Invalid SSH sync stdin handshake.");
          return;
        }
        receivedHandshake = true;
        // Let an already-ending stream report its EOF before dispatching provider work.
        admission = setImmediate(() => {
          if (isClosed()) onClose();
          else Deferred.doneUnsafe(ready, Effect.void);
        });
      };
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          stdin.on("end", onClose);
          stdin.on("close", onClose);
          stdin.on("error", onError);
          stdin.on("data", onData);
          if (isClosed()) onClose();
          else stdin.resume();
        }),
        () =>
          Effect.sync(() => {
            if (admission !== undefined) clearImmediate(admission);
            stdin.off("data", onData);
            stdin.off("end", onClose);
            stdin.off("close", onClose);
            stdin.off("error", onError);
            stdin.pause();
          })
      );
      return yield* Effect.raceFirst(
        Deferred.await(disconnected),
        Deferred.await(ready).pipe(Effect.andThen(sync))
      );
    })
  );
}

function recordBytes(value: string): Uint8Array {
  const bytes = new TextEncoder().encode(value);
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_CURRENT_MAIN_RECORD_BYTES)
    throw new Error("Current-main JSON must be nonempty and within the protocol byte limit.");
  return bytes;
}

/** Mode-specific native relationships refuse mixed or incomplete check requests before startup. */
export const checkFlags = {
  json: Flags.boolean(),
  ...workspaceFlags,
  event: Flags.custom<"pull_request" | "merge_group">({
    allowStdin: false,
    options: ["pull_request", "merge_group"],
    description: "Trusted CI event that supplied the tested result",
    async parse(value) {
      if (value === "pull_request" || value === "merge_group") return value;
      throw new Error("Expected pull_request or merge_group.");
    },
  })(),
  "event-base-commit": scalar(parseGitCommitId)({
    description: "Exact base commit from the CI event",
  }),
  "tested-commit": scalar(parseGitCommitId)({ description: "Exact tested result commit from CI" }),
  "current-main-commit": scalar(parseGitCommitId)({
    description: "Current main commit independently observed by trusted CI",
  }),
  "pr-head-commit": scalar(parseGitCommitId)({ description: "Exact pull request head commit" }),
  plugin: pluginFlag({ exclusive: ["complete-set"] }),
  "complete-set": Flags.boolean({ exclusive: ["plugin"] }),
  member: pluginFlag({ multiple: true, multipleNonGreedy: true }),
  "current-main-body-json": Flags.custom<CurrentMainInput>({
    allowStdin: false,
    exclusive: ["current-main-record-json"],
    async parse(value) {
      const body: unknown = JSON.parse(new TextDecoder().decode(recordBytes(value)));
      const input = parseCurrentMainRecordInput({ kind: "encode-body", body });
      if (input === undefined) throw new Error("Invalid current-main body.");
      return input;
    },
  })(),
  "current-main-record-json": Flags.custom<CurrentMainInput>({
    allowStdin: false,
    exclusive: ["current-main-body-json"],
    async parse(value) {
      return { kind: "validate-record", bytes: recordBytes(value) };
    },
  })(),
  mode: Flags.custom<ParsedMode>({
    required: true,
    allowStdin: false,
    options: [...CHECK_MODES],
    async parse(value) {
      const kind = value as ModeName;
      return kind === "release-input-record"
        ? { kind, input: await readReleaseInput(process.stdin, process.stdin.isTTY) }
        : { kind };
    },
    relationships: [
      {
        type: "all",
        flags: domainFields.map((name) => ({
          name,
          when: async (flags) =>
            requiredByMode[modeName(flags)].includes(name) ||
            (name === "pr-head-commit" &&
              modeName(flags) === "current-main-transition" &&
              flags.event === "pull_request"),
        })),
      },
      {
        type: "none",
        flags: domainFields.map((name) => ({
          name,
          when: async (flags) =>
            !allowedByMode[modeName(flags)].includes(name) ||
            (name === "pr-head-commit" && flags.event === "merge_group"),
        })),
      },
      {
        type: "some",
        flags: [
          ...["plugin", "complete-set"].map((name) => ({
            name,
            when: async (flags: Record<string, unknown>) => modeName(flags) === "release",
          })),
          ...["current-main-body-json", "current-main-record-json"].map((name) => ({
            name,
            when: async (flags: Record<string, unknown>) =>
              modeName(flags) === "current-main-record",
          })),
          {
            name: "mode",
            when: async (flags) =>
              modeName(flags) !== "release" && modeName(flags) !== "current-main-record",
          },
        ],
      },
    ],
  })(),
};
