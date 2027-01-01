import type { WebAppPluginDefinition } from "../../definition/src/plugin";
import type { ElysiaRoutePayload } from "../../process-runtime/src/adapters/elysia";
import type { WebHostPayload } from "../../process-runtime/src/adapters/web";
import type { MountReadySurfaceRuntimeRecord } from "../../process-runtime/src/mount-ready-process";
import type { HarnessMountInput } from "../src/index";
import { prepareWebFiles } from "./web-files";

export type WebRecord = MountReadySurfaceRuntimeRecord<WebHostPayload>;
type ServerRecord = MountReadySurfaceRuntimeRecord<ElysiaRoutePayload>;

export interface WebSelection {
  /** The same single-root plugin used in the application definition. */
  readonly plugin: WebAppPluginDefinition;
  /** Deployed browser build, supplied as a file URL. */
  readonly directory: URL;
  /** Exact additional document paths for GET and HEAD requests accepting HTML. */
  readonly navigation?: readonly string[];
  /** Applied once at mount, without changing the deployed document. */
  readonly transformIndex?: (html: string) => string;
}

export interface PreparedWeb {
  ownsRpc(pathname: string): boolean;
  serve(request: Request, pathname: string): Promise<Response | undefined>;
}

function within(path: string, base: string) {
  return path === base || path.startsWith(base + "/");
}

// Host claims are literal paths. Do not decode an alias into another owner's namespace.
function literal(path: string) {
  return (
    typeof path === "string" &&
    /^\/(?:[A-Za-z0-9_~.-]+\/)*[A-Za-z0-9_~.-]+$/.test(path) &&
    new URL(path, "http://localhost").pathname === path
  );
}

function acceptsHtml(request: Request) {
  const accept = request.headers.get("accept");
  if (!accept) return false;
  // Quoted parameter values can contain escaped quotes, commas and semicolons.
  const ranges = accept.replace(/"(?:[^"\\]|\\.)*"?/g, '""').split(",");
  return ranges.some((range) => {
    const [media, ...params] = range.toLowerCase().split(";");
    if (media.trim() !== "text/html") return false;
    const weights = params.filter((param) => /^\s*q\s*=/.test(param));
    if (weights.length === 0) return true;
    if (weights.length !== 1) return false;
    const value = weights[0].slice(weights[0].indexOf("=") + 1).trim();
    return /^(?:0\.\d{1,3}|1(?:\.0{0,3})?)$/.test(value) && Number(value) > 0;
  });
}

function isWeb(record: ServerRecord | WebRecord): record is WebRecord {
  return record.payload.kind === "web/app";
}

/** Only immutable projection facts and the deployment handoff survive cold configuration. */
export function captureWeb(
  { plugin, directory, navigation = [], transformIndex }: WebSelection,
  rpcBase: string
) {
  const { capability, instance, routes } = plugin;
  const [root] = routes;
  if (
    plugin.role !== "web" ||
    plugin.surface !== "web/app" ||
    routes.length !== 1 ||
    root.path !== "/" ||
    !("module" in root) ||
    typeof root.module !== "function"
  )
    throw new TypeError("Web RPC requires one web module at /.");
  const { id, module: load } = root;
  if (
    !(directory instanceof URL) ||
    directory.protocol !== "file:" ||
    (transformIndex !== undefined && typeof transformIndex !== "function")
  )
    throw new TypeError(
      "Web RPC requires a build directory file URL and an optional index transform."
    );
  const build = new URL(directory);
  if (!literal(rpcBase) || within(rpcBase, "/assets") || rpcBase === "/index.html")
    throw new TypeError("Web RPC requires a literal RPC base disjoint from the entry and assets.");
  const ownsRpc = (path: string) => within(path, rpcBase);
  if (!Array.isArray(navigation)) throw new TypeError("Web navigation must be an array of paths.");
  const paths = new Set<string>();
  for (const path of navigation) {
    if (
      !literal(path) ||
      ownsRpc(path) ||
      within(path, "/assets") ||
      path === "/index.html" ||
      paths.has(path)
    )
      throw new TypeError(
        "Web navigation requires distinct paths outside the entry, assets and RPC."
      );
    paths.add(path);
  }

  function select(input: HarnessMountInput<ServerRecord | WebRecord>) {
    const payloads: ServerRecord[] = [];
    let selected = false;
    for (const record of input.mountReadyPayloads) {
      if (isWeb(record)) {
        const [route] = record.payload.routes;
        if (
          selected ||
          !input.roles.includes("web") ||
          record.role !== "web" ||
          record.surface !== "web/app" ||
          record.capability !== capability ||
          record.instance !== instance ||
          record.payload.routes.length !== 1 ||
          route.kind !== "web.module" ||
          route.id !== id ||
          route.path !== "/" ||
          route.load !== load ||
          route.ref.ownerId !== record.pluginOwnerId ||
          route.ref.routeId !== id ||
          route.ref.path !== "/"
        )
          throw new TypeError("The selected root module must match the configured web plugin.");
        selected = true;
      } else {
        if (
          !input.roles.includes("server") ||
          record.role !== "server" ||
          record.surface !== "server/internal" ||
          record.payload.kind !== "server/internal" ||
          record.payload.routeBase !== rpcBase ||
          typeof record.payload.handle !== "function"
        )
          throw new TypeError("Web RPC requires internal handlers at its reserved base.");
        payloads.push(record);
      }
    }
    if (!selected) throw new TypeError("Web RPC requires a selected web module.");
    return payloads;
  }

  async function prepare(): Promise<PreparedWeb> {
    const lookup = await prepareWebFiles(build, transformIndex);
    return {
      ownsRpc,
      async serve(request, path) {
        if (request.method !== "GET" && request.method !== "HEAD") return;
        const document =
          path === "/" || path === "/index.html" || (paths.has(path) && acceptsHtml(request));
        if (!document && !path.startsWith("/assets/")) return;
        const response = await lookup(document ? "/" : path);
        if (!response || request.method === "GET") return response;
        await response.body?.cancel();
        return new Response(null, response);
      },
    };
  }
  return { select, prepare };
}
