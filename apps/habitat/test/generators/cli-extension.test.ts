import type { Tree } from "@nx/devkit";
import { createTree } from "@nx/devkit/testing";
import { describe, expect, it, vi } from "vitest";
import createCliExtension from "../../src/generators/cli-extension";

const destination = "extensions/example";
const outputPaths = [
  ".gitignore",
  "README.md",
  "package.json",
  "src/commands.ts",
  "test/commands.test.mjs",
  "tsconfig.json",
];

function snapshot(tree: Tree) {
  return tree.listChanges().map((change) => ({
    path: change.path,
    type: change.type,
    contents: change.content?.toString(),
  }));
}

describe("native CLI extension generator", () => {
  it("stages the complete standalone package without an Nx workspace or callback", () => {
    const tree = createTree();
    const initialPaths = tree.listChanges().map(({ path }) => path);
    expect(createCliExtension(tree, { id: "example", destination })).toBeUndefined();
    expect(tree.listChanges().map(({ path }) => path)).toEqual([
      ...initialPaths,
      ...outputPaths.map((path) => `${destination}/${path}`),
    ]);
    const manifest = JSON.parse(tree.read(`${destination}/package.json`, "utf8") ?? "");
    const readme = tree.read(`${destination}/README.md`, "utf8");
    expect(readme).toContain("bun install\nbun run build\nbun run test");
    expect(readme).not.toContain("npm install");
    expect(readme).toContain("Node.js 26.15.1");
    expect(manifest).toMatchObject({
      name: "habitat-extension-example",
      type: "module",
      engines: { node: "^26.15.1" },
      dependencies: { "@oclif/core": "5.1.18" },
      devDependencies: { "@types/node": "26.6.12", typescript: "5.9.3" },
      oclif: {
        commands: {
          strategy: "explicit",
          target: "./dist/commands.js",
          identifier: "COMMANDS",
        },
      },
    });
    expect(Object.keys(manifest.dependencies)).toEqual(["@oclif/core"]);
    expect(tree.exists("package.json")).toBe(false);
    expect(tree.exists("nx.json")).toBe(false);
    expect(tree.exists("project.json")).toBe(false);
    expect(tree.exists(`${destination}/project.json`)).toBe(false);
    expect(tree.exists(`${destination}/nx.json`)).toBe(false);
    expect(tree.exists(`${destination}/node_modules`)).toBe(false);
    expect(tree.exists(`${destination}/dist`)).toBe(false);
    expect(tree.read(`${destination}/src/commands.ts`, "utf8")).toContain(
      'export const COMMANDS = { "example:hello": Hello };'
    );
    expect(tree.read(`${destination}/test/commands.test.mjs`, "utf8")).toContain("spawnSync");
  });

  it("converges without Tree writes and preserves unrelated staged work", () => {
    const tree = createTree();
    tree.write("work-in-progress.txt", "unrelated\n");
    tree.write(`${destination}/notes.txt`, "keep this\n");
    createCliExtension(tree, { id: "example", destination });
    const before = snapshot(tree);
    const write = vi.spyOn(tree, "write");
    try {
      expect(createCliExtension(tree, { id: "example", destination })).toBeUndefined();
      expect(write).not.toHaveBeenCalled();
      expect(snapshot(tree)).toEqual(before);
      expect(tree.read("work-in-progress.txt", "utf8")).toBe("unrelated\n");
      expect(tree.read(`${destination}/notes.txt`, "utf8")).toBe("keep this\n");
    } finally {
      write.mockRestore();
    }
  });

  it("fills only missing files when the existing output is current", () => {
    const tree = createTree();
    createCliExtension(tree, { id: "example", destination });
    const missingPath = `${destination}/src/commands.ts`;
    const contents = tree.read(missingPath, "utf8");
    tree.delete(missingPath);
    const write = vi.spyOn(tree, "write");
    try {
      createCliExtension(tree, { id: "example", destination });
      expect(write).toHaveBeenCalledTimes(1);
      expect(write.mock.calls[0][0]).toBe(missingPath);
      expect(tree.read(missingPath, "utf8")).toBe(contents);
    } finally {
      write.mockRestore();
    }
  });

  it.each([
    [
      "original Core 4 manifest",
      "package.json",
      (s: string) =>
        s.replace("^26.15.1", "^24.18.1").replace("5.1.18", "4.13.3").replace("26.6.12", "24.13.3"),
    ],
    [
      "Core 4 manifest",
      "package.json",
      (s: string) =>
        s.replace("^26.15.1", "^24.18.1").replace("5.1.18", "4.13.3").replace("26.6.12", "24.19.5"),
    ],
    [
      "Node 24 manifest",
      "package.json",
      (s: string) => s.replace("^26.15.1", "^24.18.1").replace("26.6.12", "24.19.5"),
    ],
    [
      "npm README",
      "README.md",
      (s: string) =>
        s
          .replace("26.15.1", "24.18.1")
          .replace("Node.js 26", "Node.js 24")
          .replace(
            "bun install\nbun run build\nbun run test",
            "npm install\nnpm run build\nnpm test"
          ),
    ],
    ["custom Core range", "package.json", (s: string) => s.replace("5.1.18", "^5.1.18")],
    ["custom whitespace", "src/commands.ts", (s: string) => s.trimEnd()],
  ] as const)("preserves a %s and leaves a missing earlier file absent", (_label, path, change) => {
    const tree = createTree();
    createCliExtension(tree, { id: "example", destination });
    const file = `${destination}/${path}`;
    tree.write(file, change(tree.read(file, "utf8") ?? ""));
    tree.delete(`${destination}/.gitignore`);
    const before = snapshot(tree);
    const write = vi.spyOn(tree, "write");
    try {
      expect(() => createCliExtension(tree, { id: "example", destination })).toThrow(
        `${file}. No files were written. Generate into an empty directory`
      );
      expect(write).not.toHaveBeenCalled();
      expect(snapshot(tree)).toEqual(before);
    } finally {
      write.mockRestore();
    }
  });

  it.each(outputPaths)("refuses divergent %s before every write", (path) => {
    const tree = createTree();
    tree.write("work-in-progress.txt", "unrelated\n");
    tree.write(`${destination}/${path}`, "divergent\n");
    const before = snapshot(tree);
    const write = vi.spyOn(tree, "write");
    try {
      expect(() => createCliExtension(tree, { id: "example", destination })).toThrow(
        `Existing file differs from the planned output at ${destination}/${path}`
      );
      expect(write).not.toHaveBeenCalled();
      expect(snapshot(tree)).toEqual(before);
    } finally {
      write.mockRestore();
    }
  });

  it.each(["Uppercase", "a/b", "../escape", "two words", "a-", "a".repeat(197)])(
    "refuses unsafe package/command identity %s without mutation",
    (id) => {
      const tree = createTree();
      const before = snapshot(tree);
      expect(() => createCliExtension(tree, { id, destination })).toThrow("safe kebab-case");
      expect(snapshot(tree)).toEqual(before);
    }
  );

  it.each(["", "../escape", "/absolute", "C:/absolute", "nested\\directory", "con"])(
    "refuses an unsafe destination %s without mutation",
    (unsafeDestination) => {
      const tree = createTree();
      const before = snapshot(tree);
      expect(() =>
        createCliExtension(tree, { id: "example", destination: unsafeDestination })
      ).toThrow();
      expect(snapshot(tree)).toEqual(before);
    }
  );

  it("keeps reserved identifiers out of generated filesystem names", () => {
    const tree = createTree();
    const initialPaths = tree.listChanges().map(({ path }) => path);
    createCliExtension(tree, { id: "con", destination });
    expect(tree.listChanges().map(({ path }) => path)).toEqual([
      ...initialPaths,
      ...outputPaths.map((path) => `${destination}/${path}`),
    ]);
    expect(tree.read(`${destination}/src/commands.ts`, "utf8")).toContain('"con:hello": Hello');
    expect(tree.read(`${destination}/package.json`, "utf8")).toContain("habitat-extension-con");
  });

  it("refuses file/directory conflicts without erasing existing content", () => {
    for (const conflict of ["src", "package.json/keep.txt"]) {
      const tree = createTree();
      tree.write(`${destination}/${conflict}`, "keep this\n");
      const before = snapshot(tree);
      expect(() => createCliExtension(tree, { id: "example", destination })).toThrow();
      expect(snapshot(tree)).toEqual(before);
    }
  });
});
