import { Type } from "typebox";
import { Check } from "typebox/value";
import ts from "typescript";
import { isSourceModule } from "./repository-paths.js";

const lookup = Type.Object({
  extends: Type.Optional(Type.Union([Type.String(), Type.Array(Type.String())])),
  compilerOptions: Type.Optional(
    Type.Object({
      // TypeScript uses null to clear an option inherited from a base.
      baseUrl: Type.Optional(Type.Union([Type.Null(), Type.String()])),
      paths: Type.Optional(
        Type.Union([Type.Null(), Type.Record(Type.String(), Type.Array(Type.String()))])
      ),
    })
  ),
});

/** Only nearest projects and their relative bases can request configuration bytes. */
export function sourceConfigs(root: string, files: ReadonlySet<string>, origins: Iterable<string>) {
  const result = new Map<string, string>();
  const exists = (name: string) => name.startsWith(root) && files.has(name.slice(root.length));
  for (const source of origins) {
    const name = root + source;
    const config = ts.findConfigFile(name.slice(0, name.lastIndexOf("/")), exists);
    if (config) result.set(name, config);
  }
  return result;
}

export function localConfig(
  root: string,
  files: ReadonlySet<string>,
  config: string,
  text: string
) {
  const parsed = ts.parseConfigFileTextToJson(config, text);
  const json: unknown = parsed.config;
  if (parsed.error || !Check(lookup, json)) return;
  const bases: string[] = [];
  for (const specifier of typeof json.extends === "string"
    ? [json.extends]
    : (json.extends ?? [])) {
    const name = specifier.replaceAll("\\", "/");
    if (!name.startsWith("./") && !name.startsWith("../")) continue;
    const target = ts.resolveTripleslashReference(name, config);
    if (!target.startsWith(root)) continue;
    const relative = target.slice(root.length);
    if (files.has(relative)) bases.push(target);
    else if (!relative.endsWith(".json") && files.has(relative + ".json"))
      bases.push(target + ".json");
  }
  // File lists must never expand this observation or affect module lookup.
  return {
    bases,
    text: JSON.stringify({ extends: json.extends, compilerOptions: json.compilerOptions }),
  };
}

function compilerHost(root: string, texts: ReadonlyMap<string, string>): ts.ParseConfigFileHost {
  return {
    getCurrentDirectory: () => root,
    useCaseSensitiveFileNames: true,
    fileExists: (name) => texts.has(name),
    readFile: (name) => texts.get(name),
    readDirectory: () => [],
    // localConfig has already reported unreadable files and invalid lookup tables.
    onUnRecoverableConfigFileDiagnostic: () => undefined,
  };
}

/** Project addresses only. A source may enter through an import regardless of include/exclude. */
export function outputSources(
  root: string,
  texts: ReadonlyMap<string, string>,
  config: string,
  sources: ReadonlySet<string>
) {
  const project = ts.getParsedCommandLineOfConfigFile(config, undefined, compilerHost(root, texts));
  // The closed host deliberately returns an empty directory listing (TS18003).
  if (!project || project.errors.some((error) => error.code !== 18003)) return;
  const { rootDir, outDir, declarationDir, noEmit, outFile, allowJs } = project.options;
  if (!rootDir || !outDir || noEmit || outFile) return;

  const directory = (path: string) => (path.endsWith("/") ? path : path + "/");
  const prefix = directory(rootDir);
  if (!prefix.startsWith(root)) return;
  // A nested output tree can contain live build products even when committed.
  const generated = [outDir, declarationDir]
    .filter((path): path is string => !!path)
    .map(directory)
    .filter((path) => path !== prefix && path.startsWith(prefix));
  const outputs = new Map<string, string[]>();
  for (const source of sources) {
    const input = root + source;
    if (!input.startsWith(prefix) || !isSourceModule(source) || declaration.test(source)) continue;
    if (generated.some((path) => input.startsWith(path))) continue;
    if (!allowJs && /\.[cm]?jsx?$/iu.test(source)) continue;
    // getOutputFileNames requires the candidate in fileNames. Explicit rootDir
    // makes its output independent of every other candidate.
    if (ts.resolveTripleslashReference(input, config) !== input) continue;
    const candidate = { ...project, fileNames: [input] };
    for (const output of ts.getOutputFileNames(candidate, input, false)) {
      if (!output.startsWith(root) || !isSourceModule(output)) continue;
      const target = output.slice(root.length);
      const inputs = outputs.get(target);
      if (inputs) inputs.push(source);
      else outputs.set(target, [source]);
    }
  }
  return outputs;
}

/** Let TypeScript retain the declaring directory when merging inherited paths. */
export function compilerPaths(
  root: string,
  configs: ReadonlyMap<string, string>,
  texts: ReadonlyMap<string, string>,
  settings: ts.CompilerOptions
) {
  const host = compilerHost(root, texts);
  const options = new Map<string, ts.CompilerOptions>();
  const cache = new Map<string, ts.ExtendedConfigCacheEntry>();
  for (const config of new Set(configs.values())) {
    if (!texts.has(config)) continue;
    const parsed = ts.getParsedCommandLineOfConfigFile(config, undefined, host, cache)?.options;
    if (!parsed?.paths && !parsed?.baseUrl) continue;
    options.set(config, {
      ...parsed,
      ...settings,
      resolvePackageJsonExports: false,
      resolvePackageJsonImports: false,
    });
  }
  return (name: string) => options.get(configs.get(name) ?? "");
}

const declaration = /\.d\.[cm]?ts$/iu;

/** Value imports may fall through a declaration to a different implementation. */
export function* mappedTargets(
  reference: string,
  from: string,
  options: ts.CompilerOptions,
  host: ts.ModuleResolutionHost,
  mode: ts.ResolutionMode,
  erased: boolean
) {
  const target = ts.resolveModuleName(reference, from, options, host, undefined, undefined, mode)
    .resolvedModule?.resolvedFileName;
  if (!target) return;
  yield target;
  if (erased || !declaration.test(target)) return;

  const paths =
    options.paths &&
    Object.fromEntries(
      Object.entries(options.paths).map(([key, names]) => [
        key,
        names.filter((name) => !declaration.test(name)),
      ])
    );
  const result = ts.resolveModuleName(
    reference,
    from,
    { ...options, paths },
    { ...host, fileExists: (name) => !declaration.test(name) && host.fileExists(name) },
    undefined,
    undefined,
    mode
  );
  if (result.resolvedModule) yield result.resolvedModule.resolvedFileName;
}
