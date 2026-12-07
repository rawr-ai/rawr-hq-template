import { isAbsolute, resolve } from "node:path";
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
const GITLAB_SHORTHAND_RE = /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+(?:#[^\s]+)?$/u;
const SCP_GIT_RE =
  /^[A-Za-z0-9_.-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+:[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+(?:\.git)?(?:#[^\s]+)?$/u;

function isAcceptedRemoteUrlScheme(value: string): boolean {
  return (
    value.startsWith("git+http://") ||
    value.startsWith("git+https://") ||
    value.startsWith("git+ssh://") ||
    value.startsWith("ssh://") ||
    value.startsWith("http://") ||
    value.startsWith("https://")
  );
}

function validateHostShorthand(
  value: string
): { readonly normalizedUrl: string; readonly bunSpecifier: string } | undefined {
  if (value.startsWith("github:")) {
    const slug = value.slice("github:".length);
    if (!GITHUB_SHORTHAND_RE.test(slug)) {
      throw new Errors.CLIError(`Invalid GitHub plugin specifier: ${value}`);
    }
    const repoUrl = `https://github.com/${slug}`;
    return { normalizedUrl: repoUrl, bunSpecifier: repoUrl };
  }
  if (value.startsWith("gitlab:")) {
    const slug = value.slice("gitlab:".length);
    if (!GITLAB_SHORTHAND_RE.test(slug)) {
      throw new Errors.CLIError(`Invalid GitLab plugin specifier: ${value}`);
    }
    return { normalizedUrl: value, bunSpecifier: value };
  }
  if (value.startsWith("bitbucket:")) {
    const slug = value.slice("bitbucket:".length);
    if (!GITHUB_SHORTHAND_RE.test(slug)) {
      throw new Errors.CLIError(`Invalid Bitbucket plugin specifier: ${value}`);
    }
    return { normalizedUrl: value, bunSpecifier: value };
  }
  return undefined;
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

function detectUnsupportedGitScheme(value: string): "git+file://" | "git://" | undefined {
  if (value.startsWith("git+file://")) return "git+file://";
  if (value.startsWith("git://")) return "git://";
  return undefined;
}

/**
 * Return the rejected Bun 1.3.14 Git scheme (`git+file://` or `git://`) if present standalone or
 * in a `pkg@<spec>` suffix, without echoing full URLs or embedded credentials.
 */
export function unsupportedGitScheme(rawInput: string): "git+file://" | "git://" | undefined {
  const input = rawInput.trim();
  const direct = detectUnsupportedGitScheme(input);
  if (direct !== undefined) return direct;
  const tagSplitIndex = input.indexOf("@", input.startsWith("@") ? 1 : 0);
  if (tagSplitIndex !== -1) {
    return detectUnsupportedGitScheme(input.slice(tagSplitIndex + 1).trim());
  }
  return undefined;
}

/**
 * Check whether a standalone specifier, saved dependency value, or package@tag suffix uses a
 * pinned Bun 1.3.14 unsupported Git scheme (`git+file://` or `git://`). Names only the rejected
 * scheme so stored URLs or credentials are never echoed.
 */
export function unsupportedSpecifierReason(rawInput: string): string | undefined {
  const scheme = unsupportedGitScheme(rawInput);
  if (scheme === undefined) return undefined;
  return `Unsupported plugin specifier (${scheme}): git+file:// and git:// URLs are not supported by Bun 1.3.14. Use git+http://, git+https://, git+ssh://, ssh://, github:, gitlab:, bitbucket:, an HTTP(S) tarball URL, an npm package, or an explicit local path (./, ../, absolute, or file:).`;
}

/** Check whether a saved plugin tag (such as `tag` in `oclif.plugins`) is invalid or unsupported. */
export function unsupportedSavedTagReason(rawTag: string): string | undefined {
  const tag = rawTag.trim();
  if (tag.length === 0) {
    return "Plugin tag must not be empty.";
  }
  if (tag.startsWith("-")) {
    return 'Invalid plugin tag: tags must not start with "-".';
  }
  return unsupportedSpecifierReason(tag);
}

/**
 * Parse and validate an external plugin specifier before mutating state.
 *
 * Local inputs require an explicit local path prefix (`./`, `../`, `.`, an absolute path) or
 * `file:`/`file://` URL. Bare names (`foo`, `@scope/foo`, `owner/repo`, `*.git`) always keep
 * their registry, GitHub shorthand, or Git meaning regardless of files present in CWD.
 */
export async function parsePluginInput(
  rawInput: string,
  options: {
    readonly baseDir?: string;
    readonly expandUnfriendly?: (name: string) => Promise<string>;
  } = {}
): Promise<ParsedPluginSpecifier> {
  const input = rawInput.trim();
  const baseDir = options.baseDir ?? process.cwd();

  if (input.length === 0) {
    throw new Errors.CLIError("Plugin specifier must not be empty.");
  }

  if (input.startsWith("-")) {
    throw new Errors.CLIError(
      `Invalid plugin specifier "${input}": specifiers must not start with "-".`
    );
  }

  const unsupported = unsupportedSpecifierReason(input);
  if (unsupported !== undefined) {
    throw new Errors.CLIError(unsupported);
  }

  // Home-relative paths are not auto-expanded; guide to explicit local path prefix.
  if (input === "~" || input.startsWith("~/")) {
    throw new Errors.CLIError(
      `Invalid plugin specifier "${input}": home-relative paths are not expanded automatically. Use an explicit local path (./, ../, an absolute path, or file:) instead.`
    );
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
      bunSpecifier: `file:${localPath}`,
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
      bunSpecifier: `file:${localPath}`,
    };
  }

  // Explicit relative or absolute local path (tarball or directory)
  if (
    input.startsWith("./") ||
    input.startsWith("../") ||
    input === "." ||
    input === ".." ||
    isAbsolute(input)
  ) {
    const localPath = resolve(baseDir, input);
    return {
      type: "file",
      url: pathToFileURL(localPath).href,
      localPath,
      bunSpecifier: `file:${localPath}`,
    };
  }

  // Legacy host shorthands: github:, gitlab:, bitbucket:
  const hostShorthand = validateHostShorthand(input);
  if (hostShorthand !== undefined) {
    return {
      type: "repo",
      url: hostShorthand.normalizedUrl,
      bunSpecifier: hostShorthand.bunSpecifier,
    };
  }

  // Qualified remote URL schemes (tarballs or Git repos, including ssh://)
  if (isAcceptedRemoteUrlScheme(input)) {
    return {
      type: "repo",
      url: input,
      bunSpecifier: input,
    };
  }

  // Reject any other standalone unknown URL scheme cleanly
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/u.test(input)) {
    throw new Errors.CLIError(`Unsupported plugin URL scheme: ${input}`);
  }

  // Inspect package@suffix forms BEFORE slash/Git heuristics and SCP matching so leading-dash
  // tags diagnose the tag specifically (e.g. `ext@--registry=http://evil`) and legacy
  // `name@<npm:|file:|remote-url|host-shorthand>` forms are preserved cleanly without colliding
  // with SCP-like `git@host:owner/repo` syntax.
  const atIndex = input.indexOf("@", input.startsWith("@") ? 1 : 0);
  if (atIndex !== -1) {
    const pkgPart = input.slice(0, atIndex);
    const suffix = input.slice(atIndex + 1);
    if (suffix.length === 0) {
      throw new Errors.CLIError(`Missing version or tag in plugin specifier: ${input}`);
    }
    if (suffix.trim().startsWith("-")) {
      throw new Errors.CLIError('Invalid plugin tag: tags must not start with "-".');
    }
    if (isValidNpmPackageName(pkgPart)) {
      if (suffix.startsWith("npm:")) {
        if (suffix.length === "npm:".length) {
          throw new Errors.CLIError(`Invalid npm alias plugin specifier: ${input}`);
        }
        return {
          type: "npm",
          name: pkgPart,
          tag: suffix,
          explicitTag: true,
        };
      }
      if (suffix.startsWith("file://")) {
        let localPath: string;
        try {
          localPath = fileURLToPath(suffix);
        } catch {
          throw new Errors.CLIError(`Invalid file URL plugin specifier: ${input}`);
        }
        return {
          type: "repo",
          url: `${pkgPart}@${suffix}`,
          bunSpecifier: `${pkgPart}@file:${localPath}`,
        };
      }
      if (suffix.startsWith("file:")) {
        const rawPath = suffix.slice("file:".length);
        if (rawPath.length === 0) {
          throw new Errors.CLIError(`Invalid file plugin specifier: ${input}`);
        }
        const localPath = resolve(baseDir, rawPath);
        return {
          type: "repo",
          url: `${pkgPart}@${pathToFileURL(localPath).href}`,
          bunSpecifier: `${pkgPart}@file:${localPath}`,
        };
      }
      if (isAcceptedRemoteUrlScheme(suffix)) {
        return {
          type: "repo",
          url: input,
          bunSpecifier: input,
        };
      }
      if (validateHostShorthand(suffix) !== undefined) {
        return {
          type: "repo",
          url: input,
          bunSpecifier: input,
        };
      }
    }
    // SCP-like Git SSH form: git@host.tld:owner/repo[.git][#ref]
    if (SCP_GIT_RE.test(input)) {
      return {
        type: "repo",
        url: input,
        bunSpecifier: input,
      };
    }
    if (isValidNpmPackageName(pkgPart) && /^[a-zA-Z][a-zA-Z0-9+.-]*:/u.test(suffix)) {
      throw new Errors.CLIError(`Unsupported plugin URL scheme in tag for ${pkgPart}.`);
    }
  }

  // Scoped npm package: @scope/name[@tag] (decisive regardless of CWD files)
  if (input.startsWith("@") && input.includes("/")) {
    const { name, tag, explicitTag } = splitPackageAndTag(input);
    const badTag = unsupportedSavedTagReason(tag);
    if (badTag !== undefined) {
      throw new Errors.CLIError(badTag);
    }
    if (!isValidNpmPackageName(name)) {
      throw new Errors.CLIError(`Invalid npm package name: ${name}`);
    }
    return { type: "npm", name, tag, explicitTag };
  }

  // Bare *.git repository specifier (decisive regardless of CWD files)
  if (input.endsWith(".git")) {
    return {
      type: "repo",
      url: input,
      bunSpecifier: input,
    };
  }

  // Common GitHub owner/repo[#ref] shorthand vs path-like local paths (e.g. dir/sub/x.tgz)
  if (input.includes("/")) {
    if (GITHUB_SHORTHAND_RE.test(input)) {
      const repoUrl = `https://github.com/${input}`;
      return {
        type: "repo",
        url: repoUrl,
        bunSpecifier: repoUrl,
      };
    }
    throw new Errors.CLIError(
      `Invalid plugin specifier "${input}": local paths require an explicit prefix (./, ../, an absolute path, or file:). For example, use "./${input}".`
    );
  }

  // Unscoped npm package or friendly name (decisive regardless of CWD files)
  const { name: rawName, tag, explicitTag } = splitPackageAndTag(input);
  const badTag = unsupportedSavedTagReason(tag);
  if (badTag !== undefined) {
    throw new Errors.CLIError(badTag);
  }
  const name = options.expandUnfriendly ? await options.expandUnfriendly(rawName) : rawName;
  if (!isValidNpmPackageName(name)) {
    throw new Errors.CLIError(`Invalid npm package name: ${name}`);
  }
  return { type: "npm", name, tag, explicitTag };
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
