import { spawn } from "node:child_process";
import { chmod, cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Command, Config, Errors, ux } from "@oclif/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BunPackageManager, parseUntrustedPackages } from "../../src/external-plugins/bun-runner";
import {
  PluginsInstallCommand,
  PluginsResetCommand,
  UPDATE_HOOK,
} from "../../src/external-plugins/commands";
import {
  ExternalPluginsManager,
  formatBlockedScriptsWarning,
  hasNonEmptyUrl,
  matchInstalledPackageNameFromDeps,
  normaliseUpdateTag,
  preflightBlockingManifestDependencies,
} from "../../src/external-plugins/manager";
import {
  invalidBunAddSpecifierReason,
  invalidGitRefReason,
  parsePluginInput,
  unsupportedSavedTagReason,
  unsupportedSpecifierReason,
} from "../../src/external-plugins/specifier";
import {
  applyTrustedDependenciesState,
  buildNormalizedPjson,
  captureDataDirSnapshot,
  normalizePluginRegistrations,
  readTrustedDependenciesState,
  replaceManifestObjectAtomically,
  restoreDataDirSnapshot,
  withDataDirLock,
} from "../../src/external-plugins/state";
import { attachAppNativeCommand } from "../../src/harness/oclif/source-bundle";
import * as hostExports from "../../src/host";
import { sourceBundle } from "../../src/oclif";

const cliRoot = fileURLToPath(new URL("../..", import.meta.url));
const workspaceRoot = fileURLToPath(new URL("../../../..", import.meta.url));
const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

describe("external CLI plugins specifier and argv mapping", () => {
  it("preserves npm name, tag, range, pin, explicit local paths, file:, file://, Git, and HTTP(S) tarball forms", async () => {
    const dir = await makeTempDir("habitat-specifier-");
    const existingLocal = path.join(dir, "local-ext.tgz");
    await writeFile(existingLocal, "fixture");

    await expect(parsePluginInput("my-plugin")).resolves.toEqual({
      type: "npm",
      name: "my-plugin",
      tag: "latest",
      explicitTag: false,
    });
    await expect(parsePluginInput("@scope/ext@^1.0.0")).resolves.toEqual({
      type: "npm",
      name: "@scope/ext",
      tag: "^1.0.0",
      explicitTag: true,
    });
    await expect(parsePluginInput("@scope/ext@1.0.0")).resolves.toEqual({
      type: "npm",
      name: "@scope/ext",
      tag: "1.0.0",
      explicitTag: true,
    });
    await expect(parsePluginInput("git+https://example.invalid/org/ext.git")).resolves.toEqual({
      type: "repo",
      url: "git+https://example.invalid/org/ext.git",
      bunSpecifier: "git+https://example.invalid/org/ext.git",
    });
    await expect(parsePluginInput("git+ssh://git@example.invalid/org/ext.git")).resolves.toEqual({
      type: "repo",
      url: "git+ssh://git@example.invalid/org/ext.git",
      bunSpecifier: "git+ssh://git@example.invalid/org/ext.git",
    });
    await expect(parsePluginInput("git+http://127.0.0.1:9999/ext.git")).resolves.toEqual({
      type: "repo",
      url: "git+http://127.0.0.1:9999/ext.git",
      bunSpecifier: "git+http://127.0.0.1:9999/ext.git",
    });
    await expect(
      parsePluginInput("https://example.invalid/releases/ext-1.0.0.tgz")
    ).resolves.toEqual({
      type: "repo",
      url: "https://example.invalid/releases/ext-1.0.0.tgz",
      bunSpecifier: "https://example.invalid/releases/ext-1.0.0.tgz",
    });
    await expect(parsePluginInput("org/ext")).resolves.toEqual({
      type: "repo",
      url: "https://github.com/org/ext",
      bunSpecifier: "https://github.com/org/ext",
    });
    await expect(parsePluginInput("github:org/ext#v1")).resolves.toEqual({
      type: "repo",
      url: "https://github.com/org/ext#v1",
      bunSpecifier: "https://github.com/org/ext#v1",
    });

    const fileUrl = pathToFileURL(existingLocal).href;
    await expect(parsePluginInput(fileUrl)).resolves.toEqual({
      type: "file",
      url: fileUrl,
      localPath: existingLocal,
      bunSpecifier: `file:${existingLocal}`,
    });
    await expect(parsePluginInput(`file:${existingLocal}`)).resolves.toEqual({
      type: "file",
      url: fileUrl,
      localPath: existingLocal,
      bunSpecifier: `file:${existingLocal}`,
    });
    await expect(parsePluginInput(existingLocal)).resolves.toEqual({
      type: "file",
      url: fileUrl,
      localPath: existingLocal,
      bunSpecifier: `file:${existingLocal}`,
    });
    await expect(parsePluginInput("./local-ext.tgz", { baseDir: dir })).resolves.toEqual({
      type: "file",
      url: fileUrl,
      localPath: existingLocal,
      bunSpecifier: `file:${existingLocal}`,
    });
  });

  it("keeps bare package and GitHub inputs independent of CWD and rejects ambiguous bare .git", async () => {
    const callerDir = await makeTempDir("habitat-cwd-collisions-");
    const bareFooDir = path.join(callerDir, "foo");
    const scopedDir = path.join(callerDir, "@scope/foo");
    const ownerRepoDir = path.join(callerDir, "owner/repo");
    const extGitDir = path.join(callerDir, "extension.git");
    await mkdir(bareFooDir, { recursive: true });
    await mkdir(scopedDir, { recursive: true });
    await mkdir(ownerRepoDir, { recursive: true });
    await mkdir(extGitDir, { recursive: true });

    // Bare package-like names MUST NOT be silently hijacked by matching CWD files/directories
    await expect(parsePluginInput("foo", { baseDir: callerDir })).resolves.toEqual({
      type: "npm",
      name: "foo",
      tag: "latest",
      explicitTag: false,
    });
    await expect(parsePluginInput("@scope/foo", { baseDir: callerDir })).resolves.toEqual({
      type: "npm",
      name: "@scope/foo",
      tag: "latest",
      explicitTag: false,
    });
    await expect(parsePluginInput("owner/repo", { baseDir: callerDir })).resolves.toEqual({
      type: "repo",
      url: "https://github.com/owner/repo",
      bunSpecifier: "https://github.com/owner/repo",
    });
    await expect(parsePluginInput("extension.git", { baseDir: callerDir })).rejects.toThrow(
      "ambiguous bare .git"
    );

    // Explicit ./, ../, absolute, and file: prefixes resolve locally
    await expect(parsePluginInput("./foo", { baseDir: callerDir })).resolves.toEqual({
      type: "file",
      url: pathToFileURL(bareFooDir).href,
      localPath: bareFooDir,
      bunSpecifier: `file:${bareFooDir}`,
    });
    await expect(parsePluginInput("./@scope/foo", { baseDir: callerDir })).resolves.toEqual({
      type: "file",
      url: pathToFileURL(scopedDir).href,
      localPath: scopedDir,
      bunSpecifier: `file:${scopedDir}`,
    });
    await expect(parsePluginInput("./extension.git", { baseDir: callerDir })).resolves.toEqual({
      type: "file",
      url: pathToFileURL(extGitDir).href,
      localPath: extGitDir,
      bunSpecifier: `file:${extGitDir}`,
    });
    const nestedDir = path.join(callerDir, "sub");
    await mkdir(nestedDir, { recursive: true });
    await expect(parsePluginInput("../foo", { baseDir: nestedDir })).resolves.toEqual({
      type: "file",
      url: pathToFileURL(bareFooDir).href,
      localPath: bareFooDir,
      bunSpecifier: `file:${bareFooDir}`,
    });

    // Saved relative file: URL resolves against explicit baseDir (dataDir), not caller CWD
    const dataDir = path.join(callerDir, "nested/data");
    const expectedFromDataDir = path.resolve(dataDir, "../sibling-ext.tgz");
    await expect(
      parsePluginInput("file:../sibling-ext.tgz", { baseDir: dataDir })
    ).resolves.toEqual({
      type: "file",
      url: pathToFileURL(expectedFromDataDir).href,
      localPath: expectedFromDataDir,
      bunSpecifier: `file:${expectedFromDataDir}`,
    });
  });

  it("explicitly rejects unsupported Git schemes (standalone and @tag suffix), leading-dash specifiers, and unknown schemes without echoing raw URLs", async () => {
    const fileReason = unsupportedSpecifierReason("git+file:///secret-user:secret-token@/tmp/repo");
    expect(fileReason).toContain("git+file://");
    expect(fileReason).toContain("not supported by Habitat");
    expect(fileReason).not.toContain("secret-token");
    const gitReason = unsupportedSpecifierReason("git://user:pass@example.invalid/org/repo.git");
    expect(gitReason).toContain("git://");
    expect(gitReason).toContain("not supported by Habitat");
    expect(gitReason).not.toContain("user:pass");

    for (const badSpec of [
      "git+file:///tmp/repo",
      "git://example.invalid/org/repo.git",
      "@scope/ext@git+file:///tmp/repo",
      "@scope/ext@git://example.invalid/org/repo.git",
      "ext@git+file:///tmp/repo",
      "ext@git://example.invalid/org/repo.git",
      // R-a: nested npm: alias targets (with and without nested @version)
      "ext@npm:other@git+file:///secret:tok@/tmp/repo",
      "ext@npm:git+file:///secret:tok@/tmp/repo",
      "ext@npm:other@git://user:pass@example.invalid/org/repo.git",
      "ext@npm:git://user:pass@example.invalid/org/repo.git",
      "@scope/ext@npm:@s/other@git+file:///tmp/repo",
    ]) {
      const reason = unsupportedSpecifierReason(badSpec);
      expect(reason, badSpec).toBeDefined();
      expect(reason, badSpec).not.toContain("secret:tok");
      expect(reason, badSpec).not.toContain("user:pass");
      await expect(parsePluginInput(badSpec), badSpec).rejects.toThrow(
        "Unsupported plugin specifier"
      );
    }

    // R-a saved tag & manifest preflight coverage for the four nested npm: forms
    for (const savedNpmTarget of [
      "npm:other@git+file:///secret:tok@/tmp/repo",
      "npm:git+file:///secret:tok@/tmp/repo",
      "npm:other@git://user:pass@example.invalid/org/repo.git",
      "npm:git://user:pass@example.invalid/org/repo.git",
    ]) {
      const tagReason = unsupportedSavedTagReason(savedNpmTarget);
      expect(tagReason, savedNpmTarget).toContain("Unsupported plugin specifier");
      expect(tagReason, savedNpmTarget).not.toContain("secret:tok");
      expect(tagReason, savedNpmTarget).not.toContain("user:pass");
      const manifestBlocker = await preflightBlockingManifestDependencies({
        bin: "habitat",
        dataDir: "/tmp/data",
        pjsonPath: "/tmp/data/package.json",
        dependencies: { "@fixture/nested-alias": savedNpmTarget },
        userPlugins: [],
      });
      expect(manifestBlocker?.message, savedNpmTarget).toContain("Habitat cannot replay");
      expect(manifestBlocker?.message, savedNpmTarget).toContain("@fixture/nested-alias");
      expect(manifestBlocker?.message, savedNpmTarget).not.toContain("secret:tok");
      expect(manifestBlocker?.message, savedNpmTarget).not.toContain("user:pass");
    }

    // R-d/e: explicitly rejected package-name aliases of Git transports & GitLab/Bitbucket
    for (const badGitAlias of [
      "my-ext@git+https://example.invalid/org/ext.git",
      "my-ext@git+http://127.0.0.1:9999/org/ext.git",
      "my-ext@git+ssh://git@example.invalid/org/ext.git",
      "my-ext@ssh://git@example.invalid/org/ext.git",
      "my-ext@https://example.invalid/org/ext.git",
    ]) {
      await expect(parsePluginInput(badGitAlias), badGitAlias).rejects.toThrow(
        "package-name aliases of Git transport URLs are not supported by Habitat"
      );
    }
    for (const badHostAlias of ["my-ext@gitlab:org/sub/ext#main", "my-ext@bitbucket:org/ext#v2"]) {
      await expect(parsePluginInput(badHostAlias), badHostAlias).rejects.toThrow(
        "package-name aliases of GitLab or Bitbucket shorthands are not supported by Habitat"
      );
    }
    expect(unsupportedSavedTagReason("git+https://example.invalid/org/ext.git")).toContain(
      "package-name aliases of Git transport URLs"
    );
    expect(unsupportedSavedTagReason("gitlab:org/sub/ext#main")).toContain(
      "package-name aliases of GitLab or Bitbucket shorthands"
    );
    expect(unsupportedSavedTagReason("bitbucket:org/ext#v2")).toContain(
      "package-name aliases of GitLab or Bitbucket shorthands"
    );

    for (const digitHost of ["127.0.0.1", "1", "1fixture", "1fixture.invalid"]) {
      const scp = `git@${digitHost}:team/repo`;
      await expect(parsePluginInput(scp)).rejects.toThrow(
        "SCP-like SSH specifiers with hosts starting with a digit are ambiguous"
      );
      await expect(parsePluginInput(scp)).rejects.toThrow("Habitat requires an explicit ssh://");
    }

    // R-j: reject leading-dash Git ref fragments across new, saved tag, nested alias, and manifest
    for (const badRefSpec of [
      "git+https://example.invalid/org/ext.git#--benign-option-ref",
      "github:org/ext#-v1",
      "org/ext#-v1",
      "gitlab:org/ext#--benign-ref",
      "bitbucket:org/ext#-v1",
      "git@fixture:team/ext#-x",
      "ssh://git@fixture.invalid/team/ext#-x",
      "ext@npm:other#--benign-ref",
    ]) {
      expect(invalidGitRefReason(badRefSpec), badRefSpec).toContain('must not start with "-"');
      await expect(parsePluginInput(badRefSpec), badRefSpec).rejects.toThrow(
        'Invalid plugin ref: Git ref fragments must not start with "-".'
      );
    }
    expect(unsupportedSavedTagReason("npm:other#--benign-ref")).toContain(
      'Invalid plugin ref: Git ref fragments must not start with "-".'
    );
    expect(
      (
        await preflightBlockingManifestDependencies({
          bin: "habitat",
          dataDir: "/tmp/data",
          pjsonPath: "/tmp/data/package.json",
          dependencies: {
            "@fixture/bad-ref": "git+https://example.invalid/org/ext.git#--benign-option-ref",
          },
          userPlugins: [],
        })
      )?.message
    ).toContain("leading-dash Git ref");

    for (const dashSpec of [
      "--force",
      "-f",
      "ext@--flag",
      "@scope/ext@--flag",
      "ext@--registry=http://evil",
      "@scope/ext@--registry=http://evil",
      "ext@npm:--flag",
      "ext@npm:other@--flag",
    ]) {
      await expect(parsePluginInput(dashSpec), dashSpec).rejects.toThrow('must not start with "-"');
    }
    await expect(parsePluginInput("ext@--registry=http://evil")).rejects.toThrow(
      'Invalid plugin tag: tags must not start with "-".'
    );

    // Path-like non-prefixed local paths and ~/... guide operators to explicit local path prefixes
    await expect(parsePluginInput("dir/sub/x.tgz")).rejects.toThrow('use "./dir/sub/x.tgz"');
    await expect(parsePluginInput("~/x")).rejects.toThrow("explicit local path");

    await expect(parsePluginInput("ftp://example.invalid/ext.tgz")).rejects.toThrow(
      "Unsupported plugin URL scheme"
    );
    await expect(parsePluginInput("my-ext@ftp://example.invalid/ext.tgz")).rejects.toThrow(
      "Unsupported plugin URL scheme"
    );
    await expect(parsePluginInput("   ")).rejects.toThrow("must not be empty");

    // Defense-in-depth: BunPackageManager rejects leading-dash positional args before spawning Bun
    const bunPm = new BunPackageManager({
      config: { scopedEnvVar: () => undefined } as unknown as Config,
    });
    await expect(bunPm.add(["--evil"], { cwd: cliRoot })).rejects.toThrow(
      'must not start with "-"'
    );
    await expect(bunPm.remove(["--evil"], { cwd: cliRoot })).rejects.toThrow(
      'must not start with "-"'
    );
    await expect(bunPm.update(["--evil"], { cwd: cliRoot })).rejects.toThrow(
      'must not start with "-"'
    );
    await expect(bunPm.info("--evil", { cwd: cliRoot })).rejects.toThrow('must not start with "-"');
  });

  it("refuses invalid references and ambiguous inputs before any package-manager operation", async () => {
    const dataDir = await makeTempDir("habitat-plugin-preflight-");
    const pjsonPath = path.join(dataDir, "package.json");
    const config = {
      bin: "habitat",
      dataDir,
      name: "@habitat-ai/cli",
      pjson: { oclif: {} },
      runHook: async () => ({ successes: [], failures: [] }),
      scopedEnvVar: () => undefined,
    } as unknown as Config;
    const denied = vi.fn(() => {
      throw new Error("Package manager is disabled for preflight fixtures");
    });
    vi.spyOn(BunPackageManager.prototype, "assertAvailable").mockReturnValue("/mock/bun");
    for (const method of [
      "add",
      "update",
      "remove",
      "info",
      "installFrozenNoSave",
      "listUntrusted",
    ] as const) {
      vi.spyOn(BunPackageManager.prototype, method).mockImplementation(denied);
    }
    const warn = vi.spyOn(ux, "warn").mockImplementation(() => {});

    try {
      const refReason = 'Git ref fragments must not start with "-".';
      const badUrl = "git+https://fixture.invalid/team/repo.git#main#-fixture";
      const localFilename = "file:./fixture#main#-fixture.tgz";
      const namedFile = `fixture-package@${localFilename}`;
      const nestedFile = `npm:fixture-package@${localFilename}`;
      for (const [input, diagnostic] of [
        [badUrl, refReason],
        ["git+https://fixture.invalid/team/repo.git#main#-fixture#tail", refReason],
        ["git+https://fixture.invalid/team/repo.git%23--inert-ref", refReason],
        ["a~b@file:./fixture#--inert-ref", refReason],
        ["a~b@file:///tmp/fixture%23--inert-ref", refReason],
        ["@fixture/a~b@file:./fixture#--inert-ref", refReason],
        ["\u00A0file:/tmp/fixture#--inert-ref", refReason],
        ["\u000Bfile:/tmp/fixture#--inert-ref", refReason],
        ["\u000Cfile:/tmp/fixture#--inert-ref", refReason],
        ["\uFEFFfile:/tmp/fixture#--inert-ref", refReason],
        [" file:/tmp/fixture#--inert-ref", refReason],
        ["\u00A0fixture-package@file:./fixture#--inert-ref.tgz", refReason],
        ["extension@git@fixture.invalid:team/repo", "package-name aliases of SCP-like SSH"],
        [
          "@fixture/extension@git@fixture.invalid:team/repo",
          "package-name aliases of SCP-like SSH",
        ],
        ["extension.git", "ambiguous bare .git"],
        ["Invalid!@git://fixture.invalid/team/repo.git", "Unsupported plugin specifier (git://)"],
        ["@fixture/Invalid!@git+file:///tmp/repo", "Unsupported plugin specifier (git+file://)"],
        ["Name@github:owner/repo", 'Invalid npm package name or SCP-like SSH user before "@"'],
        ["_x@github:owner/repo", 'Invalid npm package name or SCP-like SSH user before "@"'],
        ["Name@gitlab:group/repo", 'Invalid npm package name or SCP-like SSH user before "@"'],
        ["Name@bitbucket:owner/repo", 'Invalid npm package name or SCP-like SSH user before "@"'],
        ["Name@file:./local.tgz", 'Invalid npm package name or SCP-like SSH user before "@"'],
        ["Name@npm:other", 'Invalid npm package name or SCP-like SSH user before "@"'],
        [
          "Name@https://fixture.invalid/ext.tgz",
          'Invalid npm package name or SCP-like SSH user before "@"',
        ],
        [
          "Invalid!@fixture.invalid:team/repo",
          'Invalid npm package name or SCP-like SSH user before "@"',
        ],
        ["a~b@file:./local.tgz", 'Invalid npm package name or SCP-like SSH user before "@"'],
        [
          "@fixture/a~b@file:./local.tgz",
          'Invalid npm package name or SCP-like SSH user before "@"',
        ],
      ] as const) {
        await expect(
          new PluginsInstallCommand([input, "--silent"], config).run(),
          input
        ).rejects.toThrow(diagnostic);
      }

      const manager = new ExternalPluginsManager({ config });
      const name = "@fixture/saved";
      const whitespaceInertCases = [
        "\u00A0file:/tmp/fixture#--inert-ref",
        "\u000Bfile:/tmp/fixture#--inert-ref",
        "\u000Cfile:/tmp/fixture#--inert-ref",
        "\uFEFFfile:/tmp/fixture#--inert-ref",
        " file:/tmp/fixture#--inert-ref",
      ] as const;
      for (const source of [
        { url: badUrl, tag: "latest" },
        { url: "a~b@file:./fixture#--inert-ref", tag: "latest" },
        { url: "a~b@file:///tmp/fixture%23--inert-ref", tag: "latest" },
        { url: "\u00A0file:/tmp/fixture#--inert-ref", tag: "latest" },
        { url: "\uFEFFfile:/tmp/fixture#--inert-ref", tag: "latest" },
        { tag: "main#next#-fixture" },
        { tag: namedFile },
        { tag: nestedFile },
        { tag: "a~b@file:./fixture#--inert-ref" },
        { tag: "a~b@file:///tmp/fixture%23--inert-ref" },
        ...whitespaceInertCases.map((tag) => ({ tag })),
      ]) {
        const saved = JSON.stringify({
          oclif: { schema: 1, plugins: [{ name, type: "user", ...source }] },
        });
        await writeFile(pjsonPath, saved);
        await expect(manager.update()).resolves.toBeUndefined();
        expect(warn).toHaveBeenLastCalledWith(expect.stringContaining(refReason));
        await expect(
          new PluginsResetCommand(["--hard", "--reinstall"], config).run()
        ).rejects.toThrow(refReason);
        expect(await readFile(pjsonPath, "utf8")).toBe(saved);
      }
      for (const [registration, diagnostic] of [
        [{ name: "composite@next", tag: "latest" }, "Invalid npm package name."],
        [{ name: "a~b", tag: localFilename }, "Invalid npm package name."],
        [{ name: "@fixture/a~b", tag: localFilename }, "Invalid npm package name."],
        [
          { name: "@fixture/invalid#name", url: "https://github.com/team/repo" },
          "Invalid npm package name.",
        ],
        [{ name: "-invalid-name", tag: "latest" }, 'package name must not start with "-"'],
        [{ name, tag: "git@fixture.invalid:team/repo" }, "package-name aliases of SCP-like SSH"],
        [{ name, tag: "-next" }, 'tags must not start with "-"'],
        [{ name, tag: "" }, "Plugin tag must not be empty."],
        [
          { name, tag: "\u00A0file:/tmp/fixture" },
          "Plugin tag must not have leading or trailing whitespace.",
        ],
        [
          { name, tag: " file:/tmp/fixture" },
          "Plugin tag must not have leading or trailing whitespace.",
        ],
      ] as const) {
        const saved = JSON.stringify({
          oclif: { schema: 1, plugins: [{ type: "user", ...registration }] },
        });
        await writeFile(pjsonPath, saved);
        await expect(
          new PluginsResetCommand(["--hard", "--reinstall"], config).run()
        ).rejects.toThrow(diagnostic);
        expect(await readFile(pjsonPath, "utf8")).toBe(saved);
      }

      for (const dep of [
        badUrl,
        namedFile,
        nestedFile,
        "a~b@file:./fixture#--inert-ref",
        "a~b@file:///tmp/fixture%23--inert-ref",
        ...whitespaceInertCases,
      ]) {
        const saved = JSON.stringify({
          dependencies: { [name]: dep },
          oclif: { schema: 1, plugins: [] },
        });
        await writeFile(pjsonPath, saved);
        await expect(manager.update(), dep).rejects.toThrow("leading-dash Git ref");
        await expect(
          manager.update({ onBlockedManifestDependency: "warn" }),
          dep
        ).resolves.toBeUndefined();
        expect(warn).toHaveBeenLastCalledWith(expect.stringContaining("leading-dash Git ref"));
        await expect(
          new PluginsResetCommand(["--hard", "--reinstall"], config).run(),
          dep
        ).rejects.toThrow("leading-dash Git ref");
        expect(await readFile(pjsonPath, "utf8")).toBe(saved);
      }
      // Final-positional guard for `bun add` rejects tilde-alias, encoded %23, and leading-whitespace
      // forms while preserving untrimmed local paths and valid <pkg>@file: aliases.
      for (const unsafePositional of [
        "a~b@file:/tmp/fixture#--inert-ref.tgz",
        "a~b@file:/tmp/fixture%23--inert-ref.tgz",
        "@fixture/a~b@file:/tmp/fixture#--inert-ref.tgz",
        "git+https://fixture.invalid/team/repo.git%23--inert-ref",
        ...whitespaceInertCases,
      ]) {
        expect(invalidBunAddSpecifierReason(unsafePositional), unsafePositional).toContain(
          refReason
        );
      }
      expect(
        invalidBunAddSpecifierReason("fixture-package@file:/tmp/fixture#main#-fixture.tgz")
      ).toBeUndefined();
      expect(invalidBunAddSpecifierReason("file:/tmp/fixture#main#-fixture.tgz")).toBeUndefined();
      const literalPath = path.join(dataDir, "fixture#main#-fixture.tgz");
      await expect(parsePluginInput(localFilename, { baseDir: dataDir })).resolves.toEqual({
        type: "file",
        url: pathToFileURL(literalPath).href,
        localPath: literalPath,
        bunSpecifier: `file:${literalPath}`,
      });
      await expect(parsePluginInput(namedFile, { baseDir: dataDir })).resolves.toEqual({
        type: "repo",
        aliasName: "fixture-package",
        url: `fixture-package@${pathToFileURL(literalPath).href}`,
        bunSpecifier: `fixture-package@file:${literalPath}`,
      });
      expect(unsupportedSavedTagReason(localFilename)).toBeUndefined();
      expect(
        await preflightBlockingManifestDependencies({
          bin: "habitat",
          dataDir,
          pjsonPath,
          userPlugins: [],
          dependencies: { [name]: localFilename },
        })
      ).toBeUndefined();
      expect(denied).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("rejects install-time invalid saved plugin names and rolls back cleanly without affecting siblings", async () => {
    const dataDir = await makeTempDir("habitat-plugin-invalid-name-");
    const pjsonPath = path.join(dataDir, "package.json");
    const baseline = JSON.stringify(
      {
        name: "@habitat-ai/cli",
        private: true,
        dependencies: { "@fixture/sibling": "1.0.0" },
        oclif: {
          schema: 1,
          plugins: [{ name: "@fixture/sibling", type: "user", tag: "1.0.0" }],
        },
      },
      null,
      2
    );
    await writeFile(pjsonPath, `${baseline}\n`);
    const config = {
      bin: "habitat",
      dataDir,
      name: "@habitat-ai/cli",
      pjson: { oclif: {} },
      runHook: async () => ({ successes: [], failures: [] }),
      scopedEnvVar: () => undefined,
    } as unknown as Config;

    vi.spyOn(BunPackageManager.prototype, "assertAvailable").mockReturnValue("/mock/bun");
    const addSpy = vi.spyOn(BunPackageManager.prototype, "add").mockImplementation(async () => {
      throw new Error("bun add must not be called when local package.json name is invalid");
    });

    try {
      const manager = new ExternalPluginsManager({ config });
      for (const [badName, expectedMessage] of [
        ["bad:name", "Invalid npm package name."],
        ["bad name", "Invalid npm package name."],
        ["bad#name", "Invalid npm package name."],
        ["-bad-name", 'package name must not start with "-"'],
      ] as const) {
        const pkgDir = await makeTempDir("habitat-bad-name-pkg-");
        await writeFile(
          path.join(pkgDir, "package.json"),
          JSON.stringify({ name: badName, version: "1.0.0", oclif: {} })
        );
        const spec = await parsePluginInput(pkgDir);
        await expect(manager.install(spec), badName).rejects.toThrow(expectedMessage);
        expect(await readFile(pjsonPath, "utf8")).toBe(`${baseline}\n`);
      }
      expect(addSpy).not.toHaveBeenCalled();

      // Also exercise post-bun-add repo name resolution rollback (for Git/remote packages).
      addSpy.mockImplementationOnce(async () => {
        const current = JSON.parse(await readFile(pjsonPath, "utf8")) as {
          dependencies?: Record<string, string>;
        };
        current.dependencies = {
          ...current.dependencies,
          "bad:repo-name": "git+https://fixture.invalid/team/bad.git",
        };
        await writeFile(pjsonPath, `${JSON.stringify(current, null, 2)}\n`);
        return { stdout: "", stderr: "" };
      });
      const repoSpec = await parsePluginInput("git+https://fixture.invalid/team/bad.git");
      await expect(manager.install(repoSpec)).rejects.toThrow(
        'Cannot install plugin "bad:repo-name": Invalid npm package name.'
      );
      expect(await readFile(pjsonPath, "utf8")).toBe(`${baseline}\n`);

      // Legacy uppercase local plugin reinstall over an existing dependency still receives
      // `<name>@file:` qualification when its path carries no unsafe ref fragment.
      const upperDir = await makeTempDir("habitat-upper-reinstall-");
      await writeFile(
        path.join(upperDir, "package.json"),
        JSON.stringify({ name: "Hab17Upper", version: "1.0.0", oclif: {} })
      );
      const upperBaseline = JSON.stringify(
        {
          name: "@habitat-ai/cli",
          private: true,
          dependencies: { Hab17Upper: `file:${upperDir}` },
          oclif: {
            schema: 1,
            plugins: [{ name: "Hab17Upper", type: "user", url: `file:${upperDir}` }],
          },
        },
        null,
        2
      );
      await writeFile(pjsonPath, `${upperBaseline}\n`);
      let capturedTarget: string | undefined;
      addSpy.mockImplementationOnce(async (specifiers) => {
        capturedTarget = specifiers[0];
        throw new Error("stop-after-capture");
      });
      await expect(manager.install(await parsePluginInput(upperDir))).rejects.toThrow(
        "stop-after-capture"
      );
      expect(capturedTarget).toBe(`Hab17Upper@file:${upperDir}`);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("detects hosted shorthand conflicts for HTTPS, www., aliased GitHub, and SCP replays while preserving working SSH and unregistered controls", async () => {
    const dataDir = await makeTempDir("habitat-hosted-conflict-");
    const pjsonPath = path.join(dataDir, "package.json");

    for (const [dep, url, expectedConflict] of [
      [
        "github:hab17/repo",
        "https://www.github.com/hab17/repo",
        "github: conflicts with HTTPS replay",
      ],
      [
        "github:hab17/repo",
        "https://WWW.GitHub.com/hab17/repo.git",
        "github: conflicts with HTTPS replay",
      ],
      [
        "github:hab17/repo",
        "hab17-ext@https://www.github.com/hab17/repo",
        "github: conflicts with HTTPS replay",
      ],
      ["github:hab17/repo", "git@github.com:hab17/repo.git", "github: conflicts with SCP replay"],
      ["github:hab17/repo", "git@github.com:hab17/repo", "github: conflicts with SCP replay"],
      ["gitlab:hab17/repo", "git@gitlab.com:hab17/repo.git", "gitlab: conflicts with SCP replay"],
      [
        "gitlab:hab17/repo",
        "https://www.gitlab.com/hab17/repo.git",
        "gitlab: conflicts with HTTPS replay",
      ],
      [
        "bitbucket:hab17/repo",
        "git@bitbucket.org:hab17/repo.git",
        "bitbucket: conflicts with SCP replay",
      ],
      ["github:Owner/Repo", "https://github.com/owner/repo", "github: conflicts with HTTPS replay"],
      ["github:hab17/repo", "http://github.com/hab17/repo", "github: conflicts with HTTP replay"],
      [
        "bitbucket:Owner/Repo",
        "git@bitbucket.org:owner/repo.git",
        "bitbucket: conflicts with SCP replay",
      ],
      [
        "bitbucket:hab17/repo",
        "https://www.bitbucket.org/hab17/repo",
        "bitbucket: conflicts with HTTPS replay",
      ],
    ] as const) {
      const result = await preflightBlockingManifestDependencies({
        bin: "habitat",
        dataDir,
        pjsonPath,
        dependencies: { "hab17-ext": dep },
        userPlugins: [{ name: "hab17-ext", type: "user", url }],
      });
      expect(result?.message, `${dep} vs ${url}`).toContain(`hab17-ext (${expectedConflict})`);
    }

    // Working SSH, matching aliased github: shorthand, and unregistered controls must not be blocked.
    for (const [dep, userPlugins] of [
      [
        "gitlab:hab17/repo",
        [
          {
            name: "hab17-ext",
            type: "user" as const,
            url: "git+ssh://git@gitlab.com/hab17/repo.git",
          },
        ],
      ],
      [
        "gitlab:hab17/repo",
        [{ name: "hab17-ext", type: "user" as const, url: "ssh://git@gitlab.com/hab17/repo.git" }],
      ],
      [
        "github:hab17/repo",
        [{ name: "hab17-ext", type: "user" as const, url: "hab17-ext@github:hab17/repo" }],
      ],
      ["gitlab:hab17/repo", []],
    ] as const) {
      const result = await preflightBlockingManifestDependencies({
        bin: "habitat",
        dataDir,
        pjsonPath,
        dependencies: { "hab17-ext": dep },
        userPlugins,
      });
      expect(result, dep).toBeUndefined();
    }
  });

  it("rolls back newly invalid Oclif plugins in update and UPDATE_HOOK while preserving prior state, trust, links, excluded entries, and pins", async () => {
    const dataDir = await makeTempDir("habitat-update-invalid-");
    const pjsonPath = path.join(dataDir, "package.json");
    const linkedRoot = await makeTempDir("habitat-linked-intact-");
    const updatingDir = path.join(dataDir, "node_modules", "@fixture/updating");
    const pinnedDir = path.join(dataDir, "node_modules", "@fixture/pinned");
    await mkdir(updatingDir, { recursive: true });
    await mkdir(pinnedDir, { recursive: true });
    const validUpdatingPjson = JSON.stringify({
      name: "@fixture/updating",
      version: "1.0.0",
      oclif: { bin: "habitat", commands: "./dist/commands" },
    });
    const validPinnedPjson = JSON.stringify({
      name: "@fixture/pinned",
      version: "1.0.0",
      oclif: { bin: "habitat", commands: "./dist/commands" },
    });
    await writeFile(path.join(updatingDir, "package.json"), validUpdatingPjson);
    await writeFile(path.join(pinnedDir, "package.json"), validPinnedPjson);

    const baseline = `${JSON.stringify(
      {
        name: "@habitat-ai/cli",
        private: true,
        dependencies: {
          "@fixture/updating": "latest",
          "@fixture/pinned": "1.0.0",
        },
        trustedDependencies: ["@fixture/trust-sentinel"],
        oclif: {
          schema: 1,
          plugins: [
            { name: "@fixture/updating", type: "user", tag: "latest" },
            { name: "@fixture/pinned", type: "user", tag: "1.0.0" },
            { name: "@fixture/linked", type: "link", root: linkedRoot },
            { name: "@fixture/skipped", type: "user", url: "git+file:///tmp/unsupported" },
          ],
        },
      },
      null,
      2
    )}\n`;
    await writeFile(pjsonPath, baseline);

    const config = {
      bin: "habitat",
      dataDir,
      name: "@habitat-ai/cli",
      pjson: { oclif: {} },
      runHook: async () => ({ successes: [], failures: [] }),
      scopedEnvVar: () => undefined,
    } as unknown as Config;

    vi.spyOn(BunPackageManager.prototype, "assertAvailable").mockReturnValue("/mock/bun");
    vi.spyOn(ux, "warn").mockImplementation(() => {});
    vi.spyOn(BunPackageManager.prototype, "add").mockImplementation(async () => {
      // Simulate upstream publishing 1.1.0 without an `oclif` section.
      await writeFile(
        path.join(updatingDir, "package.json"),
        JSON.stringify({ name: "@fixture/updating", version: "1.1.0" })
      );
      return { stdout: "", stderr: "" };
    });
    vi.spyOn(BunPackageManager.prototype, "update").mockResolvedValue({ stdout: "", stderr: "" });
    vi.spyOn(BunPackageManager.prototype, "listUntrusted").mockResolvedValue([]);

    try {
      const manager = new ExternalPluginsManager({ config });
      await expect(manager.update()).rejects.toThrow("plugin is invalid");
      expect(await readFile(pjsonPath, "utf8")).toBe(baseline);
      expect(await readFile(path.join(updatingDir, "package.json"), "utf8")).toBe(
        validUpdatingPjson
      );
      expect(await readFile(path.join(pinnedDir, "package.json"), "utf8")).toBe(validPinnedPjson);

      // Native UPDATE_HOOK must also refuse and leave prior state byte-identical.
      await expect(
        UPDATE_HOOK.call(
          {
            config,
            error: (msg: string) => {
              throw new Error(msg);
            },
          } as never,
          { config, context: {} as never } as never
        )
      ).rejects.toThrow("plugin is invalid");
      expect(await readFile(pjsonPath, "utf8")).toBe(baseline);
      expect(await readFile(path.join(updatingDir, "package.json"), "utf8")).toBe(
        validUpdatingPjson
      );
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("rejects unaliased URL/file/Git replay renaming a plugin or adding an unexpected key while preserving explicit aliases", async () => {
    const dataDir = await makeTempDir("habitat-update-rename-");
    const pjsonPath = path.join(dataDir, "package.json");
    const config = {
      bin: "habitat",
      dataDir,
      name: "@habitat-ai/cli",
      pjson: { oclif: {} },
      runHook: async () => ({ successes: [], failures: [] }),
      scopedEnvVar: () => undefined,
    } as unknown as Config;

    vi.spyOn(BunPackageManager.prototype, "assertAvailable").mockReturnValue("/mock/bun");
    vi.spyOn(BunPackageManager.prototype, "listUntrusted").mockResolvedValue([]);
    const addSpy = vi.spyOn(BunPackageManager.prototype, "add");

    try {
      const manager = new ExternalPluginsManager({ config });

      // 1. Unaliased file: local directory renamed from @fixture/file-ext to @fixture/renamed-file
      const localDir = await makeTempDir("habitat-renamed-local-");
      await writeFile(
        path.join(localDir, "package.json"),
        JSON.stringify({
          name: "@fixture/renamed-file",
          version: "1.1.0",
          oclif: { bin: "habitat", commands: "./dist/commands" },
        })
      );
      const installedFileDir = path.join(dataDir, "node_modules", "@fixture/file-ext");
      await mkdir(installedFileDir, { recursive: true });
      const origFilePkg = JSON.stringify({
        name: "@fixture/file-ext",
        version: "1.0.0",
        oclif: { bin: "habitat", commands: "./dist/commands" },
      });
      await writeFile(path.join(installedFileDir, "package.json"), origFilePkg);
      const fileBaseline = `${JSON.stringify(
        {
          name: "@habitat-ai/cli",
          private: true,
          dependencies: { "@fixture/file-ext": `file:${localDir}` },
          trustedDependencies: [],
          oclif: {
            schema: 1,
            plugins: [
              { name: "@fixture/file-ext", type: "user", url: pathToFileURL(localDir).href },
            ],
          },
        },
        null,
        2
      )}\n`;
      await writeFile(pjsonPath, fileBaseline);
      addSpy.mockImplementation(async () => {
        throw new Error("bun add must not be called for a renamed local file source");
      });
      await expect(manager.update()).rejects.toThrow("@fixture/renamed-file");
      expect(await readFile(pjsonPath, "utf8")).toBe(fileBaseline);
      expect(await readFile(path.join(installedFileDir, "package.json"), "utf8")).toBe(origFilePkg);
      expect(addSpy).not.toHaveBeenCalled();

      // 2. Unaliased Git replay adds an unexpected dependency key -> refuses and rolls back
      const gitDir = path.join(dataDir, "node_modules", "@fixture/git-ext");
      await mkdir(gitDir, { recursive: true });
      const origGitPkg = JSON.stringify({
        name: "@fixture/git-ext",
        version: "1.0.0",
        oclif: { bin: "habitat", commands: "./dist/commands" },
      });
      await writeFile(path.join(gitDir, "package.json"), origGitPkg);
      const gitBaseline = `${JSON.stringify(
        {
          name: "@habitat-ai/cli",
          private: true,
          dependencies: {
            "@fixture/git-ext": "git+https://fixture.invalid/team/ext.git",
            "@fixture/sibling": "1.0.0",
          },
          oclif: {
            schema: 1,
            plugins: [
              {
                name: "@fixture/git-ext",
                type: "user",
                url: "git+https://fixture.invalid/team/ext.git",
              },
            ],
          },
        },
        null,
        2
      )}\n`;
      await writeFile(pjsonPath, gitBaseline);
      addSpy.mockImplementationOnce(async () => {
        const cur = JSON.parse(await readFile(pjsonPath, "utf8")) as {
          dependencies: Record<string, string>;
        };
        cur.dependencies["@fixture/unexpected-name"] = "git+https://fixture.invalid/team/ext.git";
        await writeFile(pjsonPath, `${JSON.stringify(cur, null, 2)}\n`);
        return { stdout: "", stderr: "" };
      });
      await expect(manager.update()).rejects.toThrow("@fixture/unexpected-name");
      expect(await readFile(pjsonPath, "utf8")).toBe(gitBaseline);
      expect(await readFile(path.join(gitDir, "package.json"), "utf8")).toBe(origGitPkg);

      // 3. Unaliased Git replay overwrites an existing sibling key -> refuses and rolls back
      addSpy.mockImplementationOnce(async () => {
        const cur = JSON.parse(await readFile(pjsonPath, "utf8")) as {
          dependencies: Record<string, string>;
        };
        cur.dependencies["@fixture/sibling"] = "git+https://fixture.invalid/team/ext.git";
        await writeFile(pjsonPath, `${JSON.stringify(cur, null, 2)}\n`);
        return { stdout: "", stderr: "" };
      });
      await expect(manager.update()).rejects.toThrow("@fixture/sibling");
      expect(await readFile(pjsonPath, "utf8")).toBe(gitBaseline);

      // 4. Explicit aliases preserve batching and allow different upstream package.json names.
      const aliasDir = path.join(dataDir, "node_modules", "hab17-alias");
      const npmAliasDir = path.join(dataDir, "node_modules", "hab17-npm-alias");
      await mkdir(aliasDir, { recursive: true });
      await mkdir(npmAliasDir, { recursive: true });
      await writeFile(
        path.join(aliasDir, "package.json"),
        JSON.stringify({
          name: "@fixture/upstream-name",
          version: "1.1.0",
          oclif: { bin: "habitat", commands: "./dist/commands" },
        })
      );
      await writeFile(
        path.join(npmAliasDir, "package.json"),
        JSON.stringify({
          name: "@fixture/upstream-npm",
          version: "1.1.0",
          oclif: { bin: "habitat", commands: "./dist/commands" },
        })
      );
      const aliasBaseline = `${JSON.stringify(
        {
          name: "@habitat-ai/cli",
          private: true,
          dependencies: {
            "hab17-alias": "https://fixture.invalid/ext.tgz",
            "hab17-npm-alias": "npm:@fixture/upstream-npm",
          },
          oclif: {
            schema: 1,
            plugins: [
              {
                name: "hab17-alias",
                type: "user",
                url: "hab17-alias@https://fixture.invalid/ext.tgz",
              },
              {
                name: "hab17-npm-alias",
                type: "user",
                url: "hab17-npm-alias@npm:@fixture/upstream-npm",
              },
            ],
          },
        },
        null,
        2
      )}\n`;
      await writeFile(pjsonPath, aliasBaseline);
      addSpy.mockClear();
      addSpy.mockResolvedValueOnce({ stdout: "", stderr: "" });
      await expect(manager.update()).resolves.toBeUndefined();
      // Both explicit-key URL entries must batch into a single bun.add call.
      expect(addSpy).toHaveBeenCalledTimes(1);
      expect(addSpy.mock.calls[0]?.[0]).toEqual([
        "hab17-alias@https://fixture.invalid/ext.tgz",
        "hab17-npm-alias@npm:@fixture/upstream-npm",
      ]);

      // 5. Ordinary same-key registry input saved as a URL requires exact manifest name and nonempty name.
      const regUrlDir = path.join(dataDir, "node_modules", "@fixture/reg-url");
      await mkdir(regUrlDir, { recursive: true });
      const regUrlBaseline = `${JSON.stringify(
        {
          name: "@habitat-ai/cli",
          private: true,
          dependencies: { "@fixture/reg-url": "latest" },
          oclif: {
            schema: 1,
            plugins: [{ name: "@fixture/reg-url", type: "user", url: "@fixture/reg-url@latest" }],
          },
        },
        null,
        2
      )}\n`;
      await writeFile(pjsonPath, regUrlBaseline);
      await writeFile(
        path.join(regUrlDir, "package.json"),
        JSON.stringify({
          name: "@fixture/reg-url",
          version: "1.0.0",
          oclif: { bin: "habitat", commands: "./dist/commands" },
        })
      );
      addSpy.mockImplementationOnce(async () => {
        await writeFile(
          path.join(regUrlDir, "package.json"),
          JSON.stringify({
            name: "@fixture/different-reg",
            version: "1.1.0",
            oclif: { bin: "habitat", commands: "./dist/commands" },
          })
        );
        return { stdout: "", stderr: "" };
      });
      await expect(manager.update()).rejects.toThrow("@fixture/different-reg");
      expect(await readFile(pjsonPath, "utf8")).toBe(regUrlBaseline);

      // Empty manifest name must also fail validation and roll back.
      addSpy.mockImplementationOnce(async () => {
        await writeFile(
          path.join(regUrlDir, "package.json"),
          JSON.stringify({
            name: "   ",
            version: "1.1.0",
            oclif: { bin: "habitat", commands: "./dist/commands" },
          })
        );
        return { stdout: "", stderr: "" };
      });
      await expect(manager.update()).rejects.toThrow('non-empty "name"');
      expect(await readFile(pjsonPath, "utf8")).toBe(regUrlBaseline);

      // Missing resolved dependency key for an updated plugin must fail and roll back.
      addSpy.mockImplementationOnce(async () => {
        const cur = JSON.parse(await readFile(pjsonPath, "utf8")) as {
          dependencies: Record<string, string>;
        };
        delete cur.dependencies["@fixture/reg-url"];
        await writeFile(pjsonPath, `${JSON.stringify(cur, null, 2)}\n`);
        return { stdout: "", stderr: "" };
      });
      await expect(manager.update()).rejects.toThrow('did not resolve under "@fixture/reg-url"');
      expect(await readFile(pjsonPath, "utf8")).toBe(regUrlBaseline);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("does not overwrite host Oclif exitCodes when updating a valid extension that declares its own exitCodes", async () => {
    const hostRoot = await makeTempDir("habitat-host-exitcodes-");
    await writeFile(
      path.join(hostRoot, "package.json"),
      JSON.stringify({ name: "@fixture/host-cli", version: "1.0.0", oclif: { bin: "habitat" } })
    );
    const hostConfig = await Config.load({
      devPlugins: false,
      root: hostRoot,
      userPlugins: false,
    });
    const baselineExit = new Errors.CLIError("host before update").oclif.exit;
    expect(baselineExit).toBe(2);

    const dataDir = await makeTempDir("habitat-update-exitcodes-");
    const pjsonPath = path.join(dataDir, "package.json");
    const extDir = path.join(dataDir, "node_modules", "@fixture/custom-exit-ext");
    await mkdir(extDir, { recursive: true });
    await writeFile(
      path.join(extDir, "package.json"),
      JSON.stringify({
        name: "@fixture/custom-exit-ext",
        version: "1.1.0",
        oclif: {
          bin: "habitat",
          commands: "./dist/commands",
          exitCodes: { default: 42 },
        },
      })
    );
    await writeFile(
      pjsonPath,
      `${JSON.stringify(
        {
          name: "@habitat-ai/cli",
          private: true,
          dependencies: { "@fixture/custom-exit-ext": "latest" },
          oclif: {
            schema: 1,
            plugins: [{ name: "@fixture/custom-exit-ext", type: "user", tag: "latest" }],
          },
        },
        null,
        2
      )}\n`
    );

    const config = {
      bin: "habitat",
      dataDir,
      name: "@habitat-ai/cli",
      pjson: { oclif: {} },
      runHook: async () => ({ successes: [], failures: [] }),
      scopedEnvVar: () => undefined,
    } as unknown as Config;

    vi.spyOn(BunPackageManager.prototype, "assertAvailable").mockReturnValue("/mock/bun");
    vi.spyOn(BunPackageManager.prototype, "add").mockResolvedValue({ stdout: "", stderr: "" });
    vi.spyOn(BunPackageManager.prototype, "update").mockResolvedValue({ stdout: "", stderr: "" });
    vi.spyOn(BunPackageManager.prototype, "listUntrusted").mockResolvedValue([]);

    try {
      await UPDATE_HOOK.call(
        {
          config,
          error: (msg: string) => {
            throw new Error(msg);
          },
        } as never,
        { config: hostConfig, context: {} as never } as never
      );
      expect(new Errors.CLIError("host after update").oclif.exit).toBe(baselineExit);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("preserves legacy Bun-accepted forms (npm: aliases, name@file:, name@remote, gitlab/bitbucket/ssh, SCP-like, owner/foo.tgz) and raw-nonempty url precedence", async () => {
    const dir = await makeTempDir("habitat-legacy-forms-");
    const localArchive = path.join(dir, "local.tgz");
    const localArchiveUrl = pathToFileURL(localArchive).href;

    for (const [input, expected] of [
      [
        "alias@npm:other",
        {
          type: "npm",
          name: "alias",
          tag: "npm:other",
          explicitTag: true,
        },
      ],
      [
        "alias@npm:@scope/other@1.0.0",
        {
          type: "npm",
          name: "alias",
          tag: "npm:@scope/other@1.0.0",
          explicitTag: true,
        },
      ],
      [
        "@fixture/alias@npm:other",
        {
          type: "npm",
          name: "@fixture/alias",
          tag: "npm:other",
          explicitTag: true,
        },
      ],
      [
        "my-ext@file:./local.tgz",
        {
          type: "repo",
          aliasName: "my-ext",
          url: `my-ext@${localArchiveUrl}`,
          bunSpecifier: `my-ext@file:${localArchive}`,
        },
      ],
      [
        "@scope/ext@file:./local.tgz",
        {
          type: "repo",
          aliasName: "@scope/ext",
          url: `@scope/ext@${localArchiveUrl}`,
          bunSpecifier: `@scope/ext@file:${localArchive}`,
        },
      ],
      [
        `my-ext@${localArchiveUrl}`,
        {
          type: "repo",
          aliasName: "my-ext",
          url: `my-ext@${localArchiveUrl}`,
          bunSpecifier: `my-ext@file:${localArchive}`,
        },
      ],
      [
        "owner/foo.tgz",
        {
          type: "repo",
          url: "https://github.com/owner/foo.tgz",
          bunSpecifier: "https://github.com/owner/foo.tgz",
        },
      ],
      [
        "owner/repo#feature@-foo",
        {
          type: "repo",
          url: "https://github.com/owner/repo#feature@-foo",
          bunSpecifier: "https://github.com/owner/repo#feature@-foo",
        },
      ],
      [
        "owner/repo#feature@",
        {
          type: "repo",
          url: "https://github.com/owner/repo#feature@",
          bunSpecifier: "https://github.com/owner/repo#feature@",
        },
      ],
      [
        "my-ext@https://example.invalid/ext-1.0.0.tgz",
        {
          type: "repo",
          aliasName: "my-ext",
          url: "my-ext@https://example.invalid/ext-1.0.0.tgz",
          bunSpecifier: "my-ext@https://example.invalid/ext-1.0.0.tgz",
        },
      ],
      [
        "my-ext@https://github.com/org/ext",
        {
          type: "repo",
          aliasName: "my-ext",
          url: "my-ext@https://github.com/org/ext",
          bunSpecifier: "my-ext@https://github.com/org/ext",
        },
      ],
      [
        "my-ext@github:org/ext#v1",
        {
          type: "repo",
          aliasName: "my-ext",
          url: "my-ext@github:org/ext#v1",
          bunSpecifier: "my-ext@github:org/ext#v1",
        },
      ],
      [
        "gitlab:org/sub/ext#main",
        {
          type: "repo",
          url: "git+https://gitlab.com/org/sub/ext.git#main",
          bunSpecifier: "git+https://gitlab.com/org/sub/ext.git#main",
        },
      ],
      [
        "bitbucket:org/ext#v2",
        {
          type: "repo",
          url: "git+https://bitbucket.org/org/ext.git#v2",
          bunSpecifier: "git+https://bitbucket.org/org/ext.git#v2",
        },
      ],
      [
        "ssh://git@example.invalid/org/ext.git",
        {
          type: "repo",
          url: "ssh://git@example.invalid/org/ext.git",
          bunSpecifier: "ssh://git@example.invalid/org/ext.git",
        },
      ],
      [
        "git@fixture:team/example-extension",
        {
          type: "repo",
          url: "git@fixture:team/example-extension",
          bunSpecifier: "git@fixture:team/example-extension",
        },
      ],
      [
        "git@fixture:team/example-extension.git",
        {
          type: "repo",
          url: "git@fixture:team/example-extension.git",
          bunSpecifier: "git@fixture:team/example-extension.git",
        },
      ],
      [
        "git@example.invalid:org/ext",
        {
          type: "repo",
          url: "git@example.invalid:org/ext",
          bunSpecifier: "git@example.invalid:org/ext",
        },
      ],
      [
        "git@example.invalid:org/ext.git",
        {
          type: "repo",
          url: "git@example.invalid:org/ext.git",
          bunSpecifier: "git@example.invalid:org/ext.git",
        },
      ],
    ] as const) {
      await expect(parsePluginInput(input, { baseDir: dir }), input).resolves.toEqual(expected);
    }

    // No-network resolver regression: plain SCP user@host must match by exact URL, never alias
    // on the SSH username `git`, while verified `pkg@source` aliases match via `aliasName`.
    const scpSpec = await parsePluginInput("git@example.com:team/example-extension.git");
    expect(scpSpec.type).toBe("repo");
    if (scpSpec.type === "repo") {
      expect(scpSpec.aliasName).toBeUndefined();
      const unchangedScpDeps = {
        git: "1.0.1",
        "example-extension": "git@example.com:team/example-extension.git",
      };
      expect(matchInstalledPackageNameFromDeps(scpSpec, unchangedScpDeps, unchangedScpDeps)).toBe(
        "example-extension"
      );
    }
    const shortScpSpec = await parsePluginInput("git@fixture:team/example-extension");
    expect(shortScpSpec.type).toBe("repo");
    if (shortScpSpec.type === "repo") {
      expect(shortScpSpec.aliasName).toBeUndefined();
      const unchangedShortScpDeps = {
        git: "1.0.1",
        "other-ext": "git@fixture:team/example-extension-extra",
        "hab17-scp-git-fixture": "git@fixture:team/example-extension",
      };
      expect(
        matchInstalledPackageNameFromDeps(
          shortScpSpec,
          unchangedShortScpDeps,
          unchangedShortScpDeps
        )
      ).toBe("hab17-scp-git-fixture");
      // Textual prefix must never match a different SCP repo path
      const prefixOnlyScpDeps = {
        git: "1.0.1",
        "other-ext": "git@fixture:team/example-extension-extra",
      };
      expect(
        matchInstalledPackageNameFromDeps(shortScpSpec, prefixOnlyScpDeps, prefixOnlyScpDeps)
      ).toBeUndefined();
    }
    const sshSpec = await parsePluginInput("ssh://git@fixture.invalid/team/example-extension");
    expect(sshSpec.type).toBe("repo");
    if (sshSpec.type === "repo") {
      expect(sshSpec.aliasName).toBeUndefined();
      const unchangedSshDeps = {
        "other-ext": "ssh://git@fixture.invalid/team/example-extension-extra",
        "example-extension": "ssh://git@fixture.invalid/team/example-extension",
      };
      expect(matchInstalledPackageNameFromDeps(sshSpec, unchangedSshDeps, unchangedSshDeps)).toBe(
        "example-extension"
      );
      const prefixOnlySshDeps = {
        "other-ext": "ssh://git@fixture.invalid/team/example-extension-extra",
      };
      expect(
        matchInstalledPackageNameFromDeps(sshSpec, prefixOnlySshDeps, prefixOnlySshDeps)
      ).toBeUndefined();
    }
    const namedAliasSpec = await parsePluginInput("my-ext@https://example.invalid/ext-1.0.0.tgz");
    expect(namedAliasSpec.type).toBe("repo");
    if (namedAliasSpec.type === "repo") {
      expect(namedAliasSpec.aliasName).toBe("my-ext");
      const unchangedAliasDeps = {
        "my-ext": "https://example.invalid/ext-1.0.0.tgz",
        other: "1.0.0",
      };
      expect(
        matchInstalledPackageNameFromDeps(namedAliasSpec, unchangedAliasDeps, unchangedAliasDeps)
      ).toBe("my-ext");
    }

    // Literal local filenames containing `#-` must remain valid explicit local paths/aliases
    const hashLocal = path.join(dir, "fixture#-suffix.tgz");
    const hashLocalUrl = pathToFileURL(hashLocal).href;
    await expect(parsePluginInput("./fixture#-suffix.tgz", { baseDir: dir })).resolves.toEqual({
      type: "file",
      url: hashLocalUrl,
      localPath: hashLocal,
      bunSpecifier: `file:${hashLocal}`,
    });
    await expect(
      parsePluginInput("my-ext@file:./fixture#-suffix.tgz", { baseDir: dir })
    ).resolves.toEqual({
      type: "repo",
      aliasName: "my-ext",
      url: `my-ext@${hashLocalUrl}`,
      bunSpecifier: `my-ext@file:${hashLocal}`,
    });

    // Raw nonempty url is active (whitespace-only stays active so parse rejects it instead of falling through to tag)
    expect(hasNonEmptyUrl({ name: "a", type: "user", url: "   ", tag: "latest" })).toBe(true);
    expect(
      hasNonEmptyUrl({ name: "a", type: "user", url: "file:///tmp/x.tgz", tag: "latest" })
    ).toBe(true);
    expect(hasNonEmptyUrl({ name: "a", type: "user", url: "", tag: "latest" })).toBe(false);
    expect(hasNonEmptyUrl({ name: "a", type: "user", tag: "latest" })).toBe(false);
  });

  it("places positional -- terminator before Bun package specifiers in real spawned argv", async () => {
    const dir = await makeTempDir("habitat-argv-witness-");
    const logFile = path.join(dir, "spawns.jsonl");
    const preloadPath = path.join(dir, "preload.mjs");
    await writeFile(
      preloadPath,
      `import { appendFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import childProcess from "node:child_process";
import { mock } from "bun:test";
const origSpawn = childProcess.spawn;
mock.module("node:child_process", () => ({
  ...childProcess,
  spawn(command, args = [], options) {
    if (Array.isArray(args) && ["add", "remove", "update", "info"].includes(args[0])) {
      appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ command, args }) + "\\n");
      const fake = new EventEmitter();
      fake.stdout = new EventEmitter();
      fake.stdout.setEncoding = () => {};
      fake.stderr = new EventEmitter();
      fake.stderr.setEncoding = () => {};
      queueMicrotask(() => fake.emit("close", 0));
      return fake;
    }
    return origSpawn.call(this, command, args, options);
  },
}));
`
    );
    const runnerImport = pathToFileURL(
      path.join(cliRoot, "src/external-plugins/bun-runner.ts")
    ).href;
    const probe = await runChild(
      "bun",
      [
        "--preload",
        preloadPath,
        "-e",
        `import { BunPackageManager } from ${JSON.stringify(runnerImport)};
         const pm = new BunPackageManager({ config: { npmRegistry: "http://127.0.0.1:1", scopedEnvVar: () => undefined } });
         await pm.add(["@fixture/ext@1.0.0"], { cwd: ${JSON.stringify(dir)}, force: true, noCache: true });
         await pm.update(["@fixture/ext"], { cwd: ${JSON.stringify(dir)}, noCache: true });
         await pm.remove(["@fixture/ext"], { cwd: ${JSON.stringify(dir)} });
         await pm.info("@fixture/ext", { cwd: ${JSON.stringify(dir)} });`,
      ],
      { cwd: cliRoot }
    );
    expect(probe.exitCode, probe.stderr || probe.stdout).toBe(0);
    const calls = (await readFile(logFile, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { args: string[] });
    expect(calls.map((c) => c.args)).toEqual([
      [
        "add",
        "--omit=dev",
        "--force",
        "--no-cache",
        "--registry=http://127.0.0.1:1",
        "--",
        "@fixture/ext@1.0.0",
      ],
      ["update", "--omit=dev", "--no-cache", "--registry=http://127.0.0.1:1", "--", "@fixture/ext"],
      ["remove", "--", "@fixture/ext"],
      [
        "info",
        "--json",
        "--no-cache",
        "--registry=http://127.0.0.1:1",
        "--",
        "@fixture/ext",
        "version",
      ],
    ]);
  }, 20_000);
});

describe("external CLI plugins state, trust tri-state, and warning conditionality", () => {
  it("preserves absent, empty, and populated trustedDependencies without initializing or merging", () => {
    const absentManifest = buildNormalizedPjson("@habitat-ai/cli", {
      name: "@habitat-ai/cli",
      customField: "keep-me",
      oclif: { schema: 1, plugins: ["legacy-string-plugin"] },
    });
    expect(Object.hasOwn(absentManifest, "trustedDependencies")).toBe(false);
    expect(absentManifest.customField).toBe("keep-me");
    expect(absentManifest.oclif?.plugins).toEqual([
      { name: "legacy-string-plugin", tag: "latest", type: "user" },
    ]);

    const emptyManifest = buildNormalizedPjson("@habitat-ai/cli", {
      trustedDependencies: [],
      oclif: { schema: 1, plugins: [] },
    });
    expect(readTrustedDependenciesState(emptyManifest)).toEqual({ kind: "present", values: [] });
    expect(emptyManifest.trustedDependencies).toEqual([]);

    const populatedManifest = buildNormalizedPjson("@habitat-ai/cli", {
      trustedDependencies: ["pkg-a", "pkg-b"],
      oclif: { schema: 1, plugins: [] },
    });
    expect(readTrustedDependenciesState(populatedManifest)).toEqual({
      kind: "present",
      values: ["pkg-a", "pkg-b"],
    });

    const target: Record<string, unknown> = { trustedDependencies: ["old"] };
    applyTrustedDependenciesState(target, { kind: "absent" });
    expect(Object.hasOwn(target, "trustedDependencies")).toBe(false);
  });

  it("deduplicates normalized registrations and restores dataDir snapshots including package-lock.json", async () => {
    expect(
      normalizePluginRegistrations([
        "ext-a",
        { name: "ext-a", tag: "^1.0.0", type: "user" },
        { name: "ext-link", root: "/tmp/ext-link", type: "link" },
      ])
    ).toEqual([
      { name: "ext-a", tag: "^1.0.0", type: "user" },
      { name: "ext-link", root: "/tmp/ext-link", type: "link" },
    ]);

    const dir = await makeTempDir("habitat-snapshot-");
    const pjsonPath = path.join(dir, "package.json");
    const pkgLockPath = path.join(dir, "package-lock.json");
    const bunLockPath = path.join(dir, "bun.lock");
    await writeFile(pjsonPath, '{"name":"@habitat-ai/cli","private":true}\n');
    await writeFile(pkgLockPath, '{"lockfileVersion":3}\n');
    const snap = await captureDataDirSnapshot(dir);

    await writeFile(pjsonPath, '{"mutated":true}\n');
    await writeFile(bunLockPath, "mutated-bun-lock\n");
    await rm(pkgLockPath);
    await restoreDataDirSnapshot(snap);

    expect(await readFile(pjsonPath, "utf8")).toBe('{"name":"@habitat-ai/cli","private":true}\n');
    expect(await readFile(pkgLockPath, "utf8")).toBe('{"lockfileVersion":3}\n');
    await expect(readFile(bunLockPath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("emits creation/default-list replacement warning only when the owning manifest lacks trustedDependencies", () => {
    const whenAbsent = formatBlockedScriptsWarning({
      blockedPackages: ["@fixture/scripted"],
      owningDir: "/data/habitat",
      manifestLacksTrustedDependencies: true,
    });
    expect(whenAbsent).toContain("@fixture/scripted");
    expect(whenAbsent).toContain("bun pm trust @fixture/scripted");
    expect(whenAbsent).toContain('will create "trustedDependencies" and replace Bun\'s built-in');

    const whenPresent = formatBlockedScriptsWarning({
      blockedPackages: ["@fixture/scripted"],
      owningDir: "/data/habitat",
      manifestLacksTrustedDependencies: false,
    });
    expect(whenPresent).toContain("@fixture/scripted");
    expect(whenPresent).toContain("bun pm trust @fixture/scripted");
    expect(whenPresent).not.toContain('will create "trustedDependencies"');
  });

  it("parses bun pm untrusted output across top-level, unscoped nested, scoped nested, and node_modules leaf/scope regressions", () => {
    expect(
      parseUntrustedPackages(
        [
          "bun pm untrusted v1.3.14 (0d9b296a)",
          "./node_modules/@fixture/scripted @1.0.0",
          "./node_modules/outer/node_modules/unscoped-nested @1.0.0",
          "./node_modules/@hab17-node_modules/parent/node_modules/@hab17-node_modules/leaf @2.0.0",
          "node_modules/@scope/node_modules @1.0.0",
          "./node_modules/@hab17-probe/node_modules @1.0.0",
          "./node_modules/@outer/pkg/node_modules/unscoped-leaf @1.2.3",
          "./node_modules/a/node_modules/@b/c/node_modules/@deep/scoped@3.0.0",
          ' » [postinstall]: node -e "console.log(1)"',
          "plain-pkg@2.1.0",
          "Found 8 untrusted dependencies with scripts.",
        ].join("\n")
      )
    ).toEqual([
      "@deep/scoped",
      "@fixture/scripted",
      "@hab17-node_modules/leaf",
      "@hab17-probe/node_modules",
      "@scope/node_modules",
      "plain-pkg",
      "unscoped-leaf",
      "unscoped-nested",
    ]);

    const modified: Parameters<typeof normaliseUpdateTag>[1] = [];
    expect(normaliseUpdateTag({}, modified, { name: "ext", tag: "latest", type: "user" })).toBe(
      "ext@latest"
    );
    expect(normaliseUpdateTag({}, modified, { name: "ext", tag: "^1.0.0", type: "user" })).toBe(
      "ext@^1.0.0"
    );
    expect(normaliseUpdateTag({}, modified, { name: "ext", tag: "1.0.0", type: "user" })).toBe(
      "ext@1.0.0"
    );
  });

  it("enforces strict Config.valid === true without any @oclif/plugin-legacy bypass", () => {
    const mockConfig = {
      dataDir: "/tmp/unused",
      name: "@habitat-ai/cli",
      pjson: { oclif: {} },
      plugins: new Map([["@oclif/plugin-legacy", { name: "@oclif/plugin-legacy" }]]),
    } as unknown as Config;
    const manager = new ExternalPluginsManager({ config: mockConfig });

    expect(manager.assertValidPlugin({ valid: true } as unknown as Config)).toBe(true);
    expect(() =>
      manager.assertValidPlugin({
        valid: false,
        _base: "@oclif/plugin-legacy",
      } as unknown as Config)
    ).toThrow("plugin is invalid");
  });

  it("preserves registration for retry when bun remove fails on a present package, while clearing genuinely stale missing entries", async () => {
    const dataDir = await makeTempDir("habitat-uninstall-retry-");
    const pjsonPath = path.join(dataDir, "package.json");
    const mockConfig = {
      dataDir,
      name: "@habitat-ai/cli",
      pjson: { oclif: {} },
      plugins: new Map(),
      scopedEnvVar: () => undefined,
    } as unknown as Config;

    // 1. Present package where bun remove fails: must throw and keep registration + dependency for retry
    await mkdir(path.join(dataDir, "node_modules/@fixture/present"), { recursive: true });
    await writeFile(
      pjsonPath,
      `${JSON.stringify(
        {
          name: "@habitat-ai/cli",
          private: true,
          dependencies: { "@fixture/present": "1.0.0" },
          trustedDependencies: ["@fixture/present"],
          oclif: {
            schema: 1,
            plugins: [{ name: "@fixture/present", tag: "latest", type: "user" }],
          },
        },
        null,
        2
      )}\n`
    );
    const manager = new ExternalPluginsManager({ config: mockConfig });
    manager.bun.assertAvailable = () => "/mock/bun";
    manager.bun.remove = async () => {
      throw new Error("simulated bun remove failure");
    };
    await expect(manager.uninstall("@fixture/present")).rejects.toThrow(
      "simulated bun remove failure"
    );
    const afterFailed = JSON.parse(await readFile(pjsonPath, "utf8")) as {
      dependencies: Record<string, string>;
      trustedDependencies: string[];
      oclif: { plugins: { name: string }[] };
    };
    expect(afterFailed.dependencies["@fixture/present"]).toBe("1.0.0");
    expect(afterFailed.trustedDependencies).toEqual(["@fixture/present"]);
    expect(afterFailed.oclif.plugins).toEqual([
      { name: "@fixture/present", tag: "latest", type: "user" },
    ]);

    // 2. Stale registration absent from both dependencies and node_modules: clears cleanly without invoking bun remove
    await writeFile(
      pjsonPath,
      `${JSON.stringify(
        {
          name: "@habitat-ai/cli",
          private: true,
          dependencies: {},
          trustedDependencies: ["keep-me"],
          oclif: {
            schema: 1,
            plugins: [{ name: "@fixture/stale-missing", tag: "latest", type: "user" }],
          },
        },
        null,
        2
      )}\n`
    );
    await expect(manager.uninstall("@fixture/stale-missing")).resolves.toBeUndefined();
    const afterStale = JSON.parse(await readFile(pjsonPath, "utf8")) as {
      trustedDependencies: string[];
      oclif: { plugins: { name: string }[] };
    };
    expect(afterStale.oclif.plugins).toEqual([]);
    expect(afterStale.trustedDependencies).toEqual(["keep-me"]);
  });

  it("retains dataDir package.json and trustedDependencies when hard reset fails removing node_modules and only logs completed removals", async () => {
    const dataDir = await makeTempDir("habitat-hard-reset-order-");
    const lockedParent = path.join(dataDir, "node_modules/locked-dir");
    const lockedChild = path.join(lockedParent, "entry.txt");
    await mkdir(lockedParent, { recursive: true });
    await writeFile(lockedChild, "locked\n");
    const pjsonPath = path.join(dataDir, "package.json");
    const originalManifest = `${JSON.stringify(
      {
        name: "@habitat-ai/cli",
        private: true,
        dependencies: { "@fixture/ext": "1.0.0" },
        trustedDependencies: ["@fixture/ext"],
        oclif: {
          schema: 1,
          plugins: [{ name: "@fixture/ext", tag: "latest", type: "user" }],
        },
      },
      null,
      2
    )}\n`;
    await writeFile(pjsonPath, originalManifest);
    await writeFile(path.join(dataDir, "bun.lock"), "{}\n");

    const runResetHard = async () =>
      runChild(
        "bun",
        [
          "-e",
          `import { Config } from "@oclif/core";
           const config = await Config.load({ root: ${JSON.stringify(cliRoot)} });
           await config.runCommand("plugins:reset", ["--hard"]);`,
        ],
        {
          cwd: cliRoot,
          env: {
            ...process.env,
            HABITAT_DATA_DIR: dataDir,
            NO_COLOR: "1",
          },
        }
      );

    // Make lockedParent read-only so removing node_modules fails with EACCES
    await chmod(lockedParent, 0o555);
    try {
      const failed = await runResetHard();
      expect(failed.exitCode).not.toBe(0);
      // package.json and bun.lock must still be intact for retry!
      expect(await readFile(pjsonPath, "utf8")).toBe(originalManifest);
      expect(await readFile(path.join(dataDir, "bun.lock"), "utf8")).toBe("{}\n");
      // Must NOT falsely report removing package.json or node_modules
      expect(failed.stdout).not.toContain("Removed the following files:");
      expect(failed.stdout).not.toContain(pjsonPath);
    } finally {
      await chmod(lockedParent, 0o755);
    }

    // Retry succeeds after permissions are restored and reports only actually existing files removed
    const retried = await runResetHard();
    expect(retried.exitCode, retried.stderr || retried.stdout).toBe(0);
    await expect(readFile(pjsonPath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    expect(retried.stdout).toContain("Removed the following files:");
    expect(retried.stdout).toContain(path.join(dataDir, "node_modules"));
    expect(retried.stdout).toContain(path.join(dataDir, "bun.lock"));
    expect(retried.stdout).toContain(pjsonPath);
    expect(retried.stdout).not.toContain("yarn.lock");
  }, 30_000);

  it("reports abandoned dataDir locks cleanly without unsafe automatic unlink", async () => {
    const dataDir = await makeTempDir("habitat-abandoned-lock-");
    const lockPath = path.join(dataDir, ".habitat-plugins.lock");
    // Use an unreachable dead PID to simulate a crashed writer without auto-unlinking
    await writeFile(lockPath, JSON.stringify({ pid: 999_999, createdAt: Date.now() }), "utf8");

    await expect(withDataDirLock(dataDir, async () => "never")).rejects.toThrow(
      `Found an abandoned habitat plugins lock at ${lockPath}`
    );
    // Lock file must still exist (never auto-unlinked by contending readers)
    expect(await readFile(lockPath, "utf8")).toContain("999999");
  });

  it("preserves prior package.json intact when atomic seed replacement fails during reset --hard --reinstall", async () => {
    const dataDir = await makeTempDir("habitat-atomic-seed-");
    const pjsonPath = path.join(dataDir, "package.json");
    const originalManifest = `${JSON.stringify(
      {
        name: "@habitat-ai/cli",
        private: true,
        trustedDependencies: ["@fixture/ext"],
        oclif: {
          schema: 1,
          plugins: [{ name: "@fixture/ext", tag: "latest", type: "user" }],
        },
      },
      null,
      2
    )}\n`;
    await writeFile(pjsonPath, originalManifest);

    // Make dataDir read-only so writing the temp seed file fails; original manifest must survive intact
    await chmod(dataDir, 0o555);
    try {
      await expect(
        replaceManifestObjectAtomically(pjsonPath, {
          name: "@habitat-ai/cli",
          private: true,
          dependencies: {},
          trustedDependencies: ["@fixture/ext"],
          oclif: { schema: 1, plugins: [] },
        })
      ).rejects.toThrow();
      expect(await readFile(pjsonPath, "utf8")).toBe(originalManifest);
    } finally {
      await chmod(dataDir, 0o755);
    }

    // Once writable, atomic replacement updates cleanly with preserved trust
    await replaceManifestObjectAtomically(pjsonPath, {
      name: "@habitat-ai/cli",
      private: true,
      dependencies: {},
      trustedDependencies: ["@fixture/ext"],
      oclif: { schema: 1, plugins: [] },
    });
    const replaced = JSON.parse(await readFile(pjsonPath, "utf8")) as {
      trustedDependencies: string[];
      oclif: { plugins: unknown[] };
    };
    expect(replaced.trustedDependencies).toEqual(["@fixture/ext"]);
    expect(replaced.oclif.plugins).toEqual([]);
  });
});

describe("root inventory seam, export closure, same-root class check, and Node host refusal", () => {
  it("keeps @habitat-ai/cli/host export closure sealed and enforces attachAppNativeCommand collisions", () => {
    expect(Object.keys(hostExports).sort()).toEqual([
      "FINALLY_HOOK",
      "createOclifHost",
      "createOclifSourceBundle",
      "writeJsonResult",
    ]);

    class Dummy extends Command {
      async run(): Promise<void> {}
    }
    expect(() => attachAppNativeCommand(sourceBundle, "resolve", Dummy)).toThrow(
      "Selected CLI command IDs collide."
    );
    expect(() => attachAppNativeCommand(sourceBundle, "version:check", Dummy)).toThrow(
      "Selected CLI command IDs collide."
    );
    expect(() => attachAppNativeCommand(sourceBundle, "plugins", Dummy)).toThrow(
      "Selected CLI command IDs collide."
    );
  });

  it("rejects a single swapped root command class from the exact same package root with zero SDK startup", async () => {
    const rootCopy = await makeTempDir("habitat-same-root-control-");
    const fixtureDataDir = await makeTempDir("habitat-same-root-data-");
    await cp(path.join(cliRoot, "package.json"), path.join(rootCopy, "package.json"));
    await cp(path.join(cliRoot, "oclif.manifest.json"), path.join(rootCopy, "oclif.manifest.json"));
    await cp(path.join(cliRoot, "dist"), path.join(rootCopy, "dist"), { recursive: true });
    await symlink(
      path.join(workspaceRoot, "node_modules"),
      path.join(rootCopy, "node_modules"),
      "dir"
    );

    const runProbe = async (mode: "control" | "mutated") => {
      const script = `
        import { createOclifHost } from ${JSON.stringify(pathToFileURL(path.join(rootCopy, "dist/host.js")).href)};
        import { sourceBundle } from ${JSON.stringify(pathToFileURL(path.join(rootCopy, "dist/oclif.js")).href)};
        let startup = 0;
        const host = createOclifHost({
          harnessId: "habitat.oclif",
          root: ${JSON.stringify(rootCopy)},
          sourceBundle,
          args: ["plugins", "--json"],
        });
        try {
          const value = await host.run(async () => { startup += 1; throw new Error("SDK_MUST_NOT_START"); });
          console.log(JSON.stringify({ mode: ${JSON.stringify(mode)}, ok: true, startup, isArray: Array.isArray(value) }));
        } catch (error) {
          console.log(JSON.stringify({ mode: ${JSON.stringify(mode)}, ok: false, startup, error: String(error) }));
        }
      `;
      return runChild(process.execPath, ["-e", script], {
        cwd: rootCopy,
        env: { ...process.env, HABITAT_DATA_DIR: fixtureDataDir, NO_COLOR: "1" },
      });
    };

    const control = await runProbe("control");
    expect(control.exitCode, control.stderr).toBe(0);
    expect(JSON.parse(control.stdout.trim().split("\n").at(-1)!)).toEqual({
      mode: "control",
      ok: true,
      startup: 0,
      isArray: true,
    });

    // Mutate only the exported `plugins` class in the exact same root copy
    const oclifEntry = path.join(rootCopy, "dist/oclif.js");
    const original = await readFile(oclifEntry, "utf8");
    const patched = original.replace(/export\s*\{([^}]+)\}/u, (_m, body: string) => {
      const rewritten = body.replace(/\bCOMMANDS\b/u, "__SWAPPED_COMMANDS as COMMANDS");
      return `const __OrigPlugins = COMMANDS.plugins;\nclass __SwappedPlugins extends __OrigPlugins {}\nconst __SWAPPED_COMMANDS = Object.freeze({ ...COMMANDS, plugins: __SwappedPlugins });\nexport {${rewritten}}`;
    });
    expect(patched).not.toBe(original);
    await writeFile(oclifEntry, patched);

    const mutated = await runProbe("mutated");
    expect(mutated.exitCode, mutated.stderr).toBe(0);
    expect(JSON.parse(mutated.stdout.trim().split("\n").at(-1)!)).toEqual({
      mode: "mutated",
      ok: false,
      startup: 0,
      error: "TypeError: Native Oclif discovery loaded a different command source.",
    });
  }, 30_000);

  it("refuses mutating external lifecycle commands and UPDATE_HOOK under Node with zero package-manager spawns", async () => {
    const dataDir = await makeTempDir("habitat-node-refusal-");
    const guardDir = await makeTempDir("habitat-node-guard-");
    const spawnLog = path.join(guardDir, "spawns.log");
    for (const tool of ["bun", "npm", "npx", "yarn"]) {
      const shim = path.join(guardDir, tool);
      await writeFile(shim, `#!/bin/sh\necho "${tool} $*" >> "${spawnLog}"\nexit 99\n`, {
        mode: 0o755,
      });
    }
    const linkedDir = path.join(dataDir, "linked-bun-ext");
    await mkdir(path.join(linkedDir, "dist/commands"), { recursive: true });
    await writeFile(
      path.join(linkedDir, "package.json"),
      JSON.stringify({
        name: "@fixture/node-refusal-linked",
        version: "1.0.0",
        type: "module",
        oclif: { commands: "./dist/commands" },
      })
    );
    await writeFile(path.join(linkedDir, "bun.lock"), "{}\n");
    await writeFile(
      path.join(dataDir, "package.json"),
      JSON.stringify({
        name: "@habitat-ai/cli",
        private: true,
        dependencies: { "@fixture/existing": "1.0.0" },
        oclif: {
          schema: 1,
          plugins: [{ name: "@fixture/existing", tag: "latest", type: "user" }],
        },
      })
    );

    const nodeScript = `
      import { Config } from "@oclif/core";
      const config = await Config.load({ root: ${JSON.stringify(cliRoot)} });
      const outcomes = {};
      for (const [label, fn] of [
        ["install", () => config.runCommand("plugins:install", ["@fixture/other"])],
        ["update", () => config.runCommand("plugins:update", [])],
        ["uninstall", () => config.runCommand("plugins:uninstall", ["@fixture/existing"])],
        ["reset", () => config.runCommand("plugins:reset", [])],
        ["link-install", () => config.runCommand("plugins:link", [${JSON.stringify(linkedDir)}])],
        ["update-hook", async () => {
          const res = await config.runHook("update", {});
          if (res.failures.length > 0) throw res.failures[0].error;
        }],
      ]) {
        try {
          await fn();
          outcomes[label] = "UNEXPECTED_OK";
        } catch (err) {
          outcomes[label] = err instanceof Error ? err.message : String(err);
        }
      }
      // Read-only plugins listing still works under Node
      const listed = await config.runCommand("plugins", ["--json"]);
      outcomes.readOnlyList = Array.isArray(listed);
      console.log(JSON.stringify(outcomes));
      process.exitCode = 0;
    `;

    const result = await runChild("node", ["--input-type=module", "-e", nodeScript], {
      cwd: cliRoot,
      env: {
        ...process.env,
        HABITAT_DATA_DIR: dataDir,
        PATH: `${guardDir}${path.delimiter}${process.env.PATH ?? ""}`,
        NO_COLOR: "1",
      },
    });
    expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0);
    const parsed = JSON.parse(result.stdout.trim().split("\n").at(-1)!) as Record<string, unknown>;
    for (const label of [
      "install",
      "update",
      "uninstall",
      "reset",
      "link-install",
      "update-hook",
    ]) {
      expect(String(parsed[label]), label).toContain("require the Bun runtime");
    }
    expect(parsed.readOnlyList).toBe(true);
    await expect(readFile(spawnLog, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  }, 30_000);
});

function runChild(
  executable: string,
  args: readonly string[],
  options: { readonly cwd: string; readonly env?: NodeJS.ProcessEnv }
): Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, [...args], {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ exitCode: code ?? 1, stdout, stderr }));
  });
}
