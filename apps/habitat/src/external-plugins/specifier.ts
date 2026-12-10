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
      readonly aliasName?: string;
    };

// Match Bun's npm package-name boundary (disallow `~` so Bun never falls back
// from an alias parse to SCP/Git parsing on inputs like `a~b@file:...`).
const SCOPED_PACKAGE_RE = /^@[a-z0-9-][a-z0-9-._]*\/[a-z0-9-][a-z0-9-._]*$/u;
const UNSCOPED_PACKAGE_RE = /^[a-z0-9-][a-z0-9-._]*$/u;
const ASCII_WHITESPACE_TRIM_RE = /^[ \t\r\n]+|[ \t\r\n]+$/gu;
const EXACT_SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u;
const GITHUB_SHORTHAND_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:#[^\s]+)?$/u;
const GITLAB_SHORTHAND_RE = /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+(?:#[^\s]+)?$/u;
const SCP_GIT_RE =
  /^[A-Za-z0-9_.-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*:[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+(?:#[^\s]+)?$/u;
const SCP_LIKE_RE = /^[A-Za-z0-9_.-]+@[A-Za-z0-9_.-]+:(?!\/\/)\S/u;
const SCP_HOST_PATH_RE = /^([A-Za-z0-9_.-]+):(?!\/\/)\S/u;
const SCP_ALIAS_REASON =
  'Unsupported plugin specifier: package-name aliases of SCP-like SSH specifiers are not supported. Install the direct SCP-like specifier without a leading "<pkg>@" alias, or use an explicit ssh:// URL.';

function isGitTransportScheme(value: string): boolean {
  return (
    value.startsWith("git+http://") ||
    value.startsWith("git+https://") ||
    value.startsWith("git+ssh://") ||
    value.startsWith("ssh://")
  );
}

function isHttpUrlScheme(value: string): boolean {
  return value.startsWith("http://") || value.startsWith("https://");
}

function isAcceptedRemoteUrlScheme(value: string): boolean {
  return isGitTransportScheme(value) || isHttpUrlScheme(value);
}

function stripFragment(value: string): string {
  const hashIndex = value.indexOf("#");
  return hashIndex === -1 ? value : value.slice(0, hashIndex);
}

function splitSlugAndFragment(slugWithOptionalRef: string): {
  readonly pathPart: string;
  readonly refPart: string;
} {
  const hashIndex = slugWithOptionalRef.indexOf("#");
  if (hashIndex === -1) {
    return { pathPart: slugWithOptionalRef, refPart: "" };
  }
  return {
    pathPart: slugWithOptionalRef.slice(0, hashIndex),
    refPart: slugWithOptionalRef.slice(hashIndex),
  };
}

function validateHostShorthand(value: string):
  | {
      readonly host: "github" | "gitlab" | "bitbucket";
      readonly normalizedUrl: string;
      readonly bunSpecifier: string;
    }
  | undefined {
  if (value.startsWith("github:")) {
    const slug = value.slice("github:".length);
    if (!GITHUB_SHORTHAND_RE.test(slug)) {
      throw new Errors.CLIError(`Invalid GitHub plugin specifier: ${value}`);
    }
    const repoUrl = `https://github.com/${slug}`;
    return { host: "github", normalizedUrl: repoUrl, bunSpecifier: repoUrl };
  }
  if (value.startsWith("gitlab:")) {
    const slug = value.slice("gitlab:".length);
    if (!GITLAB_SHORTHAND_RE.test(slug)) {
      throw new Errors.CLIError(`Invalid GitLab plugin specifier: ${value}`);
    }
    const { pathPart, refPart } = splitSlugAndFragment(slug);
    const repoPath = pathPart.endsWith(".git") ? pathPart : `${pathPart}.git`;
    const canonical = `git+https://gitlab.com/${repoPath}${refPart}`;
    return { host: "gitlab", normalizedUrl: canonical, bunSpecifier: canonical };
  }
  if (value.startsWith("bitbucket:")) {
    const slug = value.slice("bitbucket:".length);
    if (!GITHUB_SHORTHAND_RE.test(slug)) {
      throw new Errors.CLIError(`Invalid Bitbucket plugin specifier: ${value}`);
    }
    const { pathPart, refPart } = splitSlugAndFragment(slug);
    const repoPath = pathPart.endsWith(".git") ? pathPart : `${pathPart}.git`;
    const canonical = `git+https://bitbucket.org/${repoPath}${refPart}`;
    return { host: "bitbucket", normalizedUrl: canonical, bunSpecifier: canonical };
  }
  return undefined;
}

export function isValidNpmPackageName(name: string): boolean {
  if (name.length === 0 || name.length > 214) return false;
  if (name.startsWith(".") || name.startsWith("_")) return false;
  if (name.startsWith("@")) return SCOPED_PACKAGE_RE.test(name);
  return UNSCOPED_PACKAGE_RE.test(name);
}

export function invalidSavedPackageNameReason(
  name: string,
  source: "url" | "tag"
): string | undefined {
  if (name.trim().startsWith("-")) return 'package name must not start with "-".';
  // Tag replay passes name@tag to Bun. URL replay uses the source and retains legacy names.
  const valid =
    source === "tag" ? isValidNpmPackageName(name) : name.length > 0 && !/[#:\s]/u.test(name);
  return valid ? undefined : "Invalid npm package name.";
}

export function isExactSemver(value: string): boolean {
  return EXACT_SEMVER_RE.test(value);
}

function detectUnsupportedGitScheme(value: string): "git+file://" | "git://" | undefined {
  if (value.startsWith("git+file://")) return "git+file://";
  if (value.startsWith("git://")) return "git://";
  return undefined;
}

function trimAsciiWhitespace(value: string): string {
  return value.replace(ASCII_WHITESPACE_TRIM_RE, "");
}

function isExplicitLocalPathOrFile(value: string): boolean {
  return (
    value.startsWith("file:") ||
    value.startsWith("./") ||
    value.startsWith("../") ||
    value === "." ||
    value === ".." ||
    isAbsolute(value)
  );
}

/**
 * Return the rejected Bun 1.3.14 Git scheme (`git+file://` or `git://`) if present standalone,
 * after a package alias (including a malformed prefix), or inside an `npm:` alias target.
 * Keep local paths, qualified URLs, and refs intact during inspection.
 */
export function unsupportedGitScheme(rawInput: string): "git+file://" | "git://" | undefined {
  let candidate = rawInput.trim();
  while (candidate.length > 0) {
    const scheme = detectUnsupportedGitScheme(candidate);
    if (scheme !== undefined) return scheme;
    if (candidate.startsWith("npm:")) {
      candidate = candidate.slice("npm:".length).trim();
      continue;
    }
    if (isExplicitLocalPathOrFile(candidate) || /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//u.test(candidate)) {
      break;
    }
    const head = stripFragment(candidate);
    const atIndex = head.indexOf("@", head.startsWith("@") ? 1 : 0);
    if (atIndex === -1) break;
    const suffix = candidate.slice(atIndex + 1).trim();
    if (SCP_GIT_RE.test(candidate) && !suffix.startsWith("file:")) break;
    candidate = suffix;
  }
  return undefined;
}

/**
 * Reject leading-dash ref segments (including `%23`-encoded `#`). Only an untrimmed
 * explicit local path or `file:` source may contain a literal `#`, preventing
 * JS-vs-Bun whitespace mismatches from bypassing the ref guard.
 */
export function invalidGitRefReason(rawInput: string): string | undefined {
  if (isExplicitLocalPathOrFile(rawInput)) return undefined;
  const normalized = rawInput.replace(/%23/giu, "#");
  const [, ...fragments] = normalized.split("#");
  if (fragments.some((fragment) => fragment.trimStart().startsWith("-"))) {
    return 'Invalid plugin ref: Git ref fragments must not start with "-".';
  }
  return undefined;
}

/**
 * Final-positional guard for `bun add`: only an untrimmed explicit local path/`file:`
 * or a verified `<validNpmPackageName>@file:` alias may carry a literal `#-...` path.
 */
export function invalidBunAddSpecifierReason(specifier: string): string | undefined {
  if (specifier.trim().startsWith("-")) {
    return `Invalid plugin specifier "${specifier}": positional package arguments must not start with "-".`;
  }
  const badRef = invalidGitRefReason(specifier);
  if (badRef === undefined) return undefined;
  if (specifier === trimAsciiWhitespace(specifier) && specifier === specifier.trim()) {
    const head = stripFragment(specifier);
    const atIndex = head.indexOf("@", head.startsWith("@") ? 1 : 0);
    if (atIndex !== -1) {
      const pkgPart = specifier.slice(0, atIndex);
      const suffix = specifier.slice(atIndex + 1);
      if (isValidNpmPackageName(pkgPart) && suffix.startsWith("file:")) {
        return undefined;
      }
    }
  }
  return badRef;
}

/**
 * Reject package-name aliases of Git transport URLs or GitLab/Bitbucket host shorthands that
 * pinned Bun 1.3.14 cannot realize cleanly, naming the rejected class and installable alternatives
 * without echoing raw URLs or credentials.
 */
function unsupportedAliasTargetReason(suffix: string): string | undefined {
  if (SCP_LIKE_RE.test(suffix.trim())) return SCP_ALIAS_REASON;
  if (
    isGitTransportScheme(suffix) ||
    (isHttpUrlScheme(suffix) && stripFragment(suffix).endsWith(".git"))
  ) {
    return 'Unsupported plugin specifier: package-name aliases of Git transport URLs are not supported by Bun 1.3.14. Install the direct Git URL without a leading "<pkg>@" alias, or use an npm registry alias (<pkg>@npm:<target>), local file alias (<pkg>@file:<path>), HTTP(S) tarball alias, or GitHub alias (<pkg>@github:owner/repo).';
  }
  if (suffix.startsWith("gitlab:") || suffix.startsWith("bitbucket:")) {
    return 'Unsupported plugin specifier: package-name aliases of GitLab or Bitbucket shorthands are not supported by Bun 1.3.14. Install the direct repository specifier (gitlab:group/repo, bitbucket:owner/repo, or a git+https:// URL) without a leading "<pkg>@" alias.';
  }
  return undefined;
}

function invalidNpmAliasTargetReason(npmSuffix: string): string | undefined {
  const target = npmSuffix.slice("npm:".length).trim();
  if (target.length === 0) {
    return "Invalid npm alias plugin specifier: target package must not be empty.";
  }
  if (target.startsWith("-")) {
    return 'Invalid plugin tag: tags must not start with "-".';
  }
  const nestedAt = target.indexOf("@", target.startsWith("@") ? 1 : 0);
  if (nestedAt !== -1) {
    const nestedName = target.slice(0, nestedAt);
    const nestedVersion = target.slice(nestedAt + 1);
    if (nestedVersion.length === 0) {
      return "Missing version or tag in npm alias target.";
    }
    if (nestedVersion.trim().startsWith("-")) {
      return 'Invalid plugin tag: tags must not start with "-".';
    }
    if (SCP_LIKE_RE.test(nestedVersion.trim())) return SCP_ALIAS_REASON;
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/u.test(nestedVersion)) {
      return "Unsupported plugin URL scheme in npm alias target.";
    }
    if (!isValidNpmPackageName(nestedName)) {
      return `Invalid npm package name in npm alias target: ${nestedName}`;
    }
    return undefined;
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/u.test(target)) {
    return "Unsupported plugin URL scheme in npm alias target.";
  }
  if (!isValidNpmPackageName(target)) {
    return `Invalid npm package name in npm alias target: ${target}`;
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
  const unsupportedScheme = unsupportedSpecifierReason(tag);
  if (unsupportedScheme !== undefined) return unsupportedScheme;
  const badRef = invalidGitRefReason(rawTag);
  if (badRef !== undefined) return badRef;
  if (rawTag !== tag) {
    return "Plugin tag must not have leading or trailing whitespace.";
  }
  const unsupportedAlias = unsupportedAliasTargetReason(tag);
  if (unsupportedAlias !== undefined) return unsupportedAlias;
  if (tag.startsWith("npm:")) {
    return invalidNpmAliasTargetReason(tag);
  }
  if (
    !tag.startsWith("file:") &&
    !tag.startsWith("http://") &&
    !tag.startsWith("https://") &&
    !tag.startsWith("github:") &&
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/u.test(tag)
  ) {
    return "Unsupported plugin URL scheme in saved tag.";
  }
  return undefined;
}

/**
 * Parse and validate an external plugin specifier before mutating state.
 *
 * Local inputs require an explicit local path prefix (`./`, `../`, `.`, an absolute path) or
 * `file:`/`file://` URL. Registry names and GitHub `owner/repo` shorthand keep their meaning
 * regardless of files present in CWD.
 */
export async function parsePluginInput(
  rawInput: string,
  options: {
    readonly baseDir?: string;
    readonly expandUnfriendly?: (name: string) => Promise<string>;
  } = {}
): Promise<ParsedPluginSpecifier> {
  if (rawInput.trim().length === 0) {
    throw new Errors.CLIError("Plugin specifier must not be empty.");
  }

  const input = trimAsciiWhitespace(rawInput);
  const baseDir = options.baseDir ?? process.cwd();

  if (input.startsWith("-")) {
    throw new Errors.CLIError(
      `Invalid plugin specifier "${input}": specifiers must not start with "-".`
    );
  }

  const unsupported = unsupportedSpecifierReason(rawInput);
  if (unsupported !== undefined) {
    throw new Errors.CLIError(unsupported);
  }

  const inputHead = stripFragment(input);
  const atIndex = inputHead.indexOf("@", inputHead.startsWith("@") ? 1 : 0);
  const pkgPart = input.slice(0, atIndex);
  const suffix = input.slice(atIndex + 1);
  const validAliasName = atIndex !== -1 && isValidNpmPackageName(pkgPart);
  // Only an untrimmed explicit local source or valid top-level <pkg>@file: alias may carry literal `#-...`.
  const badRef = invalidGitRefReason(rawInput);
  if (
    badRef !== undefined &&
    !(
      rawInput === input &&
      rawInput === rawInput.trim() &&
      validAliasName &&
      suffix.startsWith("file:")
    )
  ) {
    throw new Errors.CLIError(badRef);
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

  const scpHost = atIndex === -1 ? undefined : SCP_HOST_PATH_RE.exec(suffix)?.[1];
  if (
    atIndex !== -1 &&
    !validAliasName &&
    (scpHost !== undefined ||
      isAcceptedRemoteUrlScheme(suffix) ||
      ["npm:", "file:", "github:", "gitlab:", "bitbucket:"].some((scheme) =>
        suffix.startsWith(scheme)
      ))
  ) {
    throw new Errors.CLIError(
      'Invalid npm package name or SCP-like SSH user before "@". Use a valid package name for an alias or an explicit ssh:// URL for SSH.'
    );
  }

  // Reject any other standalone unknown URL scheme cleanly
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/u.test(input)) {
    throw new Errors.CLIError(`Unsupported plugin URL scheme: ${input}`);
  }

  // Inspect package@suffix forms BEFORE slash/Git heuristics and SCP matching so leading-dash
  // tags diagnose the tag specifically (e.g. `ext@--registry=http://evil`) and legacy
  // `name@<npm:|file:|remote-url|host-shorthand>` forms are preserved cleanly without colliding
  // with SCP-like `git@host:owner/repo` syntax or GitHub `#ref` fragments containing `@`.
  if (atIndex !== -1) {
    if (validAliasName) {
      if (suffix.length === 0) {
        throw new Errors.CLIError(`Missing version or tag in plugin specifier: ${input}`);
      }
      if (suffix.trim().startsWith("-")) {
        throw new Errors.CLIError('Invalid plugin tag: tags must not start with "-".');
      }
      if (suffix.startsWith("npm:")) {
        const badAlias = invalidNpmAliasTargetReason(suffix);
        if (badAlias !== undefined) {
          throw new Errors.CLIError(badAlias);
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
          aliasName: pkgPart,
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
          aliasName: pkgPart,
          url: `${pkgPart}@${pathToFileURL(localPath).href}`,
          bunSpecifier: `${pkgPart}@file:${localPath}`,
        };
      }
      const unsupportedAlias = unsupportedAliasTargetReason(suffix);
      if (unsupportedAlias !== undefined) {
        throw new Errors.CLIError(unsupportedAlias);
      }
      if (isHttpUrlScheme(suffix)) {
        return {
          type: "repo",
          aliasName: pkgPart,
          url: input,
          bunSpecifier: input,
        };
      }
      const aliasedShorthand = validateHostShorthand(suffix);
      if (aliasedShorthand !== undefined && aliasedShorthand.host === "github") {
        return {
          type: "repo",
          aliasName: pkgPart,
          url: input,
          bunSpecifier: input,
        };
      }
    }
    // SCP-like Git SSH form: git@host:owner/repo[.git][#ref]. Bun 1.3.14 can
    // misroute digit-leading hosts to npm.
    if (scpHost !== undefined && /^\d/u.test(scpHost)) {
      throw new Errors.CLIError(
        "Unsupported plugin specifier: SCP-like SSH specifiers with hosts starting with a digit are ambiguous in Bun 1.3.14. Use an explicit ssh:// URL (for example, ssh://git@<host>/<owner>/<repo>.git)."
      );
    }
    if (SCP_GIT_RE.test(input)) {
      return {
        type: "repo",
        url: input,
        bunSpecifier: input,
      };
    }
    if (validAliasName && /^[a-zA-Z][a-zA-Z0-9+.-]*:/u.test(suffix)) {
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

  if (GITHUB_SHORTHAND_RE.test(input)) {
    const repoUrl = `https://github.com/${input}`;
    return {
      type: "repo",
      url: repoUrl,
      bunSpecifier: repoUrl,
    };
  }

  if (inputHead.endsWith(".git") && (inputHead.includes("/") || !validAliasName)) {
    throw new Errors.CLIError(
      "Invalid plugin specifier: ambiguous bare .git specifier. Use an explicit local path (./, ../, an absolute path, or file:) or a qualified Git URL (such as git+https:// or ssh://)."
    );
  }

  if (input.includes("/")) {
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
