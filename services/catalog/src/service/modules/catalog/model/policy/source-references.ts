import ts from "typescript";
import type { CatalogIssue } from "../dto/catalog.js";
import { compilerPaths, mappedTargets } from "./compiler-paths.js";
import { bunRelativeSource, bunSource, decodeModulePath } from "./module-address.js";
import { type Placement, sourceOwnerFailure } from "./placement.js";
import { erasedImport, privatePackage, privateTargets } from "./private-imports.js";
import { isSourceModule } from "./repository-paths.js";

const settings: ts.CompilerOptions = {
  allowImportingTsExtensions: true,
  allowJs: true,
  checkJs: true,
  jsx: ts.JsxEmit.Preserve,
  module: ts.ModuleKind.Preserve,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  noEmit: true,
  noLib: true,
  noResolve: true,
  types: [],
};

function relative(name: string) {
  return name.startsWith(".") && ts.isExternalModuleNameRelative(name);
}

type SourceObservation = {
  readonly root: string;
  readonly origins: ReadonlyMap<string, string>;
  readonly metadata: ReadonlyMap<string, string>;
  readonly configBySource: ReadonlyMap<string, string>;
  readonly configTexts: ReadonlyMap<string, string>;
};

/** All local references share the same closed view of workspace source. */
export function sourceReferences(projects: Placement, observation: SourceObservation) {
  const { root, configBySource, configTexts } = observation;
  const lookup = compilerPaths(root, configBySource, configTexts, settings);
  const sources = new Map<string, ts.SourceFile>();
  return (has: (file: string, runtime?: boolean) => boolean) =>
    sourceReferenceIssues(projects, observation, lookup, sources, has);
}

function sourceReferenceIssues(
  projects: Placement,
  { root, origins, metadata }: SourceObservation,
  lookup: ReturnType<typeof compilerPaths>,
  sources: Map<string, ts.SourceFile>,
  has: (file: string, runtime?: boolean) => boolean
): CatalogIssue[] {
  const issues: CatalogIssue[] = [];
  const exists = (name: string) => name.startsWith(root) && has(name.slice(root.length));

  function check(from: string, reference: string, name: string) {
    if (!isSourceModule(name) || !exists(name)) return;
    const target = name.slice(root.length);
    const owner = projects.privateOwners.get(target);
    if (owner && projects.privateOwners.get(from.slice(root.length)) !== owner) {
      issues.push({
        code: "authority-source-reference",
        path: from.slice(root.length),
        message: `${reference} resolves to ${target}, which is private to ${owner}. Keep the reference inside that application or move shared code into a selected production project.`,
      });
      return;
    }
    if (origins.has(target)) return;
    const reason =
      sourceOwnerFailure(target, projects) ?? "the file is ignored, unreadable or aliased";
    issues.push({
      code: "authority-source-reference",
      path: from.slice(root.length),
      message: `${reference} resolves to ${target} but ${reason}. Reference a source file in a selected production project or move the caller to test support.`,
    });
  }

  // The host only sees the observation. It cannot follow links or run project plugins.
  const host: ts.CompilerHost = {
    getCurrentDirectory: () => root,
    getCanonicalFileName: (name) => name,
    useCaseSensitiveFileNames: () => true,
    getDefaultLibFileName: () => "lib.d.ts",
    getNewLine: () => "\n",
    writeFile: () => {
      throw new Error("Source ownership cannot emit files.");
    },
    fileExists: (name) => (isSourceModule(name) || name.endsWith(".json")) && exists(name),
    readFile(name) {
      if (!exists(name)) return;
      const path = name.slice(root.length);
      if (!name.endsWith("/package.json")) return origins.get(path);
      const contents = metadata.get(path);
      if (contents === undefined) {
        issues.push({
          code: "authority-source-reference",
          path,
          message:
            "Cannot resolve a production reference through this package. Restore a readable, Git-visible package.json at its canonical path.",
        });
      }
      return contents;
    },
    getSourceFile(name, languageVersion) {
      if (!name.startsWith(root)) return;
      const text = origins.get(name.slice(root.length));
      if (text === undefined) return;
      // A second lookup may change resolution, never the compiler input.
      const source = sources.get(name) ?? ts.createSourceFile(name, text, languageVersion);
      sources.set(name, source);
      for (const { fileName } of source.referencedFiles) {
        const path = ts.resolveTripleslashReference(fileName, name);
        if (!path.startsWith(root)) continue;
        if (path.slice(path.lastIndexOf("/") + 1).includes(".")) {
          check(name, fileName, path);
        } else {
          // A path directive permits extension substitution but never a directory's index.
          const target = ts.resolveModuleName(path, name, settings, host).resolvedModule
            ?.resolvedFileName;
          if (target?.startsWith(path + ".")) check(name, fileName, target);
        }
      }
      for (const { fileName, resolutionMode } of source.typeReferenceDirectives) {
        if (!relative(fileName)) continue;
        const target = ts.resolveTypeReferenceDirective(
          fileName,
          name,
          settings,
          host,
          undefined,
          undefined,
          resolutionMode
        ).resolvedTypeReferenceDirective?.resolvedFileName;
        if (target) check(name, fileName, target);
      }
      return source;
    },
    resolveModuleNameLiterals(names, from, redirect, options, source) {
      const mapping = lookup(from);
      const scope = names.some((node) => node.text.startsWith("#"))
        ? privatePackage(from, host)
        : undefined;
      return names.map((node) => {
        const reference = node.text;
        const local = relative(reference);
        const privateScope = reference.startsWith("#") ? scope : undefined;
        if (!local && !privateScope && !mapping) return { resolvedModule: undefined };
        const mode = ts.getModeForUsageLocation(source, node, options);
        const targets = new Set<string | undefined>();
        const erased = erasedImport(source, node);
        if (mapping && !ts.isExternalModuleNameRelative(reference)) {
          for (const target of mappedTargets(reference, from, mapping, host, mode, erased))
            targets.add(target);
        }
        function collect(name: string, base: string) {
          const resolve = (request: string) =>
            ts.resolveModuleName(request, base, options, host, undefined, redirect, mode);
          const result = resolve(name);
          // A declaration can supply types beside a different live JavaScript implementation.
          const written = ts.resolveTripleslashReference(name, base);
          targets.add(written);
          targets.add(result.resolvedModule?.resolvedFileName);
          // Bun accepts loader queries. Node ESM also decodes URL characters and drops fragments.
          const request = name.split("?", 1)[0];
          const address =
            request === name ? written : ts.resolveTripleslashReference(request, base);
          if (request !== name) {
            targets.add(address);
            targets.add(resolve(request).resolvedModule?.resolvedFileName);
          }
          if (local && !erased && address.startsWith(root)) {
            const parent = node.parent;
            const commonJS =
              ts.isExternalModuleReference(parent) ||
              (ts.isCallExpression(parent) &&
                parent.expression.kind !== ts.SyntaxKind.ImportKeyword);
            const runtime = bunRelativeSource(
              address,
              (file) => has(file.slice(root.length), true),
              commonJS ? "require" : "import"
            );
            // A manifest can redirect the directory index, never a file beside the directory.
            if (runtime) {
              const directory = address.endsWith("/") ? address : address + "/";
              if (
                !runtime.startsWith(directory) ||
                !metadata.has(directory.slice(root.length) + "package.json")
              )
                targets.add(runtime);
            }
          } else {
            targets.add(bunSource(address, exists));
          }
          const pathname = decodeModulePath(request.split("#", 1)[0]);
          if (pathname !== request) {
            const decoded = ts.resolveTripleslashReference(pathname, base);
            targets.add(decoded);
            if (!local) targets.add(bunSource(decoded, exists));
          }
          return result;
        }
        let result: ts.ResolvedModuleWithFailedLookupLocations = { resolvedModule: undefined };
        if (local) {
          result = collect(reference, from);
        } else if (privateScope && (!erased || targets.size === 0)) {
          if (erased) {
            result = ts.resolveModuleName(
              reference,
              from,
              options,
              privateScope.typeHost,
              undefined,
              redirect,
              mode
            );
            targets.add(result.resolvedModule?.resolvedFileName);
          } else {
            for (const target of privateTargets(privateScope.imports, node, mode))
              collect(target, privateScope.manifest);
          }
        }
        for (const target of targets) if (target) check(from, reference, target);
        return result;
      });
    },
  };
  // noResolve still asks about imports without admitting their targets as new roots.
  ts.createProgram(
    Array.from(origins.keys(), (path) => root + path),
    settings,
    host
  );
  return issues;
}
