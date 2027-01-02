import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { type MacMenuPackage, packageMacMenu } from "../src/runtime/harnesses/mac-package";

const run = vi.hoisted(() =>
  vi.fn<(tool: string, args: string[]) => Promise<{ stdout: string }>>()
);
vi.mock("node:child_process", async () => {
  const { promisify } = await import("node:util");
  return { execFile: Object.assign(vi.fn(), { [promisify.custom]: run }) };
});
vi.mock("node:process", () => ({ platform: "darwin", arch: "arm64", versions: {} }));

let root: string;
let options: MacMenuPackage;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "habitat-mac-package-"));
  options = {
    id: "org.example.notes-app",
    name: "Notes & <Ideas>",
    release: "0.1.0",
    output: join(root, "Notes & Ideas.app"),
    entry: join(root, "installed entry.ts"),
    web: join(root, "web"),
  };
  await mkdir(options.web);
  await writeFile(join(options.web, "index.html"), "ready");
  await writeFile(options.entry, "");
  run.mockReset().mockImplementation(async (_tool, args) => {
    if (args.includes("--version")) return { stdout: "1.5.0\n" };
    if (args.includes("--compile") || args.includes("-o")) {
      await writeFile(args.at(-1)!, "executable");
    }
    return { stdout: "" };
  });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

test("publishes a complete signed bundle with the installed SDK launcher", async () => {
  await packageMacMenu(options);
  const contents = join(options.output, "Contents");
  const resources = join(contents, "Resources");
  expect(await readdir(join(contents, "MacOS"))).toEqual(["Hosted", "Launcher"]);
  expect(await readFile(join(resources, "web/index.html"), "utf8")).toBe("ready");
  expect(JSON.parse(await readFile(join(resources, "habitat-menu.json"), "utf8"))).toEqual({
    id: options.id,
    release: options.release,
  });
  const info = await readFile(join(contents, "Info.plist"), "utf8");
  expect(info).toContain("<key>LSUIElement</key><true/>");
  expect(info).toContain("<key>CFBundleExecutable</key><string>Launcher</string>");
  expect(info).toContain(
    "<key>CFBundleDisplayName</key><string>Notes &amp; &lt;Ideas&gt;</string>"
  );
  expect(info).toContain("<key>CFBundleIdentifier</key><string>org.example.notes-app</string>");
  expect(info).toContain("<key>CFBundleShortVersionString</key><string>0.1.0</string>");
  expect(info).toContain("<key>CFBundleVersion</key><string>0.1.0</string>");

  const swift = fileURLToPath(new URL("../dist/macos", import.meta.url));
  const [, build, compile, signChild, signApp, verify] = run.mock.calls;
  expect(build[0]).toBe("bun");
  expect(build[1]).toContain(options.entry);
  expect(build[1]).toContain("--compile");
  for (const setting of ["dotenv", "bunfig", "tsconfig", "package-json"])
    expect(build[1]).toContain(`--no-compile-autoload-${setting}`);
  const app = signApp[1].at(-1)!;
  expect(compile).toEqual([
    "/usr/bin/swiftc",
    [
      "-parse-as-library",
      "-target",
      "arm64-apple-macosx14.0",
      ...["MenuBar", "Protocol", "Session", "Launcher"].map((file) => join(swift, `${file}.swift`)),
      "-o",
      join(app, "Contents/MacOS/Launcher"),
    ],
  ]);
  expect(signChild).toEqual([
    "/usr/bin/codesign",
    ["--force", "--sign", "-", "--timestamp=none", join(app, "Contents/MacOS/Hosted")],
  ]);
  expect(signApp).toEqual([
    "/usr/bin/codesign",
    ["--force", "--sign", "-", "--timestamp=none", app],
  ]);
  expect(verify).toEqual(["/usr/bin/codesign", ["--verify", "--deep", "--strict", app]]);
  expect(await readdir(root)).toEqual(["Notes & Ideas.app", "installed entry.ts", "web"]);
});

test("a custom main changes only the fourth Swift source", async () => {
  const main = join(root, "Product.swift");
  await writeFile(main, "");
  await packageMacMenu({ ...options, main });
  const swift = fileURLToPath(new URL("../dist/macos", import.meta.url));
  expect(run.mock.calls[2][1].slice(3, 7)).toEqual([
    join(swift, "MenuBar.swift"),
    join(swift, "Protocol.swift"),
    join(swift, "Session.swift"),
    main,
  ]);
});

test("rejects invalid metadata, paths and existing destinations before running tools", async () => {
  for (const invalid of [
    { id: "local" },
    { id: "org.-example" },
    { id: "org.example-" },
    { id: "org..app" },
    { id: `org.${"x".repeat(177)}` },
    { name: " " },
    { name: "Bad\0Name" },
    { release: "1.0" },
    { release: "1.0.0-beta" },
    { release: `1.2.${"3".repeat(77)}` },
    { output: join(root, "Notes") },
    { entry: options.web },
    { web: options.entry },
    { main: options.entry },
  ]) {
    await expect(packageMacMenu({ ...options, ...invalid })).rejects.toThrow();
  }
  await symlink("missing", options.output);
  await expect(packageMacMenu(options)).rejects.toThrow("already exists");
  expect(run).not.toHaveBeenCalled();
});

test("rejects staging inside the source tree before copying any assets", async () => {
  const alias = join(root, "alias");
  await symlink(options.web, alias);
  for (const directory of [options.web, alias]) {
    await expect(
      packageMacMenu({ ...options, output: join(directory, "Board.app") })
    ).rejects.toThrow("outside the built web directory");
  }
  expect(await readdir(options.web)).toEqual(["index.html"]);
  expect(run).not.toHaveBeenCalled();
});

test("refuses web links and removes staging files", async () => {
  await symlink(options.entry, join(options.web, "link"));
  await expect(packageMacMenu(options)).rejects.toThrow("regular files");
  expect(await readdir(root)).toEqual(["installed entry.ts", "web"]);
});

test("a failed signature check leaves no bundle or staging files", async () => {
  run.mockImplementation(async (_tool, args) => {
    if (args.includes("--verify")) throw new Error("bad signature");
    return { stdout: "1.5.0" };
  });
  await expect(packageMacMenu(options)).rejects.toThrow("bad signature");
  expect(await readdir(root)).toEqual(["installed entry.ts", "web"]);
});

test("a competing build that publishes first keeps its bundle", async () => {
  run.mockImplementation(async (_tool, args) => {
    if (args.includes("--verify")) await mkdir(options.output);
    return { stdout: "1.5.0" };
  });
  await expect(packageMacMenu(options)).rejects.toThrow("already exists");
  expect(await readdir(options.output)).toEqual([]);
  expect(await readdir(root)).toEqual(["Notes & Ideas.app", "installed entry.ts", "web"]);
});
