import type { NativeMarketplaceSource } from "@habitat-ai/resource-native-agent-provider";
import {
  boundOmittedMcpServerName,
  PluginVersionSchema,
  projectAntigravityPluginBundle,
} from "@habitat-ai/resource-native-agent-provider";
import {
  observePluginRuntime,
  pluginRuntimeDeclaredHookPaths,
  pluginRuntimeFileNeedsBytes,
} from "@habitat-ai/resource-native-agent-provider/plugin-runtime";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { Value } from "typebox/value";
import {
  MAX_PAYLOAD_ENTRIES_PER_MEMBER,
  type PayloadEntry,
} from "../../../../model/dto/agent-plugin-payload";
import type { SourceEligibilityIssue } from "../../../../model/dto/content-workspace";
import { MAX_OWNERSHIP_CLAIMS } from "../../../../model/dto/distribution-ownership";
import type {
  DerivedReleaseSelection,
  ReleaseDerivationFailure,
} from "../../../../model/dto/release-derivation";
import { payloadEntryBytes } from "../../../../model/policy/agent-plugin-payload";
import { contentDigest } from "../../../../model/policy/release-digest";
import { parseReleaseRelativePath } from "../../../../model/policy/release-identity";
import type {
  ProviderIssue,
  ProviderIssueCode,
  ProviderSelectionPin,
  SelectedContentObservation,
} from "../dto/provider-lifecycle";
import type {
  SelectedContent,
  SelectedContentFile,
  SelectedContentIssueCode,
  SelectedContentMember,
  SelectedContentResolution,
  SelectedHostMcpServer,
} from "../dto/selected-content";
import {
  HostMcpServerNameSchema,
  HostMcpServerUrlSchema,
  MAX_HOST_MCP_SERVERS,
  SelectedContentSchema,
} from "../dto/selected-content";

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });
const utf8Encoder = new TextEncoder();

/** Raw manifest bytes inspected to derive host-scoped HTTP MCP servers for one plugin. */
export interface PluginHostMcpFileInputs {
  readonly pluginId: SelectedContentMember["pluginId"];
  readonly packageJsonBytes?: Uint8Array;
  readonly claudeManifestBytes?: Uint8Array;
  readonly codexManifestBytes?: Uint8Array;
  readonly mcpConfigBytes?: Uint8Array;
}

/** Deterministic extraction result for one plugin's host-scoped HTTP MCP declarations. */
export type ExtractedPluginHostMcpServers =
  | Readonly<{ ok: true; servers: readonly SelectedHostMcpServer[] }>
  | Readonly<{ ok: false; detail: string }>;

type ProviderSelectionResolution =
  | Readonly<{ kind: "Selected"; content: SelectedContent }>
  | Readonly<{ kind: "Rejected"; issues: readonly ProviderIssue[] }>;

interface SelectedContentConstructionInput {
  readonly derivation: DerivedReleaseSelection;
  readonly selectionKind: SelectedContent["selectionKind"];
  readonly marketplace: SelectedContent["marketplace"];
}

/**
 * Projects service-owned release derivation into Provider-selected content.
 *
 * @remarks
 * Release membership, payload binding, and release-set construction are
 * complete before this policy runs. This module adds only provider marketplace
 * identity and the member facts needed for native observation.
 */
export function constructSelectedContent(
  input: SelectedContentConstructionInput
): SelectedContentResolution {
  const firstRelease = input.derivation.releases[0];
  if (firstRelease === undefined) {
    return selectedContentRejected(
      "ReleaseConstructionFailed",
      "Release derivation did not produce a selected member."
    );
  }
  const releaseSet = input.derivation.releaseSet;
  if (input.selectionKind === "targeted" && releaseSet !== undefined) {
    return selectedContentRejected(
      "ReleaseConstructionFailed",
      "Release derivation does not match the Provider selection kind."
    );
  }
  const repositoryUrl =
    input.marketplace.source.kind === "git" ? input.marketplace.source.repositoryUrl : null;
  const members: SelectedContentMember[] = [];
  const hostMcpServers: SelectedHostMcpServer[] = [];
  for (const release of input.derivation.releases) {
    const body = release.body;
    const antigravity = deriveAntigravityBundleFacts(release.payload.entries, repositoryUrl);
    const packageEntry = release.payload.entries.find((entry) => entry.path === "package.json");
    const claudeEntry = release.payload.entries.find(
      (entry) => entry.path === ".claude-plugin/plugin.json"
    );
    const codexEntry = release.payload.entries.find(
      (entry) => entry.path === ".codex-plugin/plugin.json"
    );
    const mcpEntry = release.payload.entries.find((entry) => entry.path === ".mcp.json");
    const claudeManifestBytes =
      claudeEntry === undefined ? undefined : payloadEntryBytes(claudeEntry);
    const claudeVersion = claudeManifestBytes && parseUtf8JsonRecord(claudeManifestBytes)?.version;
    const codexManifestBytes = codexEntry === undefined ? undefined : payloadEntryBytes(codexEntry);
    const extracted = extractPluginHostMcpServers({
      pluginId: body.pluginId,
      packageJsonBytes: packageEntry === undefined ? undefined : payloadEntryBytes(packageEntry),
      claudeManifestBytes,
      codexManifestBytes,
      mcpConfigBytes: mcpEntry === undefined ? undefined : payloadEntryBytes(mcpEntry),
    });
    if (!extracted.ok) {
      return selectedContentRejected("DesiredContentInvalid", extracted.detail, body.pluginId);
    }
    hostMcpServers.push(...extracted.servers);
    const hookPaths = new Set([
      ...pluginRuntimeDeclaredHookPaths("codex", codexManifestBytes),
      ...pluginRuntimeDeclaredHookPaths("claude", claudeManifestBytes),
    ]);
    const entries = new Map(
      release.payload.entries.map(
        (entry) =>
          [
            entry.path,
            hookPaths.has(entry.path) ||
            pluginRuntimeFileNeedsBytes("codex", entry.path) ||
            pluginRuntimeFileNeedsBytes("claude", entry.path)
              ? payloadEntryBytes(entry)
              : new Uint8Array(),
          ] as const
      )
    );
    members.push(
      Object.freeze({
        pluginId: body.pluginId,
        ...(Value.Check(PluginVersionSchema, claudeVersion) ? { claudeVersion } : {}),
        aliases: [...body.aliases],
        payloadDigest: body.payloadDigest,
        releaseDigest: release.releaseDigest,
        manifest: body.payloadManifest.map((entry) => Object.freeze({ ...entry })),
        runtime: Object.freeze({
          codex: observePluginRuntime("codex", body.pluginId, entries),
          claude: observePluginRuntime("claude", body.pluginId, entries),
        }),
        antigravityManifest: antigravity.manifest,
        ...(antigravity.projectionError === undefined
          ? {}
          : { antigravityProjectionError: antigravity.projectionError }),
        antigravityOmittedMcpServers: antigravity.omittedMcpServers,
      })
    );
  }
  hostMcpServers.sort(
    (left, right) =>
      compareText(left.name, right.name) || compareText(left.ownerPluginId, right.ownerPluginId)
  );
  const releaseBody = firstRelease.body;
  const common = Object.freeze({
    contentAuthority: releaseBody.contentAuthority,
    repositoryIdentity: releaseBody.sourceRepository,
    sourceCommit: releaseBody.sourceCommit,
    sourceTree: releaseBody.sourceTree,
    releaseInputDigest: releaseBody.releaseInputDigest,
    marketplace: input.marketplace,
    members: Object.freeze(members),
    hostMcpServers: Object.freeze(hostMcpServers),
  });
  if (input.selectionKind === "targeted") {
    return Object.freeze({
      kind: "Selected",
      content: Object.freeze({
        ...common,
        selectionKind: "targeted",
        releaseSetDigest: null,
      }),
    });
  }
  if (releaseSet === undefined) {
    return selectedContentRejected(
      "ReleaseConstructionFailed",
      "Release derivation does not match the Provider selection kind."
    );
  }
  return Object.freeze({
    kind: "Selected",
    content: Object.freeze({
      ...common,
      selectionKind: "complete-set",
      releaseSetDigest: releaseSet.releaseSetDigest,
    }),
  });
}

/** Maps neutral service derivation failures into Provider selection vocabulary. */
export function selectedContentFromReleaseDerivationFailure(
  failure: ReleaseDerivationFailure
): Extract<SelectedContentResolution, { kind: "Rejected" }> {
  switch (failure.reason) {
    case "InvalidSelection":
      return selectedContentRejected(
        "SelectionMismatch",
        "Selected plugin identities are empty or duplicated."
      );
    case "UndeclaredMember":
      return selectedContentRejected(
        "SelectionMismatch",
        `Selected plugin ${failure.pluginId} is not declared.`
      );
    case "MissingPayload":
      return selectedContentRejected(
        "SourceIneligible",
        `Verified payload is absent for ${failure.pluginId}.`
      );
    case "InvalidRelease":
      return selectedContentRejected(
        "ReleaseConstructionFailed",
        `Release construction failed for ${failure.pluginId}: ${failure.issueCodes.join(",")}.`
      );
    case "InvalidReleaseSet":
      return selectedContentRejected(
        "ReleaseConstructionFailed",
        `Complete release-set construction failed: ${failure.issueCodes.join(",")}.`
      );
  }
}

/** Maps concrete clean-source refusals into Provider selection vocabulary. */
export function selectedContentFromSourceIssues(
  issues: readonly SourceEligibilityIssue[]
): Extract<SelectedContentResolution, { kind: "Rejected" }> {
  return selectedContentRejected(
    "SourceIneligible",
    issues.length === 0
      ? "Source eligibility failed without a diagnostic."
      : issues.map((issue) => `${issue.code}: ${issue.detail}`).join("; ")
  );
}

/** Closes selected-content resolution into the public Provider issue vocabulary. */
export function providerSelectionResolution(
  resolved: Extract<SelectedContentResolution, { kind: "Rejected" }>
): Extract<ProviderSelectionResolution, { kind: "Rejected" }>;
export function providerSelectionResolution(
  resolved: SelectedContentResolution
): ProviderSelectionResolution;
export function providerSelectionResolution(
  resolved: SelectedContentResolution
): ProviderSelectionResolution {
  if (resolved.kind === "Rejected") {
    return {
      kind: "Rejected",
      issues: Object.freeze(
        resolved.issues.map((issue) =>
          issue.code === "DesiredContentInvalid"
            ? providerIssue("DesiredContentInvalid", issue.detail, issue.pluginId)
            : providerIssue("SelectionRejected", `${issue.code}: ${issue.detail}`, issue.pluginId)
        )
      ),
    };
  }
  const issues = validateSelectedContent(resolved.content);
  return issues.length === 0
    ? { kind: "Selected", content: resolved.content }
    : { kind: "Rejected", issues: Object.freeze(issues.slice(0, 256)) };
}

/** Constructs one bounded selected-content refusal. */
export function selectedContentRejected(
  code: SelectedContentIssueCode,
  detail: string,
  pluginId?: SelectedContentMember["pluginId"]
): Extract<SelectedContentResolution, { kind: "Rejected" }> {
  const issue = Object.freeze({
    code,
    detail: boundedDetail(detail),
    ...(pluginId === undefined ? {} : { pluginId }),
  });
  const issues: [typeof issue, ...(typeof issue)[]] = [issue];
  return Object.freeze({
    kind: "Rejected",
    issues: Object.freeze(issues),
  });
}

export function providerIssue(
  code: ProviderIssueCode,
  detail: string,
  pluginId?: ProviderIssue["pluginId"]
): ProviderIssue {
  const issue = {
    code,
    detail: boundedDetail(detail),
    ...(pluginId === undefined ? {} : { pluginId }),
  };
  return Object.freeze(issue);
}

export function validateSelectedContent(content: SelectedContent): readonly ProviderIssue[] {
  const issues: ProviderIssue[] = [];
  if (!Value.Check(SelectedContentSchema, content)) {
    return Object.freeze([
      providerIssue(
        "DesiredContentInvalid",
        "Selected content does not match its TypeBox contract."
      ),
    ]);
  }
  if (!isCanonicalDistinctOrder(content.members.map((member) => member.pluginId))) {
    issues.push(
      providerIssue(
        "DesiredContentInvalid",
        "Selected plugin identities must be distinct and canonically ordered."
      )
    );
  }
  const ownershipClaimCount = content.members.reduce(
    (total, member) => total + member.aliases.length,
    0
  );
  if (ownershipClaimCount > MAX_OWNERSHIP_CLAIMS) {
    issues.push(
      providerIssue(
        "DesiredContentInvalid",
        "Selected ownership aliases exceed the aggregate ownership bound."
      )
    );
  }
  const ownedNames = new Map<string, string>();
  for (const member of content.members) {
    if (!isCanonicalDistinctOrder(member.aliases)) {
      issues.push(
        providerIssue(
          "DesiredContentInvalid",
          "Selected aliases must be distinct and canonically ordered.",
          member.pluginId
        )
      );
    }
    if (!isCanonicalDistinctOrder(member.manifest.map((file) => file.path))) {
      issues.push(
        providerIssue(
          "DesiredContentInvalid",
          "Selected manifest paths must be distinct and canonically ordered.",
          member.pluginId
        )
      );
    }
    if (member.manifest.some((file) => !parseReleaseRelativePath(file.path).ok)) {
      issues.push(
        providerIssue(
          "DesiredContentInvalid",
          "Selected manifest paths must be canonical release-relative paths.",
          member.pluginId
        )
      );
    }
    if (member.antigravityManifest !== null) {
      if (!isCanonicalDistinctOrder(member.antigravityManifest.map((file) => file.path))) {
        issues.push(
          providerIssue(
            "DesiredContentInvalid",
            "Selected Antigravity manifest paths must be distinct and canonically ordered.",
            member.pluginId
          )
        );
      }
      if (member.antigravityManifest.some((file) => !parseReleaseRelativePath(file.path).ok)) {
        issues.push(
          providerIssue(
            "DesiredContentInvalid",
            "Selected Antigravity manifest paths must be canonical release-relative paths.",
            member.pluginId
          )
        );
      }
    }
    if (!isCanonicalDistinctOrder(member.antigravityOmittedMcpServers.map((entry) => entry.name))) {
      issues.push(
        providerIssue(
          "DesiredContentInvalid",
          "Selected Antigravity omitted MCP server names must be distinct and canonically ordered.",
          member.pluginId
        )
      );
    }
    collectOwnedName(ownedNames, member.pluginId, member.pluginId, issues);
    for (const alias of member.aliases)
      collectOwnedName(ownedNames, alias, member.pluginId, issues);
  }
  const memberIds = new Set<string>(content.members.map((member) => member.pluginId));
  if (content.hostMcpServers.length > MAX_HOST_MCP_SERVERS) {
    issues.push(
      providerIssue(
        "DesiredContentInvalid",
        "Selected host MCP servers exceed the aggregate protocol bound."
      )
    );
  }
  const mcpOwners = new Map<string, SelectedContentMember["pluginId"]>();
  for (const [index, server] of content.hostMcpServers.entries()) {
    if (index > 0 && compareText(content.hostMcpServers[index - 1]!.name, server.name) > 0) {
      issues.push(
        providerIssue(
          "DesiredContentInvalid",
          "Selected host MCP servers must be canonically ordered.",
          server.ownerPluginId
        )
      );
    }
    if (!memberIds.has(server.ownerPluginId)) {
      issues.push(
        providerIssue(
          "DesiredContentInvalid",
          `Host MCP server ${server.name} references undeclared owner plugin ${server.ownerPluginId}.`,
          server.ownerPluginId
        )
      );
    }
    if (parseCanonicalLoopbackHttpUrl(server.url) !== server.url) {
      issues.push(
        providerIssue(
          "DesiredContentInvalid",
          `Host MCP server ${server.name} must declare a canonical loopback HTTP URL.`,
          server.ownerPluginId
        )
      );
    }
    const existingOwner = mcpOwners.get(server.name);
    if (existingOwner !== undefined) {
      issues.push(
        providerIssue(
          "DesiredContentInvalid",
          `Host MCP server ${server.name} is declared by both ${existingOwner} and ${server.ownerPluginId}.`,
          server.ownerPluginId
        )
      );
    } else {
      mcpOwners.set(server.name, server.ownerPluginId);
    }
  }
  return Object.freeze(issues);
}

/**
 * Computes one reusable SHA-256 selection pin matching `sameSelectedContent` semantics for a
 * governed Git-sourced complete-set selection (binding release-set digest, marketplace identity,
 * repository URL, native tag revision, and sparse paths).
 */
export function selectedContentPin(content: SelectedContent): ProviderSelectionPin | undefined {
  if (content.releaseSetDigest === null || content.marketplace.source.kind !== "git") {
    return undefined;
  }
  const canonical = JSON.stringify({
    marketplaceIdentity: content.marketplace.identity,
    releaseSetDigest: content.releaseSetDigest,
    repositoryUrl: content.marketplace.source.repositoryUrl,
    revision: content.marketplace.source.revision,
    sparsePaths: content.marketplace.source.sparsePaths,
  });
  return `sp1_${bytesToHex(sha256(utf8Encoder.encode(canonical)))}`;
}

export function selectedContentObservation(content: SelectedContent): SelectedContentObservation {
  const [firstPluginId, ...remainingPluginIds] = content.members.map((member) => member.pluginId);
  if (firstPluginId === undefined) {
    throw new Error("Selected content must contain at least one member");
  }
  const pluginIds: SelectedContentObservation["pluginIds"] = Object.freeze([
    firstPluginId,
    ...remainingPluginIds,
  ]);
  const selectionPin = selectedContentPin(content);
  const sourceRef =
    content.marketplace.source.kind === "git"
      ? `refs/tags/${content.marketplace.source.revision}`
      : undefined;
  return Object.freeze({
    repositoryIdentity: content.repositoryIdentity,
    sourceCommit: content.sourceCommit,
    sourceTree: content.sourceTree,
    releaseInputDigest: content.releaseInputDigest,
    releaseSetDigest: content.releaseSetDigest,
    ...(sourceRef === undefined ? {} : { sourceRef }),
    ...(selectionPin === undefined ? {} : { selectionPin }),
    pluginIds,
  });
}

export function sameSelectedContent(left: SelectedContent, right: SelectedContent): boolean {
  return (
    left.selectionKind === right.selectionKind &&
    left.contentAuthority === right.contentAuthority &&
    left.repositoryIdentity === right.repositoryIdentity &&
    left.sourceCommit === right.sourceCommit &&
    left.sourceTree === right.sourceTree &&
    left.releaseInputDigest === right.releaseInputDigest &&
    left.releaseSetDigest === right.releaseSetDigest &&
    sameMarketplaceSource(left.marketplace.source, right.marketplace.source) &&
    left.marketplace.identity === right.marketplace.identity &&
    sameMembers(left.members, right.members) &&
    sameHostMcpServers(left.hostMcpServers, right.hostMcpServers)
  );
}

/**
 * Canonicalizes a credential-free loopback HTTP URL (`127.0.0.1`, `localhost`, or `[::1]`) with an
 * explicit non-default port (`1`–`65535`, excluding port `80`), returning `undefined` when the
 * input is non-loopback, portless, or non-canonical.
 */
export function parseCanonicalLoopbackHttpUrl(value: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return undefined;
  }
  if (
    parsed.protocol !== "http:" ||
    (parsed.hostname !== "127.0.0.1" &&
      parsed.hostname !== "localhost" &&
      parsed.hostname !== "[::1]") ||
    parsed.port === "" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.search !== "" ||
    parsed.hash !== "" ||
    !parsed.pathname.startsWith("/")
  ) {
    return undefined;
  }
  const port = Number(parsed.port);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) return undefined;
  const canonical = parsed.toString();
  if (value !== canonical && `${value}/` !== canonical) return undefined;
  return Value.Check(HostMcpServerUrlSchema, canonical) ? canonical : undefined;
}

/**
 * Extracts deterministic host-scoped loopback HTTP MCP server declarations from one plugin's
 * curated `package.json` (`rawr.pluginContent.hostMcpServers`), rejecting malformed entries or
 * colliding plugin-level MCP server declarations.
 */
export function extractPluginHostMcpServers(
  input: PluginHostMcpFileInputs
): ExtractedPluginHostMcpServers {
  if (input.packageJsonBytes === undefined) {
    return Object.freeze({ ok: true, servers: Object.freeze([]) });
  }
  const parsedPackage = parseUtf8JsonRecord(input.packageJsonBytes);
  if (parsedPackage === undefined) {
    return Object.freeze({
      ok: false,
      detail: `Plugin ${input.pluginId} package.json must be a valid UTF-8 JSON object.`,
    });
  }
  if (!Object.hasOwn(parsedPackage, "rawr") || Reflect.get(parsedPackage, "rawr") === undefined) {
    return Object.freeze({ ok: true, servers: Object.freeze([]) });
  }
  const rawr = Reflect.get(parsedPackage, "rawr");
  if (!isPlainRecord(rawr)) {
    return Object.freeze({
      ok: false,
      detail: `Plugin ${input.pluginId} package.json rawr field must be a JSON object.`,
    });
  }
  if (!Object.hasOwn(rawr, "pluginContent") || Reflect.get(rawr, "pluginContent") === undefined) {
    return Object.freeze({ ok: true, servers: Object.freeze([]) });
  }
  const pluginContent = Reflect.get(rawr, "pluginContent");
  if (!isPlainRecord(pluginContent)) {
    return Object.freeze({
      ok: false,
      detail: `Plugin ${input.pluginId} package.json rawr.pluginContent must be a JSON object.`,
    });
  }
  if (
    !Object.hasOwn(pluginContent, "hostMcpServers") ||
    Reflect.get(pluginContent, "hostMcpServers") === undefined
  ) {
    return Object.freeze({ ok: true, servers: Object.freeze([]) });
  }
  const rawServers = Reflect.get(pluginContent, "hostMcpServers");
  if (!isPlainRecord(rawServers)) {
    return Object.freeze({
      ok: false,
      detail: `Plugin ${input.pluginId} package.json rawr.pluginContent.hostMcpServers must be a JSON object.`,
    });
  }
  const entries = Object.entries(rawServers).sort(([left], [right]) => compareText(left, right));
  if (entries.length > MAX_HOST_MCP_SERVERS) {
    return Object.freeze({
      ok: false,
      detail: `Plugin ${input.pluginId} package.json rawr.pluginContent.hostMcpServers exceeds the host MCP server limit.`,
    });
  }

  const servers: SelectedHostMcpServer[] = [];
  for (const [name, rawEntry] of entries) {
    if (!Value.Check(HostMcpServerNameSchema, name)) {
      return Object.freeze({
        ok: false,
        detail: `Plugin ${input.pluginId} hostMcpServers key ${name} must match ^[a-z0-9][a-z0-9_-]*$.`,
      });
    }
    if (
      !isPlainRecord(rawEntry) ||
      Object.keys(rawEntry).some((key) => key !== "type" && key !== "url")
    ) {
      return Object.freeze({
        ok: false,
        detail: `Plugin ${input.pluginId} hostMcpServers entry ${name} must be a JSON object with only type and url.`,
      });
    }
    if (Reflect.get(rawEntry, "type") !== "http") {
      return Object.freeze({
        ok: false,
        detail: `Plugin ${input.pluginId} hostMcpServers entry ${name} must declare type "http".`,
      });
    }
    const rawUrl = Reflect.get(rawEntry, "url");
    if (typeof rawUrl !== "string") {
      return Object.freeze({
        ok: false,
        detail: `Plugin ${input.pluginId} hostMcpServers entry ${name} must declare a string url.`,
      });
    }
    const canonicalUrl = parseCanonicalLoopbackHttpUrl(rawUrl);
    if (canonicalUrl === undefined) {
      return Object.freeze({
        ok: false,
        detail: `Plugin ${input.pluginId} hostMcpServers entry ${name} requires a canonical loopback HTTP URL with an explicit non-default port.`,
      });
    }
    servers.push(
      Object.freeze({
        name,
        url: canonicalUrl,
        ownerPluginId: input.pluginId,
      })
    );
  }

  if (servers.length > 0) {
    const declaredNames = new Set(servers.map((server) => server.name));
    const conflict = findPluginManifestMcpConflict(input, declaredNames);
    if (conflict !== undefined) {
      return Object.freeze({ ok: false, detail: conflict });
    }
  }

  return Object.freeze({ ok: true, servers: Object.freeze(servers) });
}

function findPluginManifestMcpConflict(
  input: PluginHostMcpFileInputs,
  declaredHostNames: ReadonlySet<string>
): string | undefined {
  if (input.mcpConfigBytes !== undefined) {
    const parsedMcp = parseUtf8JsonRecord(input.mcpConfigBytes);
    if (parsedMcp === undefined) {
      return `Plugin ${input.pluginId} .mcp.json must be a valid UTF-8 JSON object.`;
    }
    if (Object.hasOwn(parsedMcp, "mcpServers")) {
      const mcpServers = Reflect.get(parsedMcp, "mcpServers");
      if (!isPlainRecord(mcpServers)) {
        return `Plugin ${input.pluginId} .mcp.json mcpServers must be a JSON object.`;
      }
      for (const name of Object.keys(mcpServers)) {
        if (declaredHostNames.has(name)) {
          return `Plugin ${input.pluginId} declares MCP server ${name} in both package.json rawr.pluginContent.hostMcpServers and .mcp.json.`;
        }
      }
    }
  }
  for (const [label, bytes] of [
    [".claude-plugin/plugin.json", input.claudeManifestBytes],
    [".codex-plugin/plugin.json", input.codexManifestBytes],
  ] as const) {
    if (bytes === undefined) continue;
    const parsed = parseUtf8JsonRecord(bytes);
    if (parsed === undefined) {
      return `Plugin ${input.pluginId} ${label} must be a valid UTF-8 JSON object.`;
    }
    if (!Object.hasOwn(parsed, "mcpServers")) continue;
    const rawMcpServers = Reflect.get(parsed, "mcpServers");
    if (rawMcpServers === undefined) continue;
    if (isPlainRecord(rawMcpServers)) {
      for (const name of Object.keys(rawMcpServers)) {
        if (declaredHostNames.has(name)) {
          return `Plugin ${input.pluginId} declares MCP server ${name} in both package.json rawr.pluginContent.hostMcpServers and ${label}.`;
        }
      }
      continue;
    }
    const paths =
      typeof rawMcpServers === "string"
        ? [rawMcpServers]
        : Array.isArray(rawMcpServers) && rawMcpServers.every((item) => typeof item === "string")
          ? rawMcpServers
          : null;
    if (paths === null || paths.some((entry) => entry !== "./.mcp.json" && entry !== ".mcp.json")) {
      return `Plugin ${input.pluginId} ${label} declares non-inline mcpServers alongside package.json rawr.pluginContent.hostMcpServers.`;
    }
  }
  return undefined;
}

function parseUtf8JsonRecord(bytes: Uint8Array): Record<string, unknown> | undefined {
  let candidate: unknown;
  try {
    candidate = JSON.parse(utf8Decoder.decode(bytes));
  } catch {
    return undefined;
  }
  return isPlainRecord(candidate) ? candidate : undefined;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function collectOwnedName(
  owners: Map<string, string>,
  name: string,
  pluginId: SelectedContentMember["pluginId"],
  issues: ProviderIssue[]
): void {
  const existing = owners.get(name);
  if (existing !== undefined && existing !== pluginId) {
    issues.push(
      providerIssue(
        "DesiredContentInvalid",
        `Plugin ownership name ${name} is declared by both ${existing} and ${pluginId}.`,
        pluginId
      )
    );
    return;
  }
  owners.set(name, pluginId);
}

function sameMarketplaceSource(
  left: NativeMarketplaceSource,
  right: NativeMarketplaceSource
): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === "local" && right.kind === "local") return left.root === right.root;
  if (left.kind !== "git" || right.kind !== "git") return false;
  return (
    left.repositoryUrl === right.repositoryUrl &&
    left.revision === right.revision &&
    sameTextArray(left.sparsePaths, right.sparsePaths)
  );
}

function sameMembers(
  left: readonly SelectedContentMember[],
  right: readonly SelectedContentMember[]
): boolean {
  return (
    left.length === right.length &&
    left.every((member, index) => {
      const other = right[index];
      return (
        other !== undefined &&
        member.pluginId === other.pluginId &&
        member.payloadDigest === other.payloadDigest &&
        member.releaseDigest === other.releaseDigest &&
        sameTextArray(member.aliases, other.aliases) &&
        sameSelectedContentManifest(member.manifest, other.manifest) &&
        ((member.antigravityManifest === null && other.antigravityManifest === null) ||
          (member.antigravityManifest !== null &&
            other.antigravityManifest !== null &&
            sameSelectedContentManifest(member.antigravityManifest, other.antigravityManifest))) &&
        member.antigravityProjectionError === other.antigravityProjectionError &&
        sameOmittedMcpServers(
          member.antigravityOmittedMcpServers,
          other.antigravityOmittedMcpServers
        )
      );
    })
  );
}

function deriveAntigravityBundleFacts(
  entries: readonly PayloadEntry[],
  repositoryUrl: string | null
): Readonly<{
  manifest: readonly SelectedContentFile[] | null;
  projectionError?: string;
  omittedMcpServers: SelectedContentMember["antigravityOmittedMcpServers"];
}> {
  const projected = projectAntigravityPluginBundle({
    entries: entries.map((entry) => ({
      path: entry.path,
      mode: entry.mode,
      bytes: payloadEntryBytes(entry),
    })),
    repositoryUrl,
  });
  if (!projected.ok) {
    return Object.freeze({
      manifest: null,
      projectionError: boundedDetail(projected.detail),
      omittedMcpServers: Object.freeze([]),
    });
  }
  if (projected.entries.length === 0 || projected.entries.length > MAX_PAYLOAD_ENTRIES_PER_MEMBER) {
    return Object.freeze({ manifest: null, omittedMcpServers: Object.freeze([]) });
  }
  const files: SelectedContentFile[] = [];
  for (const entry of projected.entries) {
    const parsedPath = parseReleaseRelativePath(entry.path);
    if (!parsedPath.ok) {
      return Object.freeze({ manifest: null, omittedMcpServers: Object.freeze([]) });
    }
    files.push(
      Object.freeze({
        path: parsedPath.value,
        mode: entry.mode,
        byteLength: entry.bytes.byteLength,
        contentDigest: contentDigest(entry.bytes),
      })
    );
  }
  files.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  if (!isCanonicalDistinctOrder(files.map((file) => file.path))) {
    return Object.freeze({ manifest: null, omittedMcpServers: Object.freeze([]) });
  }
  const normalizedOmitted = projected.omittedMcpServers
    .map((item) =>
      Object.freeze({ name: boundOmittedMcpServerName(item.name), reason: item.reason })
    )
    .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
  const distinctOmitted: {
    readonly name: string;
    readonly reason: SelectedContentMember["antigravityOmittedMcpServers"][number]["reason"];
  }[] = [];
  const seenOmittedNames = new Set<string>();
  for (const item of normalizedOmitted) {
    if (seenOmittedNames.has(item.name)) continue;
    seenOmittedNames.add(item.name);
    distinctOmitted.push(item);
    if (distinctOmitted.length >= MAX_PAYLOAD_ENTRIES_PER_MEMBER) break;
  }
  const omittedMcpServers = Object.freeze(distinctOmitted);
  return Object.freeze({
    manifest: Object.freeze(files),
    omittedMcpServers,
  });
}

function sameOmittedMcpServers(
  left: SelectedContentMember["antigravityOmittedMcpServers"],
  right: SelectedContentMember["antigravityOmittedMcpServers"]
): boolean {
  return (
    left.length === right.length &&
    left.every((entry, index) => {
      const other = right[index];
      return other !== undefined && entry.name === other.name && entry.reason === other.reason;
    })
  );
}

function sameSelectedContentManifest(
  left: readonly SelectedContentFile[],
  right: readonly SelectedContentFile[]
): boolean {
  return (
    left.length === right.length &&
    left.every((entry, index) => {
      const other = right[index];
      return (
        other !== undefined &&
        entry.path === other.path &&
        entry.mode === other.mode &&
        entry.byteLength === other.byteLength &&
        entry.contentDigest === other.contentDigest
      );
    })
  );
}

function sameTextArray(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function sameHostMcpServers(
  left: readonly SelectedHostMcpServer[],
  right: readonly SelectedHostMcpServer[]
): boolean {
  return (
    left.length === right.length &&
    left.every((server, index) => {
      const other = right[index];
      return (
        other !== undefined &&
        server.name === other.name &&
        server.url === other.url &&
        server.ownerPluginId === other.ownerPluginId
      );
    })
  );
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function isCanonicalDistinctOrder(values: readonly string[]): boolean {
  for (let index = 1; index < values.length; index += 1) {
    if (values[index - 1]! >= values[index]!) return false;
  }
  return true;
}

function boundedDetail(detail: string): string {
  if (detail.length <= 4_096) return detail;
  return `${detail.slice(0, 4_080)}...[truncated]`;
}
