import { expect, test } from "bun:test";
import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { prepareWebFiles } from "../elysia/web-files";

async function withBuild(check: (root: string, directory: URL) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "web files-"));
  try {
    await writeFile(join(root, "index.html"), "<title>Portable</title>");
    await check(root, pathToFileURL(root));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("the document is marked once in memory and the build stays portable", () =>
  withBuild(async (root, directory) => {
    let transforms = 0;
    const lookup = await prepareWebFiles(directory, (source) => {
      transforms++;
      return source.replace("Portable", "Local");
    });
    for (let i = 0; i < 2; i++) {
      const response = await lookup("/");
      expect(response?.headers.get("content-type")).toContain("text/html");
      expect(response?.headers.get("cache-control")).toBe("private, no-store");
      expect(await response?.text()).toBe("<title>Local</title>");
    }
    expect(transforms).toBe(1);
    expect(await readFile(join(root, "index.html"), "utf8")).toBe("<title>Portable</title>");
    expect(await lookup("/assets/missing.js")).toBeUndefined();
  }));

test("a missing, aliased or unusable entry fails during preparation", () =>
  withBuild(async (root, directory) => {
    const index = join(root, "index.html");
    await expect(
      prepareWebFiles(directory, () => {
        throw new Error("invalid transform");
      })
    ).rejects.toThrow("invalid transform");
    await rename(index, join(root, "other.html"));
    await expect(prepareWebFiles(directory)).rejects.toThrow("index.html");
    await symlink("other.html", index);
    await expect(prepareWebFiles(directory)).rejects.toThrow("index.html");
  }));

test("only exact public assets are readable, including emitted workers and nested chunks", () =>
  withBuild(async (root, directory) => {
    const assets = join(root, "assets");
    await mkdir(join(assets, "chunks"), { recursive: true });
    await mkdir(join(assets, ".private"));
    const worker = join(assets, "Worker.js");
    await writeFile(worker, "self.postMessage(1)");
    await writeFile(join(assets, "chunks", "index~[vendor].mjs"), "export default 2");
    const bytes = new Uint8Array([0, 1, 255]);
    await writeFile(join(assets, "chunks", "font 1.woff2"), bytes);
    const hidden = [
      "private.json",
      "index.html",
      "entry.ts",
      "Worker.js.map",
      ".hidden.js",
      ".private/nested.js",
    ];
    for (const name of hidden) await writeFile(join(assets, name), "not public");
    await writeFile(join(root, "secret.js"), "not public");
    await symlink("../secret.js", join(assets, "alias.js"));
    await link(join(root, "secret.js"), join(assets, "linked.js"));
    await symlink(".private", join(assets, "alias"));
    const lookup = await prepareWebFiles(directory);
    const script = await lookup("/assets/Worker.js");
    expect(script?.headers.get("content-type")).toContain("javascript");
    expect(await script?.text()).toBe("self.postMessage(1)");
    const font = await lookup("/assets/chunks/font%201.woff2");
    expect(font?.headers.get("content-type")).toContain("font/woff2");
    expect(await font?.bytes()).toEqual(bytes);
    for (const path of ["index~[vendor].mjs", "index%7E%5Bvendor%5D.mjs"]) {
      expect(await (await lookup("/assets/chunks/" + path))?.text()).toBe("export default 2");
    }
    for (const name of [
      ...hidden,
      "alias.js",
      "linked.js",
      "alias/nested.js",
      "chunks%2Ffont%201.woff2",
      "chunks%5Cfont%201.woff2",
      "bad%XX.js",
      "worker.js",
      "../secret.js",
      "%2e%2e/secret.js",
    ]) {
      expect(await lookup("/assets/" + name), name).toBeUndefined();
    }
    expect(await lookup("/secret.js")).toBeUndefined();
    await unlink(worker);
    expect(await lookup("/assets/Worker.js")).toBeUndefined();
    await symlink("../secret.js", worker);
    expect(await lookup("/assets/Worker.js")).toBeUndefined();
    await writeFile(join(assets, "later.js"), "not mounted");
    expect(await lookup("/assets/later.js")).toBeUndefined();
  }));

test("a linked asset root cannot publish another directory", () =>
  withBuild(async (root, directory) => {
    await mkdir(join(root, "private"));
    await writeFile(join(root, "private", "worker.js"), "not public");
    await symlink("private", join(root, "assets"));
    const lookup = await prepareWebFiles(directory);
    expect(await lookup("/assets/worker.js")).toBeUndefined();
  }));
