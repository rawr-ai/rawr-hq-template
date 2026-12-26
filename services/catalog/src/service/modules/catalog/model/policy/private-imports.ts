import ts from "typescript";

/** An erased reference needs only its declaration, even if runtime conditions differ. */
export function erasedImport(source: ts.SourceFile, node: ts.StringLiteralLike) {
  if (source.isDeclarationFile) return true;
  const parent = node.parent;
  if (ts.isModuleDeclaration(parent)) return true;
  if (ts.isImportDeclaration(parent)) return parent.importClause?.isTypeOnly === true;
  if (ts.isExportDeclaration(parent)) return parent.isTypeOnly;
  if (ts.isExternalModuleReference(parent)) return parent.parent.isTypeOnly;
  return ts.isLiteralTypeNode(parent) && ts.isImportTypeNode(parent.parent);
}

/** Read just the nearest scope. A compiler following a # redirect can recurse forever. */
export function privatePackage(from: string, host: ts.ModuleResolutionHost) {
  const manifest = ts.findConfigFile(
    from.slice(0, from.lastIndexOf("/")),
    host.fileExists,
    "package.json"
  );
  if (!manifest) return;
  const json = host.readFile(manifest);
  if (!json) return;
  try {
    const pkg: unknown = JSON.parse(json, (_, value: unknown) =>
      typeof value === "string" && !value.startsWith("./") ? null : value
    );
    if (!pkg || typeof pkg !== "object" || !("imports" in pkg)) return;
    const imports = pkg.imports;
    if (!imports || typeof imports !== "object" || Array.isArray(imports)) return;
    const readFile = (path: string) =>
      path === manifest ? JSON.stringify({ imports }) : host.readFile(path);
    return { manifest, imports, typeHost: { fileExists: host.fileExists, readFile } };
  } catch {
    // Package entry validation owns malformed manifests.
  }
}

/** Node and Bun prefer exact keys. Bun also accepts an empty trailing capture. */
function* select(map: object, name: string) {
  let empty: { target: unknown; capture: string } | undefined;
  let best: { key: string; star: number; target: unknown; capture: string } | undefined;
  for (const [key, target] of Object.entries(map)) {
    const star = key.indexOf("*");
    if (star === -1) {
      if (key === name) {
        yield { target, capture: undefined };
        return;
      }
      continue;
    }
    if (star === name.length && key === name + "*") empty = { target, capture: "" };
    if (best && (star < best.star || (star === best.star && key.length <= best.key.length)))
      continue;
    if (key.lastIndexOf("*") !== star || name.length < key.length) continue;
    const suffix = key.slice(star + 1);
    if (!name.startsWith(key.slice(0, star)) || !name.endsWith(suffix)) continue;
    best = { key, star, target, capture: name.slice(star, name.length - suffix.length) };
  }
  if (empty) yield empty;
  if (best && !name.endsWith("/")) yield best;
}

function excludedCondition(node: ts.StringLiteralLike, mode: ts.ResolutionMode) {
  if (mode !== ts.ModuleKind.CommonJS) return "require";
  const parent = node.parent;
  // A static import in a CommonJS file can use "import" in Bun and "require" in TypeScript.
  return ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent) ? undefined : "import";
}

function* alternatives(target: unknown, excluded: string | undefined) {
  const pending: unknown[] = [target];
  for (const value of pending) {
    if (typeof value === "string") yield value;
    else if (value && typeof value === "object") {
      for (const [key, child] of Object.entries(value)) {
        if (key !== excluded) pending.push(child);
      }
    }
  }
}

export function* privateTargets(map: object, node: ts.StringLiteralLike, mode: ts.ResolutionMode) {
  const excluded = excludedCondition(node, mode);
  for (const name of new Set([node.text, node.text.split("?", 1)[0]])) {
    for (const { target, capture } of select(map, name)) {
      for (const value of alternatives(target, excluded)) {
        yield capture === undefined ? value : value.split("*").join(capture);
      }
    }
  }
}
