import { execFile } from "node:child_process";
import { lstatSync } from "node:fs";
import { cp, lstat, mkdir, mkdtemp, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, join, relative, resolve } from "node:path";
import { arch, execPath, platform, versions } from "node:process";
import { promisify } from "node:util";

export interface MacMenuPackage {
  readonly id: string;
  readonly name: string;
  readonly release: string;
  readonly output: string;
  readonly entry: string;
  readonly web: string;
  /** Replace only the stock Swift entry point. */
  readonly main?: string;
}

const run = promisify(execFile);

function infoPlist({ id, name, release }: MacMenuPackage): string {
  const displayName = name.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  return `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>${id}</string>
  <key>CFBundleName</key><string>${displayName}</string>
  <key>CFBundleDisplayName</key><string>${displayName}</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleExecutable</key><string>Launcher</string>
  <key>CFBundleShortVersionString</key><string>${release}</string>
  <key>CFBundleVersion</key><string>${release}</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>LSUIElement</key><true/>
</dict>
</plist>`;
}

function requireAbsent(output: string): void {
  if (lstatSync(output, { throwIfNoEntry: false }))
    throw new Error("Mac menu output already exists.");
}

/** Build and locally sign a new Apple silicon app. Change release whenever the artifact changes. */
export async function packageMacMenu(options: MacMenuPackage): Promise<void> {
  if (platform !== "darwin" || arch !== "arm64")
    throw new Error("Mac menu packaging requires Apple silicon macOS.");

  const { id, name, release, main } = options;
  if (
    typeof id !== "string" ||
    id.length > 180 ||
    !id.includes(".") ||
    !id.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label))
  )
    throw new TypeError("Use a reverse-DNS bundle ID of at most 180 characters.");
  if (typeof name !== "string" || !name.trim() || /[\p{Cc}\p{Cs}\uFFFE\uFFFF]/u.test(name))
    throw new TypeError("Use a nonempty product name without control characters.");
  if (typeof release !== "string" || release.length > 80 || !/^\d+\.\d+\.\d+$/.test(release))
    throw new TypeError("Use a three-part numeric release of at most 80 characters.");
  const paths = [options.output, options.entry, options.web];
  if (main !== undefined) paths.push(main);
  for (const path of paths) {
    if (typeof path !== "string" || !path.trim() || path.includes("\0"))
      throw new TypeError("Use nonempty Mac menu paths.");
  }
  const output = resolve(options.output);
  const entry = resolve(options.entry);
  const web = resolve(options.web);
  if (!basename(output).endsWith(".app") || basename(output) === ".app")
    throw new TypeError("Choose a new .app output path.");
  requireAbsent(output);
  if (!(await stat(entry)).isFile() || !(await stat(web)).isDirectory())
    throw new TypeError("Provide a Bun entry file and a built web directory.");
  if (main !== undefined && (!main.endsWith(".swift") || !(await stat(main)).isFile()))
    throw new TypeError("Provide one Swift main file.");

  // The temporary bundle is staged next to the output. Never copy the
  // staging directory into itself, even through a symlinked parent.
  const destination = relative(await realpath(web), await realpath(dirname(output)));
  if (destination !== ".." && !destination.startsWith("../"))
    throw new TypeError("Choose an output outside the built web directory.");

  const bun = versions.bun ? execPath : "bun";
  const { stdout } = await run(bun, ["--version"]);
  if (!/^1\.5\./.test(stdout)) throw new Error("Mac menu packaging requires Bun 1.5.");
  const manifest = createRequire(import.meta.url).resolve("@habitat-ai/sdk/package.json");
  const swift = join(dirname(manifest), "dist/macos");

  const stage = await mkdtemp(join(dirname(output), ".habitat-menu-"));
  try {
    const app = join(stage, "Menu.app");
    const contents = join(app, "Contents");
    const resources = join(contents, "Resources");
    const executables = join(contents, "MacOS");
    const hosted = join(executables, "Hosted");
    await mkdir(executables, { recursive: true });
    await mkdir(resources);
    let hasAssets = false;
    await cp(web, join(resources, "web"), {
      recursive: true,
      async filter(path) {
        const item = await lstat(path);
        if (!item.isDirectory() && !item.isFile())
          throw new TypeError("Web assets must contain only directories and regular files.");
        if (item.isFile()) hasAssets = true;
        return true;
      },
    });
    if (!hasAssets) throw new TypeError("Provide built web files.");
    await writeFile(join(contents, "Info.plist"), infoPlist(options));
    await writeFile(join(resources, "habitat-menu.json"), JSON.stringify({ id, release }));

    await run(bun, [
      "--no-env-file",
      "--no-install",
      "build",
      "--compile",
      "--no-compile-autoload-dotenv",
      "--no-compile-autoload-bunfig",
      "--no-compile-autoload-package-json",
      "--no-compile-autoload-tsconfig",
      entry,
      "--outfile",
      hosted,
    ]);
    await run("/usr/bin/swiftc", [
      "-parse-as-library",
      "-target",
      "arm64-apple-macosx14.0",
      join(swift, "MenuBar.swift"),
      join(swift, "Protocol.swift"),
      join(swift, "Session.swift"),
      main === undefined ? join(swift, "Launcher.swift") : resolve(main),
      "-o",
      join(executables, "Launcher"),
    ]);
    for (const target of [hosted, app])
      await run("/usr/bin/codesign", ["--force", "--sign", "-", "--timestamp=none", target]);
    await run("/usr/bin/codesign", ["--verify", "--deep", "--strict", app]);
    requireAbsent(output);
    await rename(app, output);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
