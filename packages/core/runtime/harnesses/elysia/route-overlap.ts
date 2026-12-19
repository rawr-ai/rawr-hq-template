import { getDynamicPathParams } from "@orpc/openapi";
import { safeDecodeURIComponent, safeEncodeURIComponent } from "@orpc/shared";
import type { ElysiaRoutePayload } from "../../process-runtime/src/adapters/elysia";
import type { MountReadySurfaceRuntimeRecord } from "../../process-runtime/src/mount-ready-process";

export interface SurfaceRoute {
  readonly record: MountReadySurfaceRuntimeRecord<ElysiaRoutePayload>;
  readonly method: string;
  readonly path: `/${string}`;
}

type Segment = string | { readonly before: string; readonly after: string };

interface Template {
  readonly payload: ElysiaRoutePayload;
  readonly method: string;
  readonly segments: readonly Segment[];
  readonly catchAll: number;
}

/** Check cross-surface ownership at mount without calling application procedures. */
export async function assertRouteOwnership(routes: readonly SurfaceRoute[]): Promise<void> {
  const byOwner = new Map<string, Template[]>();
  for (const { record, method, path } of routes) {
    const { payload, surfacePlanId } = record;
    const current = byOwner.get(surfacePlanId) ?? [];
    const variants = [template(path, payload, method)];
    const base = payload.routeBase;
    // The mount base and local path can each supply the boundary slash.
    if (base.endsWith("/") && path.startsWith(base)) {
      variants.push(template(base + "/" + path.slice(base.length), payload, method));
    }
    for (const [owner, peers] of byOwner) {
      if (owner === surfacePlanId) continue;
      for (const peer of peers) {
        if (method !== peer.method) continue;
        for (const variant of variants) {
          if (await sharePath(variant, peer))
            throw new TypeError("Native HTTP route ownership conflicts across server surfaces.");
        }
      }
    }
    current.push(...variants);
    byOwner.set(surfacePlanId, current);
  }
}

async function sharePath(a: Template, b: Template): Promise<boolean> {
  // oRPC strips raw mount prefixes before it decodes path segments. Prefer
  // the longer base when equivalent literal segments use different encodings.
  const path =
    a.payload.routeBase.length >= b.payload.routeBase.length
      ? overlapCandidate(a, b)
      : overlapCandidate(b, a);
  return (
    path !== undefined &&
    (await a.payload.matches(a.method, path)) &&
    (await b.payload.matches(b.method, path))
  );
}

function template(path: string, payload: ElysiaRoutePayload, method: string): Template {
  let catchAll = -1;
  // RPC names are literal. OpenAPI ignores one trailing slash.
  const publicPath = payload.kind === "server/api";
  const local = publicPath ? path.replace(/\/$/, "") : path;
  const segments = local
    .slice(1)
    .split("/")
    .map((part, index) => {
      const param = publicPath ? getDynamicPathParams(`/${part}`)?.[0] : undefined;
      if (!param) return part;
      if (param.allowsSlash) catchAll = index;
      const start = param.startIndex - 1;
      return {
        before: safeDecodeURIComponent(part.slice(0, start)),
        after: safeDecodeURIComponent(part.slice(start + param.segment.length)),
      };
    });
  return { payload, method, segments, catchAll };
}

function expand({ segments, catchAll }: Template, size: number): readonly Segment[] {
  const extra = size - segments.length;
  const part = segments[catchAll];
  if (extra === 0 || part === undefined || typeof part === "string") return segments;
  return [
    ...segments.slice(0, catchAll),
    { before: part.before, after: "" },
    ...Array.from({ length: extra - 1 }, () => ({ before: "", after: "" })),
    { before: "", after: part.after },
    ...segments.slice(catchAll + 1),
  ];
}

/**
 * Construct a candidate for the two native matchers. Each segment admits at
 * most one parameter. A shared value must contain the longer prefix and suffix.
 * A fixed path sets the length. If both paths contain a catch-all, leave enough
 * space between the fixed heads and tails to satisfy them independently.
 */
function overlapCandidate(a: Template, b: Template): `/${string}` | undefined {
  const size =
    a.catchAll < 0
      ? a.segments.length
      : b.catchAll < 0
        ? b.segments.length
        : a.segments.length + b.segments.length;
  if (size < a.segments.length || size < b.segments.length) return undefined;
  const left = expand(a, size);
  const right = expand(b, size);
  if (left.length !== right.length) return undefined;
  const parts: string[] = [];
  for (const [index, x] of left.entries()) {
    const y = right[index]!;
    if (
      typeof x === "string" &&
      typeof y === "string" &&
      x !== y &&
      safeDecodeURIComponent(x) !== safeDecodeURIComponent(y)
    )
      return undefined;
    if (typeof x === "string") parts.push(x);
    else if (typeof y === "string") parts.push(y);
    else {
      const before = x.before.length >= y.before.length ? x.before : y.before;
      const after = x.after.length >= y.after.length ? x.after : y.after;
      parts.push(safeEncodeURIComponent(before + "x" + after));
    }
  }
  const path: `/${string}` = `/${parts.join("/")}${parts.at(-1) === "" ? "/" : ""}`;
  // A root operation still needs the complete raw prefix, including its last slash.
  return path + "/" === a.payload.routeBase ? a.payload.routeBase : path;
}
