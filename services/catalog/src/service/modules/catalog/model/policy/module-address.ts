/** A URL escape may name a character in a file, never a new directory. */
export function decodeModulePath(value: string) {
  if (!value.includes("%") || /%(?:2f|5c|00)/iu.test(value)) return value;
  try {
    return decodeURIComponent(value);
  } catch {
    // A literal filename can still be valid for other loaders.
    return value;
  }
}

// Bun 1.5 workspace imports and exports, in observed lookup order.
const substitutions = new Map([
  [".js", [".ts", ".tsx", ".mts"]],
  [".jsx", [".ts", ".tsx", ".mts"]],
  [".mjs", [".mts"]],
  [".cjs", [".cts"]],
]);

export function bunSource(address: string, exists: (file: string) => boolean) {
  const dot = address.lastIndexOf(".");
  const extensions = substitutions.get(address.slice(dot));
  if (!extensions || exists(address)) return;
  const stem = address.slice(0, dot);
  for (const extension of extensions) {
    const candidate = stem + extension;
    if (exists(candidate)) return candidate;
  }
}

// Bun 1.5 tries extensions on the whole local name, even for a dotted stem.
const importExtensions = [".tsx", ".jsx", ".mts", ".ts", ".mjs", ".js", ".cts", ".cjs", ".json"];
const requireExtensions = [".tsx", ".ts", ".jsx", ".cts", ".cjs", ".js", ".mjs", ".mts", ".json"];
// Package main uses Node's .js preference even when an adjacent TypeScript file exists.
const mainExtensions = [".js", ".cjs", ".cts", ".tsx", ".ts", ".jsx", ".json"];

export function bunRelativeSource(
  address: string,
  exists: (file: string) => boolean,
  kind: "import" | "require" | "main",
  entries?: (manifest: string) => { main?: string; module?: string } | undefined
) {
  const extensions =
    kind === "main" ? mainExtensions : kind === "require" ? requireExtensions : importExtensions;
  function lookup(stem: string, order: readonly string[]) {
    for (const extension of order) {
      const candidate = stem + extension;
      if (exists(candidate)) return candidate;
    }
  }
  function file(path: string, order: readonly string[]) {
    if (path.endsWith("/")) return;
    if (exists(path)) return path;
    return lookup(path, order) ?? bunSource(path, exists);
  }
  // An entry can name a file or its own directory index. Never follow another manifest.
  function entry(path: string, order: readonly string[]) {
    return file(path, order) ?? lookup(directory(path) + "index", order);
  }
  const sibling = file(address, extensions);
  // Callers already check the exact written address.
  if (sibling) return sibling === address ? undefined : sibling;
  const base = directory(address);
  const fields = entries?.(base + "package.json");
  if (fields?.main) {
    const main = entry(fields.main, mainExtensions);
    if (main) return main;
  }
  if (fields?.module) {
    const selected = entry(fields.module, extensions);
    // Bun 1.5 runtime uses the implicit main only when no main was specified.
    if (selected)
      return fields.main ? selected : (lookup(base + "index", mainExtensions) ?? selected);
  }
  return lookup(base + "index", extensions);
}

function directory(path: string) {
  return path.endsWith("/") ? path : path + "/";
}

/** Invert a package target against live files without evaluating consumer code. */
export function exportPattern(
  parts: readonly string[],
  exists: (file: string) => boolean,
  key: string
) {
  const literal = parts.join("");
  // Bun accepts an empty capture on trailing stars, including "./doc/" for "./doc/*".
  const empty = key.endsWith("*") ? literal.replace(/\/{2,}/gu, "/") : undefined;
  const prefix = parts[0];
  const directory = prefix.slice(0, prefix.lastIndexOf("/") + 1);
  function matches(address: string) {
    if (address === empty) return true;
    const size = (address.length - literal.length) / (parts.length - 1);
    if (size <= 0 || !Number.isInteger(size) || !address.startsWith(prefix)) return false;
    const capture = address.slice(prefix.length, prefix.length + size);
    return parts.join(capture) === address;
  }
  return (file: string) => {
    if (!file.startsWith(directory)) return false;
    if (matches(file)) return true;
    const dot = file.lastIndexOf(".");
    const stem = file.slice(0, dot);
    // Bun probes extensionless pattern targets. Import and require can pick different siblings.
    if (!stem.includes(".", stem.lastIndexOf("/") + 1) && matches(stem) && !exists(stem))
      return true;
    const suffix = file.slice(dot);
    for (const [extension, candidates] of substitutions) {
      if (!candidates.includes(suffix)) continue;
      const address = stem + extension;
      if (matches(address) && bunSource(address, exists) === file) return true;
    }
    return false;
  };
}
