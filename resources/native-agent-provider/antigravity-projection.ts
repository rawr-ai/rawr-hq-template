const utf8Decoder = new TextDecoder("utf-8", { fatal: true });
const utf8Encoder = new TextEncoder();

const ANTIGRAVITY_LOGO_EXTENSIONS = [".png", ".svg", ".jpg", ".jpeg", ".webp"] as const;
const ANTIGRAVITY_HOOK_EVENTS = new Set([
  "SessionStart",
  "PreToolUse",
  "PostToolUse",
  "PreInvocation",
  "PostInvocation",
  "Stop",
]);

/** Describes one source file supplied to deterministic Antigravity bundle projection. */
export interface AntigravityBundleInputEntry {
  readonly path: string;
  readonly mode: 0o644 | 0o755;
  readonly bytes: Uint8Array;
}

/** Describes one deterministic file emitted for an Antigravity-native plugin bundle. */
export interface AntigravityProjectedEntry {
  readonly path: string;
  readonly mode: 0o644 | 0o755;
  readonly bytes: Uint8Array;
}

/** Reports either the canonically ordered projected bundle or a bounded refusal detail. */
export type AntigravityBundleProjectionResult =
  | Readonly<{
      ok: true;
      pluginName: string;
      entries: readonly AntigravityProjectedEntry[];
    }>
  | Readonly<{
      ok: false;
      detail: string;
    }>;

type JsonRecord = Readonly<Record<string, unknown>>;

/**
 * Deterministically projects a multi-provider plugin payload into an Antigravity-native bundle.
 *
 * @remarks
 * Both the Antigravity native provider's `addMarketplace` staging and the lifecycle service's
 * desired-content construction invoke this pure function with identical inputs so staged,
 * installed, and verified bytes agree bit-for-bit without sidecars inside installed plugins.
 */
export function projectAntigravityPluginBundle(
  input: Readonly<{
    entries: readonly AntigravityBundleInputEntry[];
    repositoryUrl: string | null;
  }>
): AntigravityBundleProjectionResult {
  const byPath = new Map<string, AntigravityBundleInputEntry>();
  for (const entry of input.entries) {
    if (!isCanonicalRelativePath(entry.path)) {
      return invalid(`Plugin payload contains a non-canonical relative path: ${entry.path}`);
    }
    if (entry.mode !== 0o644 && entry.mode !== 0o755) {
      return invalid(`Plugin payload entry has an unsupported file mode: ${entry.path}`);
    }
    if (byPath.has(entry.path)) {
      return invalid(`Plugin payload contains duplicate relative path: ${entry.path}`);
    }
    byPath.set(entry.path, entry);
  }

  const claudeManifestEntry = byPath.get(".claude-plugin/plugin.json");
  const codexManifestEntry = byPath.get(".codex-plugin/plugin.json");
  if (claudeManifestEntry === undefined && codexManifestEntry === undefined) {
    return invalid(
      "Plugin payload must contain .claude-plugin/plugin.json or .codex-plugin/plugin.json"
    );
  }

  const claudeManifest =
    claudeManifestEntry === undefined
      ? null
      : parseJsonRecord(claudeManifestEntry.bytes, ".claude-plugin/plugin.json");
  if (claudeManifest !== null && !claudeManifest.ok) return claudeManifest;

  const codexManifest =
    codexManifestEntry === undefined
      ? null
      : parseJsonRecord(codexManifestEntry.bytes, ".codex-plugin/plugin.json");
  if (codexManifest !== null && !codexManifest.ok) return codexManifest;

  const claude = claudeManifest?.record ?? {};
  const codex = codexManifest?.record ?? {};

  const projectedAssets = new Set<string>();
  for (const path of byPath.keys()) {
    if (path.startsWith("assets/")) projectedAssets.add(path);
  }

  const manifestResult = buildPluginManifestJson(
    claude,
    codex,
    input.repositoryUrl,
    projectedAssets
  );
  if (!manifestResult.ok) return manifestResult;

  const output = new Map<string, AntigravityProjectedEntry>();
  output.set(
    "plugin.json",
    Object.freeze({
      path: "plugin.json",
      mode: 0o644,
      bytes: manifestResult.bytes,
    })
  );

  const mcpEntry = byPath.get(".mcp.json");
  if (mcpEntry !== undefined) {
    const mcpResult = buildMcpConfigJson(mcpEntry.bytes);
    if (!mcpResult.ok) return mcpResult;
    if (mcpResult.bytes !== null) {
      output.set(
        "mcp_config.json",
        Object.freeze({
          path: "mcp_config.json",
          mode: 0o644,
          bytes: mcpResult.bytes,
        })
      );
    }
  }

  const keepNativeHooks = shouldKeepNativeAntigravityHooks(byPath);
  if (keepNativeHooks) {
    const rootHooks = byPath.get("hooks.json");
    if (rootHooks !== undefined) {
      output.set(
        "hooks.json",
        Object.freeze({
          path: "hooks.json",
          mode: 0o644,
          bytes: new Uint8Array(rootHooks.bytes),
        })
      );
    }
  }

  for (const [path, entry] of byPath.entries()) {
    if (
      path.startsWith("skills/") ||
      path.startsWith("scripts/") ||
      path.startsWith("assets/") ||
      path.startsWith("rules/") ||
      (keepNativeHooks && path.startsWith("hooks/"))
    ) {
      output.set(
        path,
        Object.freeze({
          path,
          mode: entry.mode,
          bytes: new Uint8Array(entry.bytes),
        })
      );
      continue;
    }

    if (
      path.startsWith("agents/") &&
      path.endsWith(".md") &&
      path.indexOf("/", "agents/".length) === -1
    ) {
      const decoded = decodeUtf8(entry.bytes, path);
      if (!decoded.ok) return decoded;
      const translated = translateAgentMarkdown(decoded.text);
      output.set(
        path,
        Object.freeze({
          path,
          mode: 0o644,
          bytes: utf8Encoder.encode(translated),
        })
      );
    }
  }

  const entries = Object.freeze(
    [...output.values()].sort((left, right) => compareText(left.path, right.path))
  );
  return Object.freeze({
    ok: true,
    pluginName: manifestResult.pluginName,
    entries,
  });
}

function buildPluginManifestJson(
  claude: JsonRecord,
  codex: JsonRecord,
  repositoryUrl: string | null,
  projectedAssets: ReadonlySet<string>
):
  | Readonly<{ ok: true; pluginName: string; bytes: Uint8Array }>
  | Readonly<{ ok: false; detail: string }> {
  const claudeName = nonEmptyString(claude.name);
  const codexName = nonEmptyString(codex.name);
  if (claudeName !== null && codexName !== null && claudeName !== codexName) {
    return invalid(
      `Claude and Codex plugin manifests disagree on plugin name (${claudeName} vs ${codexName})`
    );
  }
  const name = claudeName ?? codexName;
  if (name === null || !/^[a-z0-9][a-z0-9._-]*$/u.test(name) || name.length > 128) {
    return invalid("Plugin manifest must declare a canonical lowercase plugin name");
  }

  const codexInterface = asRecord(codex.interface);
  const displayName =
    (codexInterface === null ? null : nonEmptyString(codexInterface.displayName)) ??
    nonEmptyString(claude.displayName) ??
    nonEmptyString(codex.displayName);

  const description =
    nonEmptyString(claude.description) ??
    nonEmptyString(codex.description) ??
    (codexInterface === null ? null : nonEmptyString(codexInterface.shortDescription));

  const version = nonEmptyString(claude.version) ?? nonEmptyString(codex.version);
  const author = normalizeAuthor(claude.author) ?? normalizeAuthor(codex.author);
  const homepage = httpsUrlString(claude.homepage) ?? httpsUrlString(codex.homepage);

  const repository =
    (repositoryUrl !== null ? httpsUrlString(repositoryUrl) : null) ??
    normalizeRepository(claude.repository) ??
    normalizeRepository(codex.repository);

  const rawLogo =
    nonEmptyString(claude.logo) ??
    nonEmptyString(codex.logo) ??
    (codexInterface === null ? null : nonEmptyString(codexInterface.logo));
  const logo = rawLogo !== null && isValidLogoPath(rawLogo, projectedAssets) ? rawLogo : null;

  const suggestedPrompts =
    normalizeSuggestedPrompts(claude.suggestedPrompts) ??
    normalizeSuggestedPrompts(codex.suggestedPrompts);

  const disabled =
    typeof claude.disabled === "boolean"
      ? claude.disabled
      : typeof codex.disabled === "boolean"
        ? codex.disabled
        : null;

  const manifest: Record<string, unknown> = { name };
  if (displayName !== null) manifest.displayName = displayName;
  if (description !== null) manifest.description = description;
  if (version !== null) manifest.version = version;
  if (author !== null) manifest.author = author;
  if (homepage !== null) manifest.homepage = homepage;
  if (repository !== null) manifest.repository = repository;
  if (logo !== null) manifest.logo = logo;
  if (suggestedPrompts !== null) manifest.suggestedPrompts = suggestedPrompts;
  if (disabled !== null) manifest.disabled = disabled;

  return Object.freeze({
    ok: true,
    pluginName: name,
    bytes: utf8Encoder.encode(`${JSON.stringify(manifest, null, 2)}\n`),
  });
}

function buildMcpConfigJson(
  bytes: Uint8Array
): Readonly<{ ok: true; bytes: Uint8Array | null }> | Readonly<{ ok: false; detail: string }> {
  const parsed = parseJsonRecord(bytes, ".mcp.json");
  if (!parsed.ok) return parsed;
  const rawServers = parsed.record.mcpServers;
  if (rawServers === undefined) {
    return Object.freeze({ ok: true, bytes: null });
  }
  const serversRecord = asRecord(rawServers);
  if (serversRecord === null) {
    return invalid(".mcp.json mcpServers field must be a JSON object");
  }

  const remoteServers: Record<string, { readonly url: string }> = {};
  for (const key of Object.keys(serversRecord).sort(compareText)) {
    if (key.length === 0) continue;
    const config = asRecord(serversRecord[key]);
    if (config === null) continue;
    const candidateUrl = nonEmptyString(config.url) ?? nonEmptyString(config.serverUrl);
    if (candidateUrl === null) continue;
    if (isRemoteHttpsUrl(candidateUrl)) {
      remoteServers[key] = { url: candidateUrl };
    }
  }

  if (Object.keys(remoteServers).length === 0) {
    return Object.freeze({ ok: true, bytes: null });
  }

  return Object.freeze({
    ok: true,
    bytes: utf8Encoder.encode(`${JSON.stringify({ mcpServers: remoteServers }, null, 2)}\n`),
  });
}

function shouldKeepNativeAntigravityHooks(
  byPath: ReadonlyMap<string, AntigravityBundleInputEntry>
): boolean {
  if (byPath.has("hooks/hooks.json")) return false;
  const rootHooksEntry = byPath.get("hooks.json");
  if (rootHooksEntry === undefined) return false;

  const decodedHooks = decodeUtf8(rootHooksEntry.bytes, "hooks.json");
  if (!decodedHooks.ok) return false;
  if (decodedHooks.text.includes("CLAUDE_PLUGIN_ROOT")) return false;

  const parsedHooks = parseJsonRecord(rootHooksEntry.bytes, "hooks.json");
  if (!parsedHooks.ok) return false;
  if ("hooks" in parsedHooks.record) return false;
  if (containsAsyncRewake(parsedHooks.record)) return false;

  const hookEntries = Object.entries(parsedHooks.record);
  if (hookEntries.length === 0) return false;
  for (const [, spec] of hookEntries) {
    const specRecord = asRecord(spec);
    if (specRecord === null) return false;
    const keys = Object.keys(specRecord);
    if (keys.length === 0) return false;
    if (keys.some((key) => key !== "enabled" && !ANTIGRAVITY_HOOK_EVENTS.has(key))) {
      return false;
    }
  }

  for (const [path, entry] of byPath.entries()) {
    if (!path.startsWith("hooks/")) continue;
    const decoded = decodeUtf8(entry.bytes, path);
    if (!decoded.ok) continue;
    if (
      decoded.text.includes("CLAUDE_PLUGIN_ROOT") ||
      (decoded.text.includes("session_id") && !decoded.text.includes("conversationId"))
    ) {
      return false;
    }
  }

  return true;
}

function containsAsyncRewake(value: unknown): boolean {
  if (Array.isArray(value)) {
    return value.some(containsAsyncRewake);
  }
  const record = asRecord(value);
  if (record === null) return false;
  if (record.asyncRewake === true) return true;
  return Object.values(record).some(containsAsyncRewake);
}

/**
 * Translates one Claude/Codex agent markdown file into Antigravity's subagent schema.
 */
export function translateAgentMarkdown(markdown: string): string {
  const normalized = markdown.replace(/\r\n/gu, "\n");
  if (!normalized.startsWith("---\n")) {
    return normalized;
  }
  const closingIndex = normalized.indexOf("\n---", 4);
  if (closingIndex === -1) {
    return normalized;
  }
  const afterClosing = normalized.slice(closingIndex + 4);
  if (afterClosing !== "" && !afterClosing.startsWith("\n")) {
    return normalized;
  }

  const frontmatter = normalized.slice(4, closingIndex);
  const lines = frontmatter.split("\n");
  const outLines: string[] = [];
  let hasMainAgent = false;

  let index = 0;
  while (index < lines.length) {
    const line = lines[index]!;
    const keyMatch = /^([A-Za-z_][A-Za-z0-9_-]*):(?:\s*(.*))?$/u.exec(line);
    if (keyMatch === null) {
      outLines.push(line);
      index += 1;
      continue;
    }

    const key = keyMatch[1]!;
    const rawValue = (keyMatch[2] ?? "").trim();

    if (key === "mainAgent") {
      hasMainAgent = true;
      outLines.push(line);
      index += 1;
      continue;
    }

    if (key === "model") {
      const unquoted = stripYamlQuotes(rawValue);
      outLines.push(`model: ${mapAntigravityModel(unquoted)}`);
      index += 1;
      continue;
    }

    if (key === "tools") {
      if (rawValue === "") {
        const blockItems: string[] = [];
        let cursor = index + 1;
        while (cursor < lines.length) {
          const candidate = lines[cursor]!;
          if (/^[A-Za-z_][A-Za-z0-9_-]*:/u.test(candidate)) break;
          const itemMatch = /^\s*-\s*(.+?)\s*$/u.exec(candidate);
          if (itemMatch !== null) {
            const cleaned = stripYamlQuotes(itemMatch[1]!);
            if (cleaned.length > 0) blockItems.push(cleaned);
          }
          cursor += 1;
        }
        emitToolsYaml(outLines, blockItems);
        index = cursor;
        continue;
      }

      if (rawValue.startsWith("[") && rawValue.endsWith("]")) {
        const inner = rawValue.slice(1, -1).trim();
        const items =
          inner === ""
            ? []
            : splitCommaRespectingQuotes(inner)
                .map(stripYamlQuotes)
                .filter((item) => item.length > 0);
        emitToolsYaml(outLines, items);
        index += 1;
        continue;
      }

      if (!rawValue.startsWith("|") && !rawValue.startsWith(">")) {
        const items = splitCommaRespectingQuotes(rawValue)
          .map(stripYamlQuotes)
          .filter((item) => item.length > 0);
        emitToolsYaml(outLines, items);
        index += 1;
        continue;
      }
    }

    outLines.push(line);
    index += 1;
  }

  if (!hasMainAgent) {
    outLines.push("mainAgent: false");
  }

  return `---\n${outLines.join("\n")}\n---${afterClosing}`;
}

function emitToolsYaml(outLines: string[], items: readonly string[]): void {
  if (items.length === 0) {
    outLines.push("tools: []");
    return;
  }
  outLines.push("tools:");
  for (const item of items) {
    outLines.push(`  - ${formatYamlScalar(item)}`);
  }
}

function formatYamlScalar(value: string): string {
  return /^[A-Za-z0-9_./:-]+$/u.test(value) ? value : JSON.stringify(value);
}

function mapAntigravityModel(raw: string): string {
  const normalized = raw.trim().toLowerCase();
  if (
    normalized === "inherit" ||
    normalized === "pro" ||
    normalized === "flash" ||
    normalized === "flash_lite"
  ) {
    return normalized;
  }
  if (normalized === "opus" || normalized.includes("opus")) return "pro";
  if (normalized === "sonnet" || normalized.includes("sonnet")) return "inherit";
  if (normalized === "haiku" || normalized.includes("haiku")) return "flash";
  return normalized.length === 0 ? "inherit" : raw.trim();
}

function splitCommaRespectingQuotes(input: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  for (let index = 0; index < input.length; index += 1) {
    const ch = input[index]!;
    if (quote !== null) {
      current += ch;
      if (ch === quote && input[index - 1] !== "\\") {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === ",") {
      parts.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  parts.push(current.trim());
  return parts;
}

function stripYamlQuotes(input: string): string {
  const trimmed = input.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function normalizeAuthor(value: unknown): string | Readonly<{ name: string; url?: string }> | null {
  const text = nonEmptyString(value);
  if (text !== null) return text;
  const record = asRecord(value);
  if (record === null) return null;
  const name = nonEmptyString(record.name);
  if (name === null) return null;
  const url = httpsUrlString(record.url);
  return url === null ? Object.freeze({ name }) : Object.freeze({ name, url });
}

function normalizeRepository(
  value: unknown
): string | Readonly<{ type: "git"; url: string }> | null {
  const url = httpsUrlString(value);
  if (url !== null) return url;
  const record = asRecord(value);
  if (record === null) return null;
  const recordUrl = httpsUrlString(record.url);
  if (recordUrl === null) return null;
  return record.type === "git" ? Object.freeze({ type: "git", url: recordUrl }) : recordUrl;
}

function normalizeSuggestedPrompts(value: unknown): readonly string[] | null {
  if (!Array.isArray(value)) return null;
  const prompts = value
    .map(nonEmptyString)
    .filter((entry): entry is string => entry !== null)
    .slice(0, 3);
  return prompts.length === 0 ? null : Object.freeze(prompts);
}

function isValidLogoPath(candidate: string, projectedAssets: ReadonlySet<string>): boolean {
  if (!isCanonicalRelativePath(candidate)) return false;
  const lower = candidate.toLowerCase();
  if (!ANTIGRAVITY_LOGO_EXTENSIONS.some((ext) => lower.endsWith(ext))) return false;
  return projectedAssets.has(candidate);
}

function httpsUrlString(value: unknown): string | null {
  const candidate = nonEmptyString(value);
  if (candidate === null) return null;
  try {
    const parsed = new URL(candidate);
    return parsed.protocol === "https:" ? candidate : null;
  } catch {
    return null;
  }
}

function isRemoteHttpsUrl(candidate: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  const host = parsed.hostname.toLowerCase();
  if (
    host === "" ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "::1" ||
    host === "[::1]" ||
    host === "0.0.0.0" ||
    /^127(?:\.\d{1,3}){3}$/u.test(host)
  ) {
    return false;
  }
  return true;
}

function parseJsonRecord(
  bytes: Uint8Array,
  label: string
): Readonly<{ ok: true; record: JsonRecord }> | Readonly<{ ok: false; detail: string }> {
  const decoded = decodeUtf8(bytes, label);
  if (!decoded.ok) return decoded;
  let parsed: unknown;
  try {
    parsed = JSON.parse(decoded.text);
  } catch {
    return invalid(`${label} is not valid JSON`);
  }
  const record = asRecord(parsed);
  if (record === null) {
    return invalid(`${label} must contain a JSON object`);
  }
  return Object.freeze({ ok: true, record });
}

function decodeUtf8(
  bytes: Uint8Array,
  label: string
): Readonly<{ ok: true; text: string }> | Readonly<{ ok: false; detail: string }> {
  try {
    return Object.freeze({ ok: true, text: utf8Decoder.decode(bytes) });
  } catch {
    return invalid(`${label} is not valid UTF-8`);
  }
}

function asRecord(value: unknown): JsonRecord | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function isCanonicalRelativePath(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= 1_024 &&
    !value.startsWith("/") &&
    !value.endsWith("/") &&
    !value.includes("\\") &&
    !/[\u0000-\u001f\u007f]/u.test(value) &&
    value.split("/").every((part) => part !== "" && part !== "." && part !== "..")
  );
}

function invalid(detail: string): Extract<AntigravityBundleProjectionResult, { ok: false }> {
  return Object.freeze({ ok: false, detail });
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
