import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { isBuiltin } from "node:module";
import { basename, dirname, join, posix, resolve } from "node:path";

import { digest } from "./check-release.js";

export const markers = { peer: "aurora-21a5", writer: "sol-163d" } as const;
const scan = new Bun.Transpiler({ loader: "js", target: "bun" });

// The example produces a flat directory and bundles every non-native import.
export async function inspect(build: Bun.BuildOutput, dir: string, id: keyof typeof markers) {
  const other = id === "peer" ? "writer" : "peer";
  const problems = new Set<string>();
  const sources = (side: keyof typeof markers) =>
    [
      "app/runtime/" + side + ".ts",
      "app/runtime/profiles/" + side + ".ts",
      "app/src/" + side + "-dep.ts",
      "calendar-" + side + "-only/index.ts",
    ] as const;
  const [plugin, profile, adapter, dependency] = sources(id);
  const forbidden = sources(other);
  const matches = (path: string, suffix: string) =>
    ("/" + posix.normalize(decodeURIComponent(path).replaceAll("\\", "/"))).endsWith("/" + suffix);
  const opposite = (path: string) => forbidden.some((p) => matches(path, p));
  assert(build.success && build.metafile, "Expected a successful build with input attribution");
  const inputs = Object.values(build.metafile.outputs).flatMap((output) =>
    Object.entries(output.inputs)
      .filter(([, input]) => input.bytesInOutput > 0)
      .map(([path]) => path)
  );
  const includes = (suffix: string) => inputs.some((path) => matches(path, suffix));
  if (!includes(plugin) || !includes(profile) || !(includes(adapter) || includes(dependency))) {
    problems.add("missing private input");
  }
  if (inputs.some(opposite)) problems.add("sibling input");

  const nativeWorkflow = (path: string) => /(?:^|\/)@?inngest\//.test(path.replaceAll("\\", "/"));
  if (inputs.some(nativeWorkflow)) problems.add("workflow dependency");

  const scripts = new Set(
    build.outputs
      .filter((file) => file.kind === "entry-point" || file.kind === "chunk")
      .map((file) => file.path)
  );
  const schedule = join(dir, "schedule.txt");
  const expected = new Set([schedule]);
  for (const path of scripts) {
    assert(dirname(path) === dir && path.endsWith(".js"), path);
    expected.add(path);
    expected.add(path + ".map");
  }
  const entry = build.outputs.filter((file) => file.kind === "entry-point");
  assert.equal(entry.length, 1);
  const main = entry[0];
  assert(main);
  const files: Record<string, string> = {};
  for (const file of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, file.name);
    if (!file.isFile() || !expected.delete(path)) {
      problems.add("unexpected file");
      continue;
    }
    const bytes = await readFile(path);
    if (path === schedule || scripts.has(path)) files[file.name] = digest(bytes);
    const data = bytes.toString("utf8");
    if (data.includes("habitat.native-invocation")) problems.add("workflow middleware");
    const leaks = data.toLowerCase().includes(markers[other]);
    if (path === schedule) {
      const source = await readFile(join(import.meta.dirname, "assets", id + ".txt"));
      if (!bytes.equals(source) || data.trim() !== "asset-" + markers[id])
        problems.add("copied asset");
    } else if (scripts.has(path)) {
      if (leaks) problems.add(path === main.path ? "entry" : "lazy chunk");
      // An external import can survive in the emitted JavaScript but not the metafile.
      for (const { path: specifier } of scan.scan(data).imports) {
        if (specifier === "bun" || isBuiltin(specifier)) continue;
        if (!specifier.startsWith("./") || !scripts.has(resolve(dir, specifier)))
          problems.add("external import");
      }
    } else {
      const map: { sources: string[]; sourceRoot?: string; sourcesContent?: (string | null)[] } =
        JSON.parse(data);
      if (map.sources.some(nativeWorkflow)) problems.add("workflow dependency");
      if (
        leaks ||
        map.sources.some(
          (p) => opposite(p) || (map.sourceRoot && opposite(map.sourceRoot + "/" + p))
        ) ||
        map.sourcesContent?.some((t) => t?.toLowerCase().includes(markers[other]))
      )
        problems.add("source map");
    }
  }
  if (expected.size) problems.add("missing file");
  return { problems: [...problems].sort(), entry: basename(main.path), files };
}
