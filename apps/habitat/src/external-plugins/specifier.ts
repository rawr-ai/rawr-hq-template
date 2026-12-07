import { access } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Errors } from "@oclif/core";

export type ParsedPluginSpecifier =
  | {
      readonly type: "npm";
      readonly name: string;
      readonly tag: string;
      readonly explicitTag: boolean;
    }
  | {
      readonly type: "file";
      readonly url: string;
      readonly localPath: string;
      readonly bunSpecifier: string;
    }
  | {
      readonly type: "repo";
      readonly url: string;
      readonly bunSpecifier: string;
    };

const SCOPED_PACKAGE_RE = /^@[a-z0-9-~][a-z0-9-._~]*\/[a-z0-9-~][a-z0-9-._~]*$/u;
const UNSCOPED_PACKAGE_RE = /^[a-z0-9-~][a-z0-9-._~]*$/u;
const EXACT_SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u;
const GITHUB_SHORTHAND_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:#[^\s]+)?$/u;

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

export function isValidNpmPackageName(name: string): boolean {
  if (name.length === 0 || name.length > 214) return false;
  if (name.startsWith(".") || name.startsWith("_")) return false;
  if (name.startsWith("@")) return SCOPED_PACKAGE_RE.test(name);
  return UNSCOPED_PACKAGE_RE.test(name);
}

export function isExactSemver(value: string): boolean {
  return EXACT_SEMVER_RE.test(value);
}

/** Check whether a saved or supplied specifier uses a pinned Bun 1.3.14 unsupported Git scheme. */
export function unsupportedSpecifierReason(rawInput: string): string | undefined {
  const input = rawInput.trim();
  if (input.startsWith("git+file://") || input.startsWith("git://")) {
    return `Unsupported plugin specifier "${input}": git+file:// and git:// URLs are not supported by Bun 1.3.14. Use git+http://, git+https://, an HTTP(S) tarball URL, or a local file path.`;
  }
  return undefined;
}

/** Parse and validate an external plugin specifier before mutating state. */
export async function parsePluginInput(
  rawInput: string,
  options: {
    readonly baseDir?: string;
    readonly expandUnfriendly?: (name: string) => Promise<string>;
    readonly checkLocalPathExists?: (resolvedPath: string) => Promise<boolean>;
  } = {}
): Promise<ParsedPluginSpecifier> {
  const input = rawInput.trim();
  const baseDir = options.baseDir ?? process.cwd();
  const existsCheck = options.checkLocalPathExists ?? pathExists;

  if (input.length === 0) {
    throw new Errors.CLIError("Plugin specifier must not be empty.");
  }

  const unsupported = unsupportedSpecifierReason(input);
  if (unsupported !== undefined) {
    throw new Errors.CLIError(unsupported);
  }

  // file:// URL
  if (input.startsWith("file://")) {
    let localPath: string;
    try {
      localPath = fileURLToPath(input);
    } catch {
      throw new Errors.CLIError(`Invalid file URL plugin specifier: ${input}`);
    }
    return {
      type: "file",
      url: input,
      localPath,
      bunSpecifier: localPath,
    };
  }

  // file: path (resolves relative paths against baseDir: caller CWD for new CLI input, dataDir for saved legacy URLs)
  if (input.startsWith("file:")) {
    const rawPath = input.slice("file:".length);
    if (rawPath.length === 0) {
      throw new Errors.CLIError(`Invalid file plugin specifier: ${input}`);
    }
    const localPath = resolve(baseDir, rawPath);
    return {
      type: "file",
      url: pathToFileURL(localPath).href,
      localPath,
      bunSpecifier: localPath,
    };
  }

  // Explicit relative/absolute local path (tarball or directory)
  if (input.startsWith("./") || input.startsWith("../") || input.startsWith("/") || input === ".") {
    const localPath = resolve(baseDir, input);
    return {
      type: "file",
      url: pathToFileURL(localPath).href,
      localPath,
      bunSpecifier: localPath,
    };
  }

  // github:owner/repo[#ref] shorthand
  if (input.startsWith("github:")) {
    const slug = input.slice("github:".length);
    if (!GITHUB_SHORTHAND_RE.test(slug)) {
      throw new Errors.CLIError(`Invalid GitHub plugin specifier: ${input}`);
    }
    const repoUrl = `https://github.com/${slug}`;
    return {
      type: "repo",
      url: repoUrl,
      bunSpecifier: repoUrl,
    };
  }

  // Qualified remote URL schemes (tarballs or Git repos)
  if (
    input.startsWith("git+http://") ||
    input.startsWith("git+https://") ||
    input.startsWith("git+ssh://") ||
    input.startsWith("http://") ||
    input.startsWith("https://")
  ) {
    return {
      type: "repo",
      url: input,
      bunSpecifier: input,
    };
  }

  // Reject any other unknown URL scheme cleanly
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/u.test(input)) {
    throw new Errors.CLIError(`Unsupported plugin URL scheme: ${input}`);
  }

  // Explicit versioned registry syntax (@scope/name@tag or name@tag) remains decisive before
  // bare local path lookup.
  const isExplicitVersionedScoped =
    input.startsWith("@") && input.includes("/") && input.indexOf("@", 1) !== -1;
  if (isExplicitVersionedScoped) {
    const { name, tag, explicitTag } = splitPackageAndTag(input);
    if (!isValidNpmPackageName(name)) {
      throw new Errors.CLIError(`Invalid npm package name: ${name}`);
    }
    return { type: "npm", name, tag, explicitTag };
  }

  const isExplicitVersionedUnscoped =
    !input.startsWith("@") && !input.includes("/") && input.includes("@");
  if (isExplicitVersionedUnscoped) {
    const { name: rawName, tag, explicitTag } = splitPackageAndTag(input);
    const name = options.expandUnfriendly ? await options.expandUnfriendly(rawName) : rawName;
    if (!isValidNpmPackageName(name)) {
      throw new Errors.CLIError(`Invalid npm package name: ${name}`);
    }
    return { type: "npm", name, tag, explicitTag };
  }

  // Existing bare local path (e.g. "extension.git", "@scope/ext", "my-plugin.tgz",
  // "plugins/my-ext") takes precedence over heuristic .git, GitHub shorthand, and unversioned
  // package names.
  const candidateLocalPath = resolve(baseDir, input);
  if (await existsCheck(candidateLocalPath)) {
    return {
      type: "file",
      url: pathToFileURL(candidateLocalPath).href,
      localPath: candidateLocalPath,
      bunSpecifier: candidateLocalPath,
    };
  }

  // Heuristic *.git repository specifier when no matching local path exists
  if (input.endsWith(".git")) {
    return {
      type: "repo",
      url: input,
      bunSpecifier: input,
    };
  }

  // Unversioned scoped npm package: @scope/name
  if (input.startsWith("@") && input.includes("/")) {
    if (!isValidNpmPackageName(input)) {
      throw new Errors.CLIError(`Invalid npm package name: ${input}`);
    }
    return { type: "npm", name: input, tag: "latest", explicitTag: false };
  }

  // Common GitHub owner/repo[#ref] shorthand
  if (input.includes("/")) {
    if (!GITHUB_SHORTHAND_RE.test(input)) {
      throw new Errors.CLIError(`Invalid GitHub repository plugin specifier: ${input}`);
    }
    const repoUrl = `https://github.com/${input}`;
    return {
      type: "repo",
      url: repoUrl,
      bunSpecifier: repoUrl,
    };
  }

  // Unversioned unscoped npm package or friendly name
  const name = options.expandUnfriendly ? await options.expandUnfriendly(input) : input;
  if (!isValidNpmPackageName(name)) {
    throw new Errors.CLIError(`Invalid npm package name: ${name}`);
  }
  return { type: "npm", name, tag: "latest", explicitTag: false };
}

export function splitPackageAndTag(input: string): {
  readonly name: string;
  readonly tag: string;
  readonly explicitTag: boolean;
} {
  const splitIndex = input.indexOf("@", input.startsWith("@") ? 1 : 0);
  if (splitIndex === -1) {
    return { name: input, tag: "latest", explicitTag: false };
  }
  const name = input.slice(0, splitIndex);
  const tag = input.slice(splitIndex + 1);
  if (tag.length === 0) {
    throw new Errors.CLIError(`Missing version or tag in plugin specifier: ${input}`);
  }
  return { name, tag, explicitTag: true };
}

export function stripTrailingTag(plugin: string): string {
  if (!plugin.includes("@")) return plugin;
  const parts = plugin.split("@");
  const last = parts.at(-1);
  if (last !== undefined && !last.includes("/") && parts.length > 1) {
    parts.pop();
  }
  return parts.join("@");
}
