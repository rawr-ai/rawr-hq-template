import { createHash } from "node:crypto";

import type {
  NativePluginRuntimeCapability,
  NativePluginRuntimeHook,
  NativePluginRuntimeObservation,
} from "./contract.js";

type Provider = "codex" | "claude";
type JsonObject = Readonly<Record<string, unknown>>;
type PluginFiles = ReadonlyMap<string, Uint8Array>;
type Surface = NativePluginRuntimeCapability["surface"];
type Report = {
  capability: (surface: Surface, name: string) => void;
  gap: (reason: string, path: string) => void;
};

const textDecoder = new TextDecoder("utf-8", { fatal: true });
const textEncoder = new TextEncoder();
const manifestPaths = {
  codex: ".codex-plugin/plugin.json",
  claude: ".claude-plugin/plugin.json",
};
const mcpPath = ".mcp.json";
const defaultHooksPath = "hooks/hooks.json";
const maxHookSources = 32;
const maxHookRows = 256;
const maxHookMatcherLength = 4_096;
const maxHookActionLength = 16_384;
const comparableHookHandlerKeys = new Set(["type", "command", "timeout", "async", "statusMessage"]);
const simpleHookMatcher = /^(?:\^)?[A-Za-z0-9:_-]+(?:\|[A-Za-z0-9:_-]+)*(?:\$)?$/u;
const absolutePath = /^\/(?:[-A-Za-z0-9_.+@]+\/)*[-A-Za-z0-9_.+@]+$/u;
const literalArgument = /^[-A-Za-z0-9_:+@%,]+$/u;
const literalOption = /^--[A-Za-z0-9][-A-Za-z0-9_]*$/u;
const substitutionSyntax = /%[A-Za-z_][A-Za-z0-9_]*%|\$(?:[A-Za-z_]|\{|\()/u;
const shellExecutables = new Set([
  "ash",
  "bash",
  "csh",
  "dash",
  "fish",
  "ksh",
  "ksh93",
  "mksh",
  "sh",
  "tcsh",
  "yash",
  "zsh",
]);
const shellCommandOption = /^(?:-[A-Za-z]*c[A-Za-z]*|--command(?:=.*)?)$/u;
const skillPath = /^skills\/([^/]+)\/SKILL\.md$/u;
const claudeMarkdownPath = /^(commands|agents|output-styles)\/([A-Za-z0-9][A-Za-z0-9_-]*)\.md$/u;
const claudeMarkdownLayouts = [
  { field: "commands", root: "commands", surface: "skill" },
  { field: "agents", root: "agents", surface: "agent" },
  { field: "outputStyles", root: "output-styles", surface: "output-style" },
] as const;
const codexHookEvents = new Set([
  "PreModelRequest",
  "PostModelRequest",
  "PreToolUse",
  "PermissionRequest",
  "PostToolUse",
  "PreCompact",
  "PostCompact",
  "SessionStart",
  "SessionEnd",
  "UserPromptSubmit",
  "SubagentStart",
  "SubagentStop",
  "Stop",
  "Interrupt",
]);
const claudeHookEvents = new Set([
  "SessionStart",
  "SessionEnd",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
  "PermissionRequest",
  "Notification",
  "SubagentStart",
  "SubagentStop",
  "Stop",
  "StopFailure",
  "PreCompact",
  "PostCompact",
  "TeammateIdle",
  "TaskCreated",
  "TaskCompleted",
  "ConfigChange",
  "WorktreeCreate",
  "WorktreeRemove",
  "InstructionsLoaded",
]);
const simpleName = /^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/u;
const styleName = /^[A-Za-z0-9][A-Za-z0-9 _-]{0,255}$/u;
const manifestName = /^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/u;
const commonMetadata = [
  "name",
  "version",
  "description",
  "author",
  "homepage",
  "repository",
  "license",
  "keywords",
];
const commonComponents = ["skills", "mcpServers", "hooks"];
const manifestFields = {
  codex: new Set([...commonMetadata, ...commonComponents, "interface", "privacyPolicyUrl"]),
  claude: new Set([...commonMetadata, ...commonComponents, "commands", "agents", "outputStyles"]),
};
const codexInterfaceFields = new Set([
  "displayName",
  "shortDescription",
  "longDescription",
  "developerName",
  "category",
  "capabilities",
  "websiteUrl",
  "websiteURL",
  "privacyPolicyUrl",
  "privacyPolicyURL",
  "termsOfServiceUrl",
  "termsOfServiceURL",
  "brandColor",
  "composerIcon",
  "logo",
  "logoDark",
  "screenshots",
]);

/** Identifies the regular inventory paths whose bytes the observer reads. */
export function pluginRuntimeFileNeedsBytes(provider: Provider, path: string): boolean {
  return (
    path === manifestPaths[provider] ||
    path === mcpPath ||
    path === defaultHooksPath ||
    skillPath.test(path) ||
    (provider === "claude" && claudeMarkdownPath.test(path))
  );
}

/** Identifies bounded, in-package hook JSON paths declared by this manifest. */
export function pluginRuntimeDeclaredHookPaths(
  provider: Provider,
  manifestBytes: Uint8Array | undefined
): readonly string[] {
  const declaration = readJson(manifestBytes)?.hooks;
  const { entries, valid } = hookManifestEntries(provider, declaration);
  if (!valid) return [];
  const paths = new Set<string>();
  for (const entry of entries) {
    const path = parseHookPath(entry);
    if (path !== undefined) paths.add(path);
  }
  return [...paths].sort();
}

/** Derives bounded native lookup names and static hook declarations from package files. */
export function observePluginRuntime(
  provider: Provider,
  expectedName: string,
  files: PluginFiles
): NativePluginRuntimeObservation {
  const capabilities = new Map<string, NativePluginRuntimeCapability>();
  const hooks: NativePluginRuntimeHook[] = [];
  const unobserved = new Set<string>();
  const report: Report = {
    capability(surface, name) {
      capabilities.set(`${surface}\0${name}`, { surface, name });
    },
    gap(reason, path) {
      unobserved.add(`${reason} in ${path}`.slice(0, 4_096));
    },
  };

  const path = manifestPaths[provider];
  const bytes = files.get(path);
  const manifest = readJson(bytes);
  const name = manifest?.name;
  if (provider === "codex" && files.has("plugin.json")) {
    report.gap("Unsupported Codex root manifest", "plugin.json");
  } else if (!bytes || !manifest || typeof name !== "string" || !manifestName.test(name)) {
    report.gap("Missing or unreadable plugin manifest", path);
  } else if (provider === "codex" && name !== expectedName) {
    report.gap("Plugin manifest and marketplace selector names differ", path);
  } else {
    if (name !== expectedName)
      report.gap("Plugin manifest and marketplace selector names differ", path);
    for (const key of Object.keys(manifest)) {
      if (!manifestFields[provider].has(key))
        report.gap("Unobserved manifest field", `${path}#${key}`);
    }
    observeSkillFiles(provider, name, manifest, files, report);
    observeMcp(provider, name, manifest.mcpServers, files, report);
    const hookFiles = observeHooks(provider, name, manifest.hooks, files, hooks, report);
    if (provider === "claude") {
      observeClaudeMarkdown(name, manifest, files, report);
    } else {
      observeCodexExtras(manifest, report);
    }
    observeUnsupportedFiles(provider, files, hookFiles, report);
  }

  return {
    capabilities: [...capabilities.entries()]
      .sort(([left], [right]) => (left < right ? -1 : Number(left > right)))
      .map(([, capability]) => capability),
    unobserved: [...unobserved].sort(),
    ...(hooks.length === 0 ? {} : { hooks, hookExecutionTrust: "unobserved" as const }),
  };
}

function observeSkillFiles(
  provider: Provider,
  plugin: string,
  manifest: JsonObject,
  files: PluginFiles,
  report: Report
): void {
  const declaration = manifest.skills;
  const defaultDeclaration = declaration === undefined || matchesPaths(declaration, "./skills");
  if (!defaultDeclaration) {
    report.gap("Unsupported skill path declaration", "plugin.json#skills");
    if (provider === "codex") return;
  }
  for (const [path, bytes] of files) {
    if (!path.startsWith("skills/") || !/\/SKILL\.md$/iu.test(path)) continue;
    const match = skillPath.exec(path);
    if (!match) {
      report.gap("Unsupported skill layout", path);
      continue;
    }
    observeMarkdown("skill", plugin, bytes, path, report, match[1], {
      requireDescription: provider === "codex",
    });
  }
}

function observeClaudeMarkdown(
  plugin: string,
  manifest: JsonObject,
  files: PluginFiles,
  report: Report
): void {
  for (const { field, root, surface } of claudeMarkdownLayouts) {
    if (manifest[field] !== undefined && !matchesPaths(manifest[field], `./${root}`)) {
      report.gap("Unsupported component path declaration", `plugin.json#${field}`);
      continue;
    }
    for (const [path, bytes] of files) {
      if (!path.startsWith(`${root}/`) || !/\.md$/iu.test(path)) continue;
      const match = claudeMarkdownPath.exec(path);
      if (!match) {
        report.gap("Unsupported Markdown component layout", path);
        continue;
      }
      observeMarkdown(surface, plugin, bytes, path, report, match[2]);
    }
  }
}

function observeMarkdown(
  surface: "skill" | "agent" | "output-style",
  plugin: string,
  bytes: Uint8Array,
  path: string,
  report: Report,
  fallback?: string,
  options: { requireDescription?: boolean } = {}
): void {
  const markdown = utf8(bytes);
  const frontmatter = markdown === undefined ? undefined : readFrontmatter(markdown);
  if (!frontmatter || (options.requireDescription && !frontmatter.get("description"))) {
    report.gap("Unreadable or unsupported Markdown frontmatter", path);
    return;
  }
  if (
    ["alias", "aliases", "hooks", "mcpServers", "mcp-servers"].some((field) =>
      frontmatter.has(field)
    )
  ) {
    report.gap("Unobserved Markdown component effects", path);
  }
  const name = frontmatter.get("name") ?? fallback;
  const pattern = surface === "output-style" ? styleName : simpleName;
  if (!name || !pattern.test(name) || name !== name.trim()) {
    report.gap("Unobserved Markdown component name", path);
    return;
  }
  report.capability(surface, `${plugin}:${name}`);
}

/** Accepts one flat YAML mapping with single-line scalars and YAML block text. */
function readFrontmatter(markdown: string): ReadonlyMap<string, string> | undefined {
  const lines = markdown.split(/\r?\n/u);
  const fields = new Map<string, string>();
  if (lines[0]?.trimEnd() !== "---") return fields;
  const end = lines.findIndex((line, index) => index > 0 && line.trimEnd() === "---");
  if (end < 0) return undefined;
  for (let index = 1; index < end; index += 1) {
    const line = lines[index]!;
    if (/^\s*(?:#.*)?$/u.test(line)) continue;
    const entry = /^([A-Za-z0-9_-]+):(?:[ \t]+(.*))?$/u.exec(line);
    const key = entry?.[1];
    if (!key || fields.has(key)) return undefined;
    const raw = entry[2]?.trim() ?? "";
    if (/^[|>][+-]?(?:\s+#.*)?$/u.test(raw)) {
      const content: string[] = [];
      while (index + 1 < end && /^(?: +\S| *$)/u.test(lines[index + 1]!)) {
        index += 1;
        content.push(lines[index]!.trim());
      }
      if (key === "name") return undefined;
      fields.set(key, content.join(" ").trim());
      continue;
    }
    const scalar = readScalar(raw);
    if (scalar === undefined) return undefined;
    fields.set(key, scalar);
  }
  return fields;
}

function readScalar(raw: string): string | undefined {
  if (raw.startsWith("'")) return /^'([^']*)'(?:\s+#.*)?$/u.exec(raw)?.[1];
  if (raw.startsWith('"')) return /^"([^"\\]*)"(?:\s+#.*)?$/u.exec(raw)?.[1];
  const plain = raw.replace(/(?:^|\s+)#.*$/u, "").trim();
  if (!plain || /^[!&*{}\[\]|>@`%?:,]/u.test(plain) || /:\s|:$|[\u0000-\u001F]/u.test(plain)) {
    return undefined;
  }
  if (/^(?:null|true|false|~|[+-]?[0-9][0-9.e+-]*|[+-]?\.(?:inf|nan))$/iu.test(plain)) {
    return undefined;
  }
  return plain;
}

function observeMcp(
  provider: Provider,
  plugin: string,
  declaration: unknown,
  files: PluginFiles,
  report: Report
): void {
  const path = mcpPath;
  const explicitDefault = declaration === "./.mcp.json";
  const sources: { path: string; servers: JsonObject | undefined }[] = [];
  if (
    (provider === "claude" || declaration === undefined || explicitDefault) &&
    (files.has(path) || explicitDefault)
  ) {
    sources.push({ path, servers: readJson(files.get(path)) });
  }
  if (declaration !== undefined && !explicitDefault) {
    sources.push({ path: "plugin.json#mcpServers", servers: asObject(declaration) });
  }
  for (const source of sources) {
    const servers =
      source.servers &&
      (Object.hasOwn(source.servers, "mcpServers")
        ? asObject(source.servers.mcpServers)
        : source.servers);
    if (!servers) {
      report.gap("Unsupported MCP declaration", source.path);
      continue;
    }
    for (const [name, value] of Object.entries(servers)) {
      const config = asObject(value);
      if (!config || !simpleName.test(name) || !supportsMcpConfig(provider, config)) {
        report.gap("Unobserved MCP server configuration", `${source.path}#${name}`);
      } else {
        report.capability("mcp", provider === "codex" ? name : `plugin:${plugin}:${name}`);
      }
    }
  }
}

function supportsMcpConfig(provider: Provider, config: JsonObject): boolean {
  const isString = (value: unknown): boolean => typeof value === "string";
  const isStringList = (value: unknown): boolean => Array.isArray(value) && value.every(isString);
  const isStringMap = (value: unknown): boolean => {
    const entry = asObject(value);
    return entry !== undefined && Object.values(entry).every(isString);
  };
  if (
    Object.keys(config).some(
      (key) =>
        !["type", "command", "args", "env", "cwd", "url", "headers", "http_headers"].includes(key)
    )
  )
    return false;
  if (
    typeof config.command === "string" &&
    config.command.trim() !== "" &&
    config.url === undefined
  ) {
    return (
      (config.type === undefined || config.type === "stdio") &&
      (config.args === undefined || isStringList(config.args)) &&
      (config.env === undefined || isStringMap(config.env)) &&
      (config.cwd === undefined || isString(config.cwd)) &&
      config.headers === undefined &&
      config.http_headers === undefined
    );
  }
  return (
    (config.type === undefined ||
      config.type === "http" ||
      (provider === "claude" && config.type === "sse")) &&
    isHttpUrl(config.url) &&
    config.command === undefined &&
    config.args === undefined &&
    config.env === undefined &&
    config.cwd === undefined &&
    (config.headers === undefined || (provider === "claude" && isStringMap(config.headers))) &&
    (config.http_headers === undefined ||
      (provider === "codex" && isStringMap(config.http_headers)))
  );
}

function isHttpUrl(value: unknown): boolean {
  if (typeof value !== "string" || !/^https?:\/\/[^\s{}]+$/u.test(value)) return false;
  const url = URL.parse(value);
  return url !== null && url.hostname !== "";
}

function hookManifestEntries(provider: Provider, declaration: unknown) {
  if (declaration === undefined || (provider === "codex" && declaration === null)) {
    return { entries: [], valid: true, truncated: false };
  }
  const all = Array.isArray(declaration) ? declaration : [declaration];
  const entries: readonly unknown[] = all.slice(0, maxHookSources);
  const valid =
    provider === "claude" ||
    entries.every((entry) => typeof entry === "string") ||
    entries.every((entry) => asObject(entry) !== undefined);
  return { entries, valid, truncated: all.length > maxHookSources };
}

function parseHookPath(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.startsWith("./") || !value.endsWith(".json")) {
    return undefined;
  }
  const path = value.slice(2);
  if (
    path.length > 1_024 ||
    path
      .split("/")
      .some((part) => part === "." || part === ".." || !/^[A-Za-z0-9._-]+$/u.test(part))
  ) {
    return undefined;
  }
  return path;
}

function observeHooks(
  provider: Provider,
  plugin: string,
  declaration: unknown,
  files: PluginFiles,
  hooks: NativePluginRuntimeHook[],
  report: Report
): ReadonlySet<string> {
  const manifestField = "plugin.json#hooks";
  const { entries, valid, truncated } = hookManifestEntries(provider, declaration);
  if (!valid) report.gap("Unsupported hook declaration", manifestField);
  if (truncated) report.gap("Hook source observation limit reached", manifestField);

  const hookFiles = new Set<string>();
  const observeFile = (path: string) => {
    if (hookFiles.has(path)) return;
    hookFiles.add(path);
    appendHookDeclarations(
      provider,
      plugin,
      readJson(files.get(path)),
      path,
      true,
      true,
      hooks,
      report
    );
  };
  // Claude merges the default file. Codex uses it only when it has no explicit source.
  if ((provider === "claude" || entries.length === 0) && files.has(defaultHooksPath)) {
    observeFile(defaultHooksPath);
  }
  for (const entry of entries) {
    if (typeof entry === "string") {
      const path = valid ? parseHookPath(entry) : undefined;
      if (path === undefined) report.gap("Unsupported hook path declaration", manifestField);
      else observeFile(path);
    } else {
      appendHookDeclarations(
        provider,
        plugin,
        asObject(entry),
        manifestField,
        provider === "codex",
        valid,
        hooks,
        report
      );
    }
  }
  return hookFiles;
}

function appendHookDeclarations(
  provider: Provider,
  plugin: string,
  declaration: JsonObject | undefined,
  path: string,
  requiresWrapper: boolean,
  validSource: boolean,
  hooks: NativePluginRuntimeHook[],
  report: Report
): void {
  const wrapped = asObject(declaration?.hooks);
  const validFormat = requiresWrapper
    ? wrapped !== undefined
    : declaration !== undefined && wrapped === undefined;
  if (!validFormat) report.gap("Unsupported or unread hook declaration", path);
  const events = wrapped ?? declaration;
  if (events === undefined) return;

  const first = hooks.length;
  const qualifies = validSource && validFormat;
  const knownEvents = provider === "codex" ? codexHookEvents : claudeHookEvents;
  for (const [event, groups] of Object.entries(events)) {
    if (hooks.length >= maxHookRows) {
      report.gap("Hook action observation limit reached", path);
      break;
    }
    if (!knownEvents.has(event)) {
      report.gap("Unsupported hook event", path);
      continue;
    }
    appendHookEvent(event, groups, qualifies, path, hooks, report);
  }

  const observed = hooks.slice(first);
  if (
    provider === "claude" &&
    observed.length > 0 &&
    observed.every((hook) => hook.actionDigest !== null)
  ) {
    report.capability("hook-loader", plugin);
  }
}

/** Qualifies one retained matcher spelling without equating different declarations. */
export function isComparableHookMatcher(matcher: string): boolean {
  return matcher === "" || matcher === "*" || simpleHookMatcher.test(matcher);
}

function appendHookEvent(
  event: string,
  groups: unknown,
  qualified: boolean,
  path: string,
  hooks: NativePluginRuntimeHook[],
  report: Report
): void {
  if (!Array.isArray(groups)) {
    hooks.push({ event, matcher: null, actionDigest: null });
    report.gap("Unobserved hook action", `${path}#${event}`);
    return;
  }
  for (const rawGroup of groups.slice(0, maxHookRows)) {
    const group = asObject(rawGroup);
    const rawMatcher = group?.matcher;
    const validMatcher =
      rawMatcher === undefined ||
      rawMatcher === null ||
      (typeof rawMatcher === "string" && rawMatcher.length <= maxHookMatcherLength);
    const matcher = validMatcher && typeof rawMatcher === "string" ? rawMatcher : null;
    const comparableMatcher =
      rawMatcher === undefined || (matcher !== null && isComparableHookMatcher(matcher));
    if (!comparableMatcher) report.gap("Unobserved hook matcher", `${path}#${event}`);
    const plainGroup =
      group !== undefined &&
      Object.keys(group).every((key) => key === "matcher" || key === "hooks");
    const handlers = Array.isArray(group?.hooks) ? group.hooks : [undefined];
    for (const handler of handlers) {
      if (hooks.length >= maxHookRows) {
        report.gap("Hook action observation limit reached", path);
        return;
      }
      const actionDigest = qualified && validMatcher ? hookActionDigest(handler) : null;
      if (actionDigest === null) report.gap("Unobserved hook action", `${path}#${event}`);
      const invocation = actionDigest === null ? "unsupported" : observeHookInvocation(handler);
      const comparableAcrossPackages = plainGroup && comparableMatcher && invocation === "literal";
      hooks.push({
        event,
        matcher,
        actionDigest,
        ...(comparableAcrossPackages ? { comparableAcrossPackages: true as const } : {}),
        ...(invocation === "literal" || invocation === "unsupported"
          ? {}
          : { invocationUnobserved: invocation }),
      });
    }
  }
  if (groups.length > maxHookRows) report.gap("Hook group observation limit reached", path);
}

function hookActionDigest(value: unknown): string | null {
  const handler = asObject(value);
  const command = handler?.command;
  if (
    handler?.type !== "command" ||
    typeof command !== "string" ||
    command.length > maxHookActionLength ||
    command.trim() === "" ||
    command.includes("\0") ||
    Object.keys(handler).some((key) => !comparableHookHandlerKeys.has(key) && key !== "asyncRewake")
  )
    return null;

  if (
    (handler.timeout !== undefined &&
      (typeof handler.timeout !== "number" ||
        !Number.isSafeInteger(handler.timeout) ||
        handler.timeout <= 0)) ||
    (handler.async !== undefined && typeof handler.async !== "boolean") ||
    (handler.asyncRewake !== undefined && typeof handler.asyncRewake !== "boolean") ||
    (handler.statusMessage !== undefined &&
      (typeof handler.statusMessage !== "string" || /[\uD800-\uDFFF]/u.test(handler.statusMessage)))
  ) {
    return null;
  }
  const encoded = textEncoder.encode(command);
  if (textDecoder.decode(encoded) !== command) return null;
  const { timeout, async: runsAsync, statusMessage } = handler;
  const hash = createHash("sha256");
  if (timeout === undefined && runsAsync === undefined && statusMessage === undefined) {
    return hash.update(encoded).digest("hex");
  }
  // The prefix separates this fixed-order encoding from legacy digests of raw command bytes.
  return hash
    .update("habitat:hook-action-settings:v1\0")
    .update(JSON.stringify([command, timeout ?? null, runsAsync ?? null, statusMessage ?? null]))
    .digest("hex");
}

/** Inspects the declaration lexically without expanding arguments or resolving executable paths. */
function observeHookInvocation(
  value: unknown
): "literal" | "unsupported" | NonNullable<NativePluginRuntimeHook["invocationUnobserved"]> {
  const handler = asObject(value);
  if (
    typeof handler?.command !== "string" ||
    !Object.keys(handler).every((key) => comparableHookHandlerKeys.has(key))
  ) {
    return "unsupported";
  }

  const [executable, ...args] = handler.command.split(/[ \t]+/u);
  if (executable === undefined || !isCanonicalAbsolutePath(executable)) return "unsupported";
  const executableName = executable.slice(executable.lastIndexOf("/") + 1);
  if (executableName === "env") return "environment-launcher";
  if (shellExecutables.has(executableName)) {
    for (const arg of args) {
      if (arg === "--") break;
      if (shellCommandOption.test(arg)) return "shell-command";
    }
  }
  if (args.some((arg) => substitutionSyntax.test(arg))) return "argument-substitution";
  return args.every(isPlainHookArgument) ? "literal" : "unsupported";
}

function isCanonicalAbsolutePath(path: string): boolean {
  return absolutePath.test(path) && path.split("/").every((part) => part !== "." && part !== "..");
}

function isPlainHookArgument(argument: string): boolean {
  const separator = argument.indexOf("=");
  if (separator === -1) {
    return literalArgument.test(argument) || isCanonicalAbsolutePath(argument);
  }
  const option = argument.slice(0, separator);
  const value = argument.slice(separator + 1);
  return (
    literalOption.test(option) && (literalArgument.test(value) || isCanonicalAbsolutePath(value))
  );
}

function observeCodexExtras(manifest: JsonObject, report: Report): void {
  const pluginInterface = asObject(manifest.interface);
  if (
    manifest.interface !== undefined &&
    (!pluginInterface || Object.keys(pluginInterface).some((key) => !codexInterfaceFields.has(key)))
  ) {
    report.gap("Unobserved Codex interface declaration", "plugin.json#interface");
  }
}

function observeUnsupportedFiles(
  provider: Provider,
  files: PluginFiles,
  hookFiles: ReadonlySet<string>,
  report: Report
): void {
  // App declarations have connector IDs. The mention slug comes from session connector metadata.
  const unsupported =
    provider === "codex"
      ? /^(?:\.app\.json$|\.codex\/|\.agents\/|commands\/|agents\/|output-styles\/|\.migrated-command-skills\/|SKILL\.md$)/iu
      : /^(?:\.lsp\.json$|\.mcpb$|settings\.json$|\.claude\/|bin\/|mods\/|workflows\/|themes\/|monitors\/|evals\/|SKILL\.md$)/iu;
  const artifact = /(?:\.(?:mcpb|dxt)$|\/\.(?:codex-plugin|claude-plugin)\/plugin\.json$)/iu;
  for (const path of files.keys()) {
    const unsupportedHook =
      path.startsWith("hooks/") &&
      path !== defaultHooksPath &&
      !hookFiles.has(path) &&
      (provider === "codex" || /\.(?:json|[cm]?js|ts)$/iu.test(path));
    const sidecar = provider === "codex" && /^skills\/.+\/agents\/openai\.ya?ml$/iu.test(path);
    if (unsupported.test(path) || artifact.test(path) || unsupportedHook || sidecar) {
      report.gap("Unobserved plugin effects", path);
    }
  }
}

function matchesPaths(declaration: unknown, expected: string): boolean {
  const canonical = (item: unknown) => item === expected || item === `${expected}/`;
  return (
    canonical(declaration) ||
    (Array.isArray(declaration) && declaration.length === 1 && canonical(declaration[0]))
  );
}

function asObject(value: unknown): JsonObject | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonObject)
    : undefined;
}

function readJson(bytes: Uint8Array | undefined): JsonObject | undefined {
  const raw = utf8(bytes);
  try {
    return raw === undefined ? undefined : asObject(JSON.parse(raw));
  } catch {
    return undefined;
  }
}

function utf8(bytes: Uint8Array | undefined): string | undefined {
  try {
    return bytes === undefined ? undefined : textDecoder.decode(bytes);
  } catch {
    return undefined;
  }
}
