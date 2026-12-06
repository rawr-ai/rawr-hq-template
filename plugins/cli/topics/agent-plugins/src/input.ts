import type { Client } from "@habitat-ai/agent-plugin-lifecycle-service/client";
import type { ParsedChannelTarget, ParsedRemotePath, ParsedRemoteWorkspace } from "./flags.js";

type CleanWorkspace = Parameters<Client["releases"]["check"]>[0]["contentWorkspace"];
type StagedWorkspace = Extract<
  Parameters<Client["releases"]["checkRepository"]>[0],
  { kind: "staged" }
>["contentWorkspace"];

/** Native required/relationship validation supplies these fields before startup. */
export function required<T>(value: T | undefined): T {
  if (value === undefined)
    throw new TypeError("Native command admission omitted a required value.");
  return value;
}

type WorkspaceFlags = {
  readonly "content-workspace"?: string;
  readonly "repository-identity"?: CleanWorkspace["repositoryIdentity"];
  readonly "content-authority"?: CleanWorkspace["contentAuthority"];
  readonly "remote-name"?: string;
  readonly "remote-url"?: string;
  readonly ref?: string;
  readonly "release-input"?: CleanWorkspace["releaseInputPath"];
  readonly "plugin-root"?: CleanWorkspace["pluginRoot"];
  readonly "source-commit"?: CleanWorkspace["sourceCommit"];
  readonly "source-tree"?: CleanWorkspace["sourceTree"];
};

/** Projects admitted CLI values without observing or normalizing a workspace. */
export function stagedWorkspace(flags: WorkspaceFlags): StagedWorkspace {
  return {
    locator: required(flags["content-workspace"]),
    repositoryIdentity: required(flags["repository-identity"]),
    contentAuthority: required(flags["content-authority"]),
    remoteName: required(flags["remote-name"]),
    remoteUrl: required(flags["remote-url"]),
    refName: required(flags.ref),
    releaseInputPath: required(flags["release-input"]),
    pluginRoot: required(flags["plugin-root"]),
  };
}

/** Adds the explicit immutable Git binding required by clean-source operations. */
export function cleanWorkspace(flags: WorkspaceFlags): CleanWorkspace {
  return {
    ...stagedWorkspace(flags),
    sourceCommit: required(flags["source-commit"]),
    sourceTree: required(flags["source-tree"]),
  };
}

/** Adapts the separate current-main locator without selecting a channel or release. */
export function locator(
  flags: WorkspaceFlags
): Parameters<Client["providers"]["status"]>[0]["locator"] {
  return {
    workspacePath: required(flags["content-workspace"]),
    expectedRepositoryIdentity: required(flags["repository-identity"]),
  };
}

function sshEndpointKey(endpoint: Readonly<{ destination: string; port?: number }>): string {
  return endpoint.port === undefined
    ? endpoint.destination
    : `${endpoint.destination}:${endpoint.port}`;
}

/** Binds parsed local and SSH CLI targets to explicit remote workspaces and optional PATH prefixes. */
export function channelTargets(flags: {
  readonly target: readonly ParsedChannelTarget[];
  readonly "remote-workspace"?: readonly ParsedRemoteWorkspace[];
  readonly "remote-path"?: readonly ParsedRemotePath[];
}): Parameters<Client["providers"]["status"]>[0]["targets"] {
  const workspacesByEndpoint = new Map<string, string>();
  for (const entry of flags["remote-workspace"] ?? []) {
    const key = sshEndpointKey(entry);
    if (workspacesByEndpoint.has(key)) {
      throw new Error(`Duplicate --remote-workspace binding for SSH destination ${key}.`);
    }
    workspacesByEndpoint.set(key, entry.contentWorkspace);
  }
  const pathsByEndpoint = new Map<string, readonly string[]>();
  for (const entry of flags["remote-path"] ?? []) {
    const key = sshEndpointKey(entry);
    if (pathsByEndpoint.has(key)) {
      throw new Error(`Duplicate --remote-path binding for SSH destination ${key}.`);
    }
    pathsByEndpoint.set(key, entry.executableSearchPath);
  }
  const usedEndpoints = new Set<string>();
  const resolved = flags.target.map((entry) => {
    if (!("ssh" in entry)) return entry;
    const key = sshEndpointKey(entry.ssh);
    const contentWorkspace = workspacesByEndpoint.get(key);
    if (contentWorkspace === undefined) {
      throw new Error(
        `SSH target ${entry.provider}=ssh://${key}${entry.home} requires an explicit --remote-workspace ${key}=/abs/workspace.`
      );
    }
    usedEndpoints.add(key);
    const executableSearchPath = pathsByEndpoint.get(key);
    return {
      provider: entry.provider,
      home: entry.home,
      location: {
        kind: "ssh" as const,
        destination: entry.ssh.destination,
        ...(entry.ssh.port === undefined ? {} : { port: entry.ssh.port }),
        contentWorkspace,
        ...(executableSearchPath === undefined ? {} : { executableSearchPath }),
      },
    };
  });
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
  return resolved;
}

/** Projects only the caller-selected release mode. */
export function releaseMode(flags: {
  readonly plugin?: string;
  readonly "complete-set"?: boolean;
}): Parameters<Client["releases"]["check"]>[0]["mode"] {
  return flags["complete-set"] === true
    ? { kind: "complete-set" }
    : { kind: "targeted", pluginId: required(flags.plugin) };
}
