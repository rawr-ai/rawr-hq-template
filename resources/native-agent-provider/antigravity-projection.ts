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
const SKILL_DEFINITION_PATH = /^skills\/[^/]+\/SKILL\.md$/u;
const PROJECTION_MANAGED_ROOTS = new Set([
  "agents",
  "assets",
  "commands",
  "hooks",
  "output-styles",
  "rules",
  "scripts",
  "skills",
  "themes",
  "workflow-sources",
  "workflows",
]);
const AUTHORING_MARKDOWN = /^(?:AGENTS|CLAUDE|GEMINI|SKILL)\.md$/iu;
const PLUGIN_PATH_SEGMENT = /^(?:\.{1,2}|[A-Za-z0-9][A-Za-z0-9._-]*)$/u;
const FENCED_CODE = /^ {0,3}(`{3,}|~{3,})(.*)$/u;
const INLINE_MARKDOWN_LINK = /(?<![!\\])\[[^\[\]\r\n]+\]\(([^()\s]+)\)/gu;
const INLINE_CODE_MARKER = /`+/gu;
const INLINE_MARKDOWN_MARKER = /`+|<!--|-->/gu;
const PROSE_BLOCK_START = /^ {0,3}(?:#{1,6}(?:[ 	]|$)|(?:[-+*]|\d{1,9}[.)])[ 	]|<!--)/u;
const CLAUDE_HOOKS_PATH = "hooks/hooks.json";
const HOOK_PROJECTION_METADATA = new Set([
  ".claude-plugin/plugin.json",
  ".codex-plugin/plugin.json",
  ".mcp.json",
  "AGENTS.md",
  CLAUDE_HOOKS_PATH,
]);
const CLAUDE_BUN_HOOK_COMMAND = /^bun "\$\{CLAUDE_PLUGIN_ROOT\}\/(hooks\/[A-Za-z0-9_-]+\.ts)"$/u;
const DEFAULT_OMITTED_ANTIGRAVITY_TOOLS = [
  "read_file",
  "edit_file",
  "write_file",
  "run_command",
  "manage_task",
  "search_web",
  "grep_search",
  "find_by_name",
  "list_dir",
  "read_url_content",
] as const;
const NATIVE_ANTIGRAVITY_TOOLS = new Set([
  "read_file",
  "view_file",
  "edit_file",
  "write_file",
  "run_command",
  "manage_task",
  "search_web",
  "read_url_content",
  "grep_search",
  "find_by_name",
  "list_dir",
  "code_search",
  "invoke_subagent",
  "manage_subagents",
  "send_message",
  "ask_question",
  "update_focus",
  "update_steps",
  "generate_image",
  "browser_subagent",
  "open_browser_url",
  "call_mcp_tool",
  "list_resources",
  "read_resource",
]);
const CLAUDE_TO_ANTIGRAVITY_TOOLS: Readonly<Record<string, readonly string[]>> = {
  Read: ["read_file"],
  NotebookRead: ["read_file"],
  Glob: ["find_by_name", "list_dir"],
  LS: ["list_dir"],
  Grep: ["grep_search"],
  Edit: ["edit_file"],
  MultiEdit: ["edit_file"],
  NotebookEdit: ["edit_file"],
  Write: ["write_file"],
  Bash: ["run_command", "manage_task"],
  BashOutput: ["manage_task"],
  KillShell: ["manage_task"],
  KillBash: ["manage_task"],
  WebSearch: ["search_web"],
  WebFetch: ["read_url_content"],
  Task: ["invoke_subagent"],
  Agent: ["invoke_subagent"],
  AskUserQuestion: ["ask_question"],
  TodoWrite: ["update_steps"],
};
const DENIED_CLAUDE_TO_ANTIGRAVITY_TOOLS: Readonly<Record<string, readonly string[]>> = {
  Read: ["read_file", "view_file"],
  NotebookRead: ["read_file", "view_file"],
  Glob: ["find_by_name", "list_dir"],
  LS: ["list_dir"],
  Grep: ["grep_search"],
  Edit: ["edit_file", "replace_file_content", "multi_replace_file_content"],
  MultiEdit: ["edit_file", "replace_file_content", "multi_replace_file_content"],
  NotebookEdit: ["edit_file", "replace_file_content", "multi_replace_file_content"],
  Write: ["write_file", "write_to_file"],
  Bash: ["run_command", "manage_task"],
  BashOutput: ["manage_task"],
  KillShell: ["manage_task"],
  KillBash: ["manage_task"],
  WebSearch: ["search_web", "read_url_content"],
  WebFetch: ["search_web", "read_url_content"],
  Task: ["invoke_subagent"],
  Agent: ["invoke_subagent"],
  AskUserQuestion: ["ask_question"],
  TodoWrite: ["update_steps"],
};
const MAX_MCP_SERVER_NAME_CODE_UNITS = 256;
const HTTP_HEADER_TOKEN_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/u;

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

/** Classifies why an `.mcp.json` server entry was omitted from Antigravity's headless `mcp_config.json`. */
export type AntigravityOmittedMcpServerReason =
  | "unsupported-transport"
  | "non-remote-https-url"
  | "requires-variables"
  | "invalid-config";

/** Identifies one `.mcp.json` server omitted during deterministic Antigravity projection. */
export interface AntigravityOmittedMcpServer {
  readonly name: string;
  readonly reason: AntigravityOmittedMcpServerReason;
}

/**
 * Bounds an omitted MCP server key to at most 256 well-formed UTF-16 code units without
 * splitting surrogate pairs, preserving `""` when the source `.mcp.json` key was empty.
 */
export function boundOmittedMcpServerName(rawKey: string): string {
  let end = Math.min(rawKey.length, MAX_MCP_SERVER_NAME_CODE_UNITS);
  if (end < rawKey.length) {
    const lastCode = rawKey.charCodeAt(end - 1);
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
      end -= 1;
    }
  }
  const sliced = rawKey.slice(0, end);
  let out = "";
  for (let index = 0; index < sliced.length; index += 1) {
    const code = sliced.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = index + 1 < sliced.length ? sliced.charCodeAt(index + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += sliced.slice(index, index + 2);
        index += 1;
      } else {
        out += "\uFFFD";
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      out += "\uFFFD";
    } else {
      out += sliced[index]!;
    }
  }
  return out;
}

/** Reports either the canonically ordered projected bundle or a bounded refusal detail. */
export type AntigravityBundleProjectionResult =
  | Readonly<{
      ok: true;
      pluginName: string;
      entries: readonly AntigravityProjectedEntry[];
      omittedMcpServers: readonly AntigravityOmittedMcpServer[];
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
 * Direct inline Markdown links in `skills/<name>/SKILL.md` retain literal package-relative
 * Markdown destinations at their original paths. Resolve these links from the skill directory,
 * outside code examples and HTML comments. An absent destination causes a projection failure.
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

  let omittedMcpServers: readonly AntigravityOmittedMcpServer[] = Object.freeze([]);
  const mcpEntry = byPath.get(".mcp.json");
  if (mcpEntry !== undefined) {
    const mcpResult = buildMcpConfigJson(mcpEntry.bytes);
    if (!mcpResult.ok) return mcpResult;
    omittedMcpServers = mcpResult.omittedMcpServers;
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

  const claudeHooks = byPath.get(CLAUDE_HOOKS_PATH);
  const rootHooks = byPath.get("hooks.json");
  const parsedRootHooks =
    rootHooks === undefined
      ? null
      : parseJsonRecord(rootHooks.bytes, "hooks.json", { requireUniqueMemberNames: true });
  if (parsedRootHooks?.ok === false) return parsedRootHooks;
  const rootHookGroups = parsedRootHooks?.ok ? parsedRootHooks.record : null;
  const disabledNativeHook = rootHookGroups !== null && hasDisabledNativeHook(rootHookGroups);
  const keepNativeHooks =
    claudeHooks === undefined &&
    rootHooks !== undefined &&
    rootHookGroups !== null &&
    shouldKeepNativeAntigravityHooks(rootHookGroups, byPath);
  const keepDisabledHook = claudeHooks !== undefined || disabledNativeHook;
  if (claudeHooks !== undefined) {
    if (rootHooks !== undefined || "hooks" in claude || "hooks" in codex) {
      return invalid(
        "Antigravity cannot project the Claude hook in hooks/hooks.json with another hook declaration."
      );
    }
    const disabledHook = buildDisabledClaudeHook(claudeHooks, byPath, manifestResult.pluginName);
    if (!disabledHook.ok) return disabledHook;
    output.set("hooks.json", disabledHook.entry);
  } else if (keepNativeHooks) {
    output.set(
      "hooks.json",
      Object.freeze({
        path: "hooks.json",
        mode: 0o644,
        bytes: new Uint8Array(rootHooks.bytes),
      })
    );
  } else if (disabledNativeHook) {
    return invalid(
      "Antigravity cannot preserve the explicitly disabled native hook in hooks.json."
    );
  }

  const linkedDocumentation = collectLinkedSkillDocumentation(byPath);
  if (!linkedDocumentation.ok) return linkedDocumentation;

  for (const [path, entry] of byPath.entries()) {
    const isWorkflowSource = path.startsWith("workflows/");
    if (keepDisabledHook && isWorkflowSource && !path.endsWith(".md")) {
      return invalid(`Antigravity cannot relocate a possible disabled-hook support file: ${path}`);
    }
    if (
      isWorkflowSource ||
      path === "LICENSE.txt" ||
      (keepDisabledHook && path === "package.json") ||
      path.startsWith("skills/") ||
      path.startsWith("scripts/") ||
      path.startsWith("assets/") ||
      path.startsWith("rules/") ||
      ((keepNativeHooks || claudeHooks !== undefined) &&
        path.startsWith("hooks/") &&
        path !== CLAUDE_HOOKS_PATH)
    ) {
      // Keep workflow references at the same depth, outside the native skill and command roots.
      const retainedPath = isWorkflowSource
        ? `workflow-sources/${path.slice("workflows/".length)}`
        : path;
      if (isWorkflowSource && byPath.has(retainedPath)) {
        return invalid(
          `Antigravity workflow retention conflicts with source path: ${retainedPath}`
        );
      }
      output.set(
        retainedPath,
        Object.freeze({
          path: retainedPath,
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
      continue;
    }

    if (linkedDocumentation.sources.has(path) && mayAddLinkedDocumentation(path)) {
      output.set(path, Object.freeze({ path, mode: 0o644, bytes: new Uint8Array(entry.bytes) }));
      continue;
    }

    if (keepDisabledHook && !HOOK_PROJECTION_METADATA.has(path) && path !== "hooks.json") {
      return invalid(`Antigravity cannot retain a possible disabled-hook support file: ${path}`);
    }
  }

  for (const [path, skill] of linkedDocumentation.sources) {
    if (!output.has(path)) {
      return invalid(
        `Antigravity cannot preserve Markdown link from ${skill}: ${path} is absent from the projected bundle`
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
    omittedMcpServers,
  });
}

function collectLinkedSkillDocumentation(
  byPath: ReadonlyMap<string, AntigravityBundleInputEntry>
):
  | Readonly<{ ok: true; sources: ReadonlyMap<string, string> }>
  | Extract<AntigravityBundleProjectionResult, { ok: false }> {
  const sources = new Map<string, string>();
  for (const [path, entry] of byPath) {
    if (!SKILL_DEFINITION_PATH.test(path)) continue;
    const decoded = decodeUtf8(entry.bytes, path);
    if (!decoded.ok) return decoded;
    for (const destination of relativeMarkdownLinks(decoded.text)) {
      const target = resolveDocumentationPath(path, destination);
      if (target !== null && !sources.has(target)) sources.set(target, path);
    }
  }
  return { ok: true, sources };
}

// A literal link occupies one line. Inline code and comments may span lines.
function* relativeMarkdownLinks(markdown: string): Generator<string> {
  const lines = markdown.split(/\r?\n/u);
  const frontmatterEnd = lines[0] === "---" ? lines.indexOf("---", 1) : -1;
  const comment = { open: false };
  const prose: string[] = [];
  let fence: string | undefined;
  for (const line of lines.slice(frontmatterEnd + 1)) {
    const content = line.replace(/^(?: {0,3}>[ \t]?)+/u, "");
    const marker = FENCED_CODE.exec(content);
    if (fence !== undefined) {
      if (marker?.[1]?.startsWith(fence) && /^[ \t]*$/u.test(marker[2] ?? "")) {
        fence = undefined;
      }
      continue;
    }

    const opener = marker?.[1];
    const opensFence =
      opener !== undefined && (!opener.startsWith("`") || !marker?.[2]?.includes("`"));
    const nonProse = opensFence || /^(?:[ \t]*$| {4}|\t)/u.test(content);
    if (nonProse || PROSE_BLOCK_START.test(content)) {
      yield* inlineLinksOutsideExamples(prose.join("\n"), comment);
      prose.length = 0;
    }
    if (nonProse) {
      if (comment.open) {
        if (content.includes("-->")) comment.open = false;
      } else if (opensFence) {
        fence = opener;
      }
    } else {
      prose.push(content);
    }
  }
  yield* inlineLinksOutsideExamples(prose.join("\n"), comment);
}

function* inlineLinksOutsideExamples(text: string, comment: { open: boolean }): Generator<string> {
  // Only a later run of the same length in this block can close an inline code span.
  const lastCodeMarkerByLength = new Map<number, number>();
  for (const marker of text.matchAll(INLINE_CODE_MARKER)) {
    lastCodeMarkerByLength.set(marker[0].length, marker.index);
  }

  let start = 0;
  let codeLength = 0;
  for (const marker of text.matchAll(INLINE_MARKDOWN_MARKER)) {
    const value = marker[0];
    if (comment.open) {
      if (value === "-->") {
        comment.open = false;
        start = marker.index + value.length;
      }
    } else if (codeLength > 0) {
      if (value.startsWith("`") && codeLength === value.length) {
        codeLength = 0;
        start = marker.index + value.length;
      }
    } else if (value === "<!--") {
      yield* directLinkDestinations(text.slice(start, marker.index));
      comment.open = true;
    } else if (value.startsWith("`") && marker.index < lastCodeMarkerByLength.get(value.length)!) {
      yield* directLinkDestinations(text.slice(start, marker.index));
      codeLength = value.length;
    }
  }
  if (!comment.open) yield* directLinkDestinations(text.slice(start));
}

function* directLinkDestinations(text: string): Generator<string> {
  for (const match of text.matchAll(INLINE_MARKDOWN_LINK)) {
    if (match[1] !== undefined) yield match[1];
  }
}

function resolveDocumentationPath(skillPath: string, destination: string): string | null {
  const [relativePath] = destination.split("#", 1);
  if (relativePath === undefined || !/\.md$/iu.test(relativePath) || relativePath.length > 1_024) {
    return null;
  }
  const parts = relativePath.split("/");
  if (parts.some((part) => !PLUGIN_PATH_SEGMENT.test(part))) return null;

  const target = skillPath.split("/").slice(0, -1);
  for (const part of parts) {
    if (part === "..") {
      if (target.pop() === undefined) return null;
    } else if (part !== ".") {
      target.push(part);
    }
  }
  const resolved = target.join("/");
  return isCanonicalRelativePath(resolved) ? resolved : null;
}

function mayAddLinkedDocumentation(path: string): boolean {
  const parts = path.split("/");
  return (
    !PROJECTION_MANAGED_ROOTS.has(parts[0]!.toLowerCase()) &&
    !AUTHORING_MARKDOWN.test(parts.at(-1)!)
  );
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

interface ProjectedMcpServer {
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
}

/**
 * Projects remote HTTPS HTTP-transport MCP servers that can install and enable headlessly in Antigravity,
 * recording canonically ordered omission reasons for skipped entries.
 */
function buildMcpConfigJson(bytes: Uint8Array):
  | Readonly<{
      ok: true;
      bytes: Uint8Array | null;
      omittedMcpServers: readonly AntigravityOmittedMcpServer[];
    }>
  | Readonly<{ ok: false; detail: string }> {
  const parsed = parseJsonRecord(bytes, ".mcp.json");
  if (!parsed.ok) return parsed;
  const rawServers = parsed.record.mcpServers;
  if (rawServers === undefined) {
    return Object.freeze({ ok: true, bytes: null, omittedMcpServers: Object.freeze([]) });
  }
  const serversRecord = asRecord(rawServers);
  if (serversRecord === null) {
    return invalid(".mcp.json mcpServers field must be a JSON object");
  }

  const remoteServers = Object.create(null) as Record<string, ProjectedMcpServer>;
  const omitted: AntigravityOmittedMcpServer[] = [];

  for (const key of Object.keys(serversRecord).sort(compareText)) {
    const boundedName = boundOmittedMcpServerName(key);
    if (key.length === 0 || key.length > MAX_MCP_SERVER_NAME_CODE_UNITS || key === "__proto__") {
      omitted.push(Object.freeze({ name: boundedName, reason: "invalid-config" }));
      continue;
    }
    const config = asRecord(serversRecord[key]);
    if (config === null) {
      omitted.push(Object.freeze({ name: boundedName, reason: "invalid-config" }));
      continue;
    }

    let headersRecord: JsonRecord | null = null;
    if (config.headers !== undefined) {
      headersRecord = asRecord(config.headers);
      if (headersRecord === null) {
        omitted.push(Object.freeze({ name: boundedName, reason: "invalid-config" }));
        continue;
      }
      let hasInvalidHeader = false;
      for (const headerName of Object.keys(headersRecord)) {
        const rawHeaderValue = headersRecord[headerName];
        if (
          headerName.length === 0 ||
          headerName === "__proto__" ||
          !HTTP_HEADER_TOKEN_PATTERN.test(headerName) ||
          typeof rawHeaderValue !== "string" ||
          rawHeaderValue.trim().length === 0 ||
          /[\r\n\u0000]/u.test(rawHeaderValue)
        ) {
          hasInvalidHeader = true;
          break;
        }
      }
      if (hasInvalidHeader) {
        omitted.push(Object.freeze({ name: boundedName, reason: "invalid-config" }));
        continue;
      }
    }

    if (config.type !== undefined && config.type !== "http") {
      omitted.push(Object.freeze({ name: boundedName, reason: "unsupported-transport" }));
      continue;
    }

    if (config.url === undefined && config.serverUrl === undefined) {
      omitted.push(Object.freeze({ name: boundedName, reason: "unsupported-transport" }));
      continue;
    }

    const rawUrlCandidate = config.url !== undefined ? config.url : config.serverUrl;
    if (typeof rawUrlCandidate !== "string" || rawUrlCandidate.length === 0) {
      omitted.push(Object.freeze({ name: boundedName, reason: "invalid-config" }));
      continue;
    }

    const expandedUrl = expandClaudeDefaultPlaceholders(rawUrlCandidate);
    if (hasUnresolvedMcpPlaceholder(expandedUrl)) {
      omitted.push(Object.freeze({ name: boundedName, reason: "requires-variables" }));
      continue;
    }
    if (!isRemoteHttpsUrl(expandedUrl)) {
      omitted.push(Object.freeze({ name: boundedName, reason: "non-remote-https-url" }));
      continue;
    }

    let normalizedHeaders: Record<string, string> | undefined;
    let hasUnresolvedHeader = false;
    let hasInvalidExpandedHeader = false;
    if (headersRecord !== null) {
      const collectedHeaders = Object.create(null) as Record<string, string>;
      for (const headerName of Object.keys(headersRecord).sort(compareText)) {
        const headerValue = (headersRecord[headerName] as string).trim();
        const expandedHeader = expandClaudeDefaultPlaceholders(headerValue);
        if (/[\r\n\u0000]/u.test(expandedHeader)) {
          hasInvalidExpandedHeader = true;
          break;
        }
        if (hasUnresolvedMcpPlaceholder(expandedHeader)) {
          hasUnresolvedHeader = true;
          break;
        }
        collectedHeaders[headerName] = expandedHeader;
      }
      if (hasInvalidExpandedHeader) {
        omitted.push(Object.freeze({ name: boundedName, reason: "invalid-config" }));
        continue;
      }
      if (hasUnresolvedHeader) {
        omitted.push(Object.freeze({ name: boundedName, reason: "requires-variables" }));
        continue;
      }
      if (Object.keys(collectedHeaders).length > 0) {
        normalizedHeaders = collectedHeaders;
      }
    }

    const serverEntry = Object.create(null) as {
      url: string;
      headers?: Readonly<Record<string, string>>;
    };
    serverEntry.url = expandedUrl;
    if (normalizedHeaders !== undefined) {
      serverEntry.headers = normalizedHeaders;
    }
    remoteServers[key] = serverEntry;
  }

  omitted.sort(
    (left, right) => compareText(left.name, right.name) || compareText(left.reason, right.reason)
  );
  const omittedMcpServers = Object.freeze(omitted);
  if (Object.keys(remoteServers).length === 0) {
    return Object.freeze({ ok: true, bytes: null, omittedMcpServers });
  }

  return Object.freeze({
    ok: true,
    bytes: utf8Encoder.encode(`${JSON.stringify({ mcpServers: remoteServers }, null, 2)}\n`),
    omittedMcpServers,
  });
}

function expandClaudeDefaultPlaceholders(value: string): string {
  return value.replace(/\$\{(?:env:)?[A-Za-z_][A-Za-z0-9_]*:-([^}]+)\}/gu, "$1");
}

function hasUnresolvedMcpPlaceholder(value: string): boolean {
  return /\$\{[^}]*\}/u.test(value);
}

function buildDisabledClaudeHook(
  source: AntigravityBundleInputEntry,
  byPath: ReadonlyMap<string, AntigravityBundleInputEntry>,
  pluginName: string
):
  | Readonly<{ ok: true; entry: AntigravityProjectedEntry }>
  | Extract<AntigravityBundleProjectionResult, { ok: false }> {
  const reason = "Antigravity cannot project the Claude hook in hooks/hooks.json";
  const parsed = parseJsonRecord(source.bytes, CLAUDE_HOOKS_PATH, {
    requireUniqueMemberNames: true,
  });
  if (!parsed.ok) return parsed;
  const root = hookRecord(parsed.record, ["hooks"]);
  const events = hookRecord(root?.hooks, ["PreToolUse"]);
  const group = singleHookRecord(events?.PreToolUse, ["matcher", "hooks"]);
  const handler = singleHookRecord(group?.hooks, ["type", "command"]);
  const script =
    typeof handler?.command === "string"
      ? CLAUDE_BUN_HOOK_COMMAND.exec(handler.command)?.[1]
      : undefined;
  if (group?.matcher !== "^Bash$" || handler?.type !== "command" || script === undefined) {
    return invalid(
      reason +
        ": expected one PreToolUse ^Bash$ group with one plugin-local Bun TypeScript command."
    );
  }
  if (!byPath.has(script)) {
    return invalid(reason + ": the command's supporting file is missing: " + script);
  }

  // Match the native import's disabled representation. Execution equivalence is unqualified.
  const nativeHooks = {
    [pluginName]: {
      enabled: false,
      PreToolUse: [
        {
          matcher: "run_command",
          hooks: [{ type: "command", command: 'bun "./' + script + '"', timeout: 60 }],
        },
      ],
    },
  };
  const entry: AntigravityProjectedEntry = Object.freeze({
    path: "hooks.json",
    mode: 0o644,
    bytes: utf8Encoder.encode(JSON.stringify(nativeHooks, null, 2) + "\n"),
  });
  return Object.freeze({ ok: true, entry });
}

function hookRecord(value: unknown, keys: readonly string[]): JsonRecord | null {
  const record = asRecord(value);
  return record !== null &&
    Object.keys(record).length === keys.length &&
    keys.every((key) => Object.hasOwn(record, key))
    ? record
    : null;
}

function singleHookRecord(value: unknown, keys: readonly string[]): JsonRecord | null {
  return Array.isArray(value) && value.length === 1 ? hookRecord(value[0], keys) : null;
}

function hasDuplicateJsonMemberName(text: string): boolean {
  // The caller validates JSON syntax before checking decoded member names in each object.
  const objects: Set<string>[] = [];
  for (const [token, key, separator] of text.matchAll(/("(?:[^"\\]|\\.)*")(\s*:)?|[{}]/gu)) {
    if (token === "{") {
      objects.push(new Set());
    } else if (token === "}") {
      objects.pop();
    } else if (key !== undefined && separator !== undefined) {
      const members = objects.at(-1)!;
      const name: string = JSON.parse(key);
      if (members.has(name)) return true;
      members.add(name);
    }
  }
  return false;
}

function hasDisabledNativeHook(groups: JsonRecord): boolean {
  return (
    groups.enabled === false ||
    Object.values(groups).some((group) => asRecord(group)?.enabled === false)
  );
}

function shouldKeepNativeAntigravityHooks(
  rootHooks: JsonRecord,
  byPath: ReadonlyMap<string, AntigravityBundleInputEntry>
): boolean {
  if ("hooks" in rootHooks || containsAsyncRewake(rootHooks)) return false;
  if (JSON.stringify(rootHooks).includes("CLAUDE_PLUGIN_ROOT")) return false;

  const hookEntries = Object.entries(rootHooks);
  if (hookEntries.length === 0) return false;
  for (const [, spec] of hookEntries) {
    const specRecord = asRecord(spec);
    if (specRecord === null) return false;
    const keys = Object.keys(specRecord);
    if (keys.length === 0) return false;
    if (keys.some((key) => key !== "enabled" && !ANTIGRAVITY_HOOK_EVENTS.has(key))) {
      return false;
    }
    if (
      specRecord.enabled === false &&
      !Object.entries(specRecord).some(
        ([event, handlers]) =>
          ANTIGRAVITY_HOOK_EVENTS.has(event) &&
          Array.isArray(handlers) &&
          handlers.some((handler) => {
            const item = asRecord(handler);
            return (
              typeof item?.type === "string" ||
              (Array.isArray(item?.hooks) &&
                item.hooks.some((hook) => typeof asRecord(hook)?.type === "string"))
            );
          })
      )
    ) {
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
 * Translates one Claude/Codex agent markdown file into Antigravity's subagent schema,
 * subtracting `disallowedTools` fail-closed from the declared or default tool set.
 */
export function translateAgentMarkdown(markdown: string): string {
  const withoutBom = markdown.startsWith("\uFEFF") ? markdown.slice(1) : markdown;
  const normalized = withoutBom.replace(/\r\n/gu, "\n");
  const allLines = normalized.split("\n");
  const firstLine = allLines[0];
  if (firstLine === undefined || !/^---[ \t]*$/u.test(firstLine)) {
    return markdown.replace(/\r\n/gu, "\n");
  }

  let closingLineIndex = -1;
  for (let lineIndex = 1; lineIndex < allLines.length; lineIndex += 1) {
    if (/^---[ \t]*$/u.test(allLines[lineIndex]!)) {
      closingLineIndex = lineIndex;
      break;
    }
  }
  if (closingLineIndex === -1) {
    return markdown.replace(/\r\n/gu, "\n");
  }

  const lines = allLines.slice(1, closingLineIndex);
  const remainingLines = allLines.slice(closingLineIndex + 1);
  const afterClosing = remainingLines.length === 0 ? "" : `\n${remainingLines.join("\n")}`;

  const outLines: string[] = [];
  let hasSubagent = false;
  let hasMainAgent = false;
  let hasTools = false;
  let toolsInsertPosition: number | null = null;
  const declaredToolTokens: string[] = [];
  const disallowedToolTokens: string[] = [];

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
    const commentStrippedValue = stripUnquotedYamlComment(rawValue);

    if (key === "subagent") {
      hasSubagent = true;
      outLines.push(`subagent: ${stripYamlQuotes(commentStrippedValue)}`);
      index += 1;
      continue;
    }

    if (key === "mainAgent") {
      hasMainAgent = true;
      outLines.push(`mainAgent: ${stripYamlQuotes(commentStrippedValue)}`);
      index += 1;
      continue;
    }

    if (key === "model") {
      const unquoted = stripYamlQuotes(commentStrippedValue);
      outLines.push(`model: ${mapAntigravityModel(unquoted)}`);
      index += 1;
      continue;
    }

    if (key === "tools") {
      hasTools = true;
      if (toolsInsertPosition === null) {
        toolsInsertPosition = outLines.length;
      }
      const parsedTools = parseYamlToolsField(lines, index, commentStrippedValue);
      declaredToolTokens.push(...parsedTools.items);
      index = parsedTools.nextIndex;
      continue;
    }

    if (key === "disallowedTools" || key === "disallowed-tools") {
      const parsedDenied = parseYamlToolsField(lines, index, commentStrippedValue);
      disallowedToolTokens.push(...parsedDenied.items);
      index = parsedDenied.nextIndex;
      continue;
    }

    outLines.push(line);
    index += 1;
  }

  const baseTools: readonly string[] = hasTools
    ? mapClaudeToolsToAntigravity(declaredToolTokens)
    : DEFAULT_OMITTED_ANTIGRAVITY_TOOLS;
  const deniedTools = mapDeniedToolsToAntigravity(disallowedToolTokens);
  const effectiveTools =
    deniedTools.size === 0 ? baseTools : baseTools.filter((tool) => !deniedTools.has(tool));

  const renderedToolsLines: string[] = [];
  emitToolsYaml(renderedToolsLines, effectiveTools);
  if (toolsInsertPosition !== null) {
    outLines.splice(toolsInsertPosition, 0, ...renderedToolsLines);
  } else {
    outLines.push(...renderedToolsLines);
  }

  if (!hasSubagent) {
    outLines.push("subagent: true");
  }
  if (!hasMainAgent) {
    outLines.push("mainAgent: false");
  }

  return `---\n${outLines.join("\n")}\n---${afterClosing}`;
}

function parseYamlToolsField(
  lines: readonly string[],
  startIndex: number,
  commentStrippedValue: string
): Readonly<{ items: readonly string[]; nextIndex: number }> {
  if (commentStrippedValue === "") {
    const rawItems: string[] = [];
    let cursor = startIndex + 1;
    while (cursor < lines.length) {
      const candidate = lines[cursor]!;
      if (/^\s*(?:#.*)?$/u.test(candidate)) {
        let lookahead = cursor + 1;
        while (lookahead < lines.length && /^\s*(?:#.*)?$/u.test(lines[lookahead]!)) {
          lookahead += 1;
        }
        const nextLine = lookahead < lines.length ? lines[lookahead]! : null;
        if (nextLine !== null && (/^[ \t]+/u.test(nextLine) || /^-(?:$|[ \t])/u.test(nextLine))) {
          cursor = lookahead;
          continue;
        }
        break;
      }
      if (!/^[ \t]/u.test(candidate) && !/^-(?:$|[ \t])/u.test(candidate)) {
        break;
      }
      const strippedCandidate = stripUnquotedYamlComment(candidate);
      if (strippedCandidate.length > 0 && strippedCandidate !== "-") {
        const itemMatch = /^-(?:[ \t]+(.*))?$/u.exec(strippedCandidate);
        const payload = itemMatch !== null ? (itemMatch[1] ?? "").trim() : strippedCandidate;
        if (payload.length > 0) {
          rawItems.push(payload);
        }
      }
      cursor += 1;
    }
    return Object.freeze({
      items: expandRawToolTokens(rawItems),
      nextIndex: cursor,
    });
  }

  if (commentStrippedValue.startsWith("[")) {
    return collectFlowSequenceItems(lines, startIndex, commentStrippedValue);
  }

  if (/^[|>][+-]?\d*$/u.test(commentStrippedValue)) {
    return collectBlockScalarItems(lines, startIndex);
  }

  return collectPlainScalarItems(lines, startIndex, commentStrippedValue);
}

function collectFlowSequenceItems(
  lines: readonly string[],
  startIndex: number,
  initialValue: string
): Readonly<{ items: readonly string[]; nextIndex: number }> {
  const firstSegment = initialValue.slice(1);
  const firstClose = findUnquotedClosingBracket(firstSegment);
  if (firstClose !== -1) {
    const inner = firstSegment.slice(0, firstClose).trim();
    return Object.freeze({
      items: parseFlowInnerItems(inner),
      nextIndex: startIndex + 1,
    });
  }

  const segments: string[] = [firstSegment];
  let cursor = startIndex + 1;
  while (cursor < lines.length) {
    const candidate = lines[cursor]!;
    if (/^[A-Za-z_][A-Za-z0-9_-]*:/u.test(candidate)) {
      break;
    }
    const stripped = stripUnquotedYamlComment(candidate);
    const closeIndex = findUnquotedClosingBracket(stripped);
    if (closeIndex !== -1) {
      segments.push(stripped.slice(0, closeIndex));
      return Object.freeze({
        items: parseFlowInnerItems(segments.join(" ").trim()),
        nextIndex: cursor + 1,
      });
    }
    segments.push(stripped);
    cursor += 1;
  }

  return Object.freeze({
    items: parseFlowInnerItems(segments.join(" ").trim()),
    nextIndex: cursor,
  });
}

function collectBlockScalarItems(
  lines: readonly string[],
  startIndex: number
): Readonly<{ items: readonly string[]; nextIndex: number }> {
  const rawSegments: string[] = [];
  let cursor = startIndex + 1;
  while (cursor < lines.length) {
    const candidate = lines[cursor]!;
    if (candidate.trim().length > 0 && !/^[ \t]/u.test(candidate)) {
      break;
    }
    const stripped = stripUnquotedYamlComment(candidate);
    if (stripped.length > 0) {
      rawSegments.push(stripped.replace(/^-\s+/u, ""));
    }
    cursor += 1;
  }
  return Object.freeze({ items: expandRawToolTokens(rawSegments), nextIndex: cursor });
}

function collectPlainScalarItems(
  lines: readonly string[],
  startIndex: number,
  firstValue: string
): Readonly<{ items: readonly string[]; nextIndex: number }> {
  const segments: string[] = [firstValue];
  let cursor = startIndex + 1;
  while (cursor < lines.length) {
    const candidate = lines[cursor]!;
    if (candidate.trim().length > 0 && !/^[ \t]/u.test(candidate)) {
      break;
    }
    const stripped = stripUnquotedYamlComment(candidate);
    if (stripped.length > 0) {
      segments.push(stripped);
    }
    cursor += 1;
  }
  return Object.freeze({ items: expandRawToolTokens([segments.join(" ")]), nextIndex: cursor });
}

function parseFlowInnerItems(inner: string): readonly string[] {
  if (inner === "") return Object.freeze([]);
  return expandRawToolTokens([inner]);
}

function expandRawToolTokens(segments: readonly string[]): readonly string[] {
  const items: string[] = [];
  for (const segment of segments) {
    for (const quotedOrBare of splitCommaRespectingQuotes(segment)) {
      const unquoted = stripYamlQuotes(quotedOrBare);
      if (unquoted.length === 0) continue;
      for (const atom of splitCommasOutsideParens(unquoted)) {
        const cleaned = stripYamlQuotes(atom);
        if (cleaned.length > 0) {
          items.push(cleaned);
        }
      }
    }
  }
  return Object.freeze(items);
}

function findUnquotedClosingBracket(input: string): number {
  let quote: '"' | "'" | null = null;
  for (let index = 0; index < input.length; index += 1) {
    const ch = input[index]!;
    if (quote !== null) {
      if (ch === quote && input[index - 1] !== "\\") {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "]") return index;
  }
  return -1;
}

function stripUnquotedYamlComment(input: string): string {
  let quote: '"' | "'" | null = null;
  for (let index = 0; index < input.length; index += 1) {
    const ch = input[index]!;
    if (quote !== null) {
      if (ch === quote && input[index - 1] !== "\\") {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "#" && (index === 0 || input[index - 1] === " " || input[index - 1] === "\t")) {
      return input.slice(0, index).trim();
    }
  }
  return input.trim();
}

function mapClaudeToolsToAntigravity(rawItems: readonly string[]): readonly string[] {
  if (rawItems.length === 0) return Object.freeze([]);
  const mapped: string[] = [];
  const seen = new Set<string>();
  const addTool = (tool: string): void => {
    if (!seen.has(tool)) {
      seen.add(tool);
      mapped.push(tool);
    }
  };

  for (const rawItem of rawItems) {
    const trimmed = rawItem.trim();
    if (trimmed.length === 0) continue;
    if (NATIVE_ANTIGRAVITY_TOOLS.has(trimmed)) {
      addTool(trimmed);
      continue;
    }
    const targets = CLAUDE_TO_ANTIGRAVITY_TOOLS[trimmed];
    if (targets !== undefined) {
      for (const target of targets) addTool(target);
      continue;
    }
    if (/^Bash\(.+\)$/u.test(trimmed)) {
      addTool("run_command");
      addTool("manage_task");
    }
  }

  return Object.freeze(mapped);
}

function mapDeniedToolsToAntigravity(rawItems: readonly string[]): ReadonlySet<string> {
  if (rawItems.length === 0) return new Set();
  const denied = new Set<string>();
  for (const rawItem of rawItems) {
    const trimmed = rawItem.trim();
    if (trimmed.length === 0) continue;
    const scopedMatch = /^([A-Za-z_][A-Za-z0-9_-]*)\(.*\)$/su.exec(trimmed);
    const baseName = scopedMatch !== null ? scopedMatch[1]! : trimmed;
    if (NATIVE_ANTIGRAVITY_TOOLS.has(trimmed)) {
      denied.add(trimmed);
    }
    if (NATIVE_ANTIGRAVITY_TOOLS.has(baseName)) {
      denied.add(baseName);
    }
    const targets = DENIED_CLAUDE_TO_ANTIGRAVITY_TOOLS[baseName];
    if (targets !== undefined) {
      for (const target of targets) {
        denied.add(target);
      }
    }
  }
  return denied;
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
  let parenDepth = 0;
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
    if (ch === "(") {
      parenDepth += 1;
      current += ch;
      continue;
    }
    if (ch === ")" && parenDepth > 0) {
      parenDepth -= 1;
      current += ch;
      continue;
    }
    if (ch === "," && parenDepth === 0) {
      parts.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  parts.push(current.trim());
  return parts;
}

function splitCommasOutsideParens(input: string): string[] {
  const parts: string[] = [];
  let current = "";
  let parenDepth = 0;
  for (let index = 0; index < input.length; index += 1) {
    const ch = input[index]!;
    if (ch === "(") {
      parenDepth += 1;
      current += ch;
      continue;
    }
    if (ch === ")" && parenDepth > 0) {
      parenDepth -= 1;
      current += ch;
      continue;
    }
    if (ch === "," && parenDepth === 0) {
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
  if (typeof value !== "string" || value.length === 0) return null;
  if (/[\s\\]/u.test(value) || !/^https:\/\/[^/\\?#\s]/u.test(value)) return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" && parsed.href === value ? value : null;
  } catch {
    return null;
  }
}

function isRemoteHttpsUrl(candidate: string): boolean {
  if (httpsUrlString(candidate) === null) return false;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase().replace(/\.+$/u, "");
  if (
    host === "" ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "::1" ||
    host === "[::1]" ||
    host === "[::]" ||
    host === "[::ffff:0:0]" ||
    /^\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\]$/u.test(host) ||
    host === "0.0.0.0" ||
    /^127(?:\.\d{1,3}){3}$/u.test(host)
  ) {
    return false;
  }
  return true;
}

function parseJsonRecord(
  bytes: Uint8Array,
  label: string,
  options: Readonly<{ requireUniqueMemberNames?: boolean }> = {}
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
  if (options.requireUniqueMemberNames && hasDuplicateJsonMemberName(decoded.text)) {
    return invalid(label + " contains duplicate JSON member names");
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
