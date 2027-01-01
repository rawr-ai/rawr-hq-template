import { lstat, readdir, realpath } from "node:fs/promises";
import { join } from "node:path";

async function regular(path: string) {
  const stat = await lstat(path);
  return stat.isFile() && stat.nlink === 1;
}

/** Publish the selected, read-only build. Request text is never a filesystem path. */
export async function prepareWebFiles(directory: URL, transformIndex?: (html: string) => string) {
  const root = await realpath(directory);
  const entries = await readdir(root, { withFileTypes: true });
  const index = join(root, "index.html");
  if (!entries.some((entry) => entry.name === "index.html") || !(await regular(index)))
    throw new TypeError("The web build requires a regular index.html file.");
  const source = await Bun.file(index).text();
  const html = transformIndex === undefined ? source : transformIndex(source);
  if (typeof html !== "string") throw new TypeError("The web index transform must return HTML.");

  // An entry manifest can omit workers. Index the public output, including split chunks,
  // without following links or making build metadata, source files and maps public.
  const assets = new Map<string, string>();
  if (entries.some((entry) => entry.name === "assets" && entry.isDirectory())) {
    const cwd = join(root, "assets");
    const files = new Bun.Glob("**/*");
    for await (const name of files.scan({
      cwd,
      onlyFiles: true,
      followSymlinks: false,
      dot: false,
    })) {
      const file = join(cwd, name);
      if (
        !/\.(?:m?js|css|wasm)$/i.test(name) &&
        !/^(image|font|audio|video)\//.test(Bun.file(file).type)
      )
        continue;
      assets.set("/assets/" + name, file);
    }
  }

  return async (pathname: string) => {
    if (pathname === "/")
      return new Response(html, {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "private, no-store",
        },
      });
    // Browser URLs and file URLs escape different characters. Decode the lookup
    // key once, without turning encoded separators into new path segments.
    if (/%(?:2f|5c)/i.test(pathname)) return;
    try {
      const file = assets.get(decodeURIComponent(pathname));
      if (!file) return;
      if ((await realpath(file)) === file && (await regular(file)))
        return new Response(Bun.file(file));
    } catch (error) {
      if (error instanceof URIError) return;
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
  };
}
