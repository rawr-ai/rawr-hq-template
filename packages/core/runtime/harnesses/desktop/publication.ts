import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { Destination, Refusal } from "./connection";

export type VerifyBrowser = (origin: URL, signal: AbortSignal) => Promise<void>;
export interface Publication extends Destination {
  readonly artifact: string;
  readonly document: string;
}

export function fingerprint(data: string) {
  return createHash("sha256").update(data).digest("hex");
}

/** Consume the response incrementally, even when a different listener answers. */
export async function documentFingerprint(response: Response) {
  const hash = createHash("sha256");
  if (response.body) {
    for await (const chunk of response.body) hash.update(chunk);
  }
  return hash.digest("hex");
}

// Darwin open(2) acquires the advisory lock as part of open. Bun exposes the
// nonblocking flag but not O_EXLOCK and O_SHLOCK. The kernel releases both on exit.
const exclusive = 0x20;
const shared = 0x10;
const safe = constants.O_NOFOLLOW | constants.O_NONBLOCK;
function tryLock(path: string, mode: number) {
  try {
    return openSync(path, safe | mode, 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EAGAIN") return undefined;
    throw error;
  }
}

/** Reserve for the whole start. Lock the publication itself only while Open is live. */
export function reserve(directory: string) {
  mkdirSync(directory, { mode: 0o700, recursive: true });
  const dir = lstatSync(directory);
  if (!dir.isDirectory() || dir.uid !== process.getuid?.() || (dir.mode & 0o077) !== 0)
    throw new Error("The Mac launcher needs a private session directory.");
  const reservation = tryLock(
    join(directory, "owner"),
    exclusive | constants.O_CREAT | constants.O_RDWR
  );
  if (reservation === undefined) return;
  const target = join(directory, "open");
  const staging = join(directory, "next");
  let active: number | undefined;
  let withdrawn = false;
  function withdraw() {
    if (withdrawn) return;
    withdrawn = true;
    if (active !== undefined) closeSync(active);
    rmSync(target, { force: true });
  }
  return {
    publish(value: Publication) {
      if (withdrawn || active !== undefined) throw new Error("The menu cannot be bound again.");
      rmSync(staging, { force: true });
      active = openSync(
        staging,
        safe | exclusive | constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY,
        0o600
      );
      try {
        writeFileSync(active, JSON.stringify(value));
        renameSync(staging, target);
      } catch (error) {
        rmSync(staging, { force: true });
        throw error;
      }
    },
    withdraw,
    release() {
      try {
        withdraw();
      } finally {
        closeSync(reservation);
      }
    },
  };
}

function live(directory: string): string {
  const path = join(directory, "open");
  // A crashed owner can leave bytes at this path. Only a live exclusive
  // publication can deny a shared lock, even if a new start is in progress.
  const stale = tryLock(path, shared | constants.O_RDONLY);
  if (stale !== undefined) {
    closeSync(stale);
    throw new Error("The menu has exited.");
  }
  const handle = openSync(path, safe | constants.O_RDONLY);
  try {
    const bytes = Buffer.alloc(512);
    const n = readSync(handle, bytes);
    if (!n || n === bytes.length) throw new Error("Invalid menu record.");
    return bytes.toString("utf8", 0, n);
  } finally {
    closeSync(handle);
  }
}

export function browserOrigin(url: URL) {
  if (url.origin !== "http://127.0.0.1:" + url.port || Number(url.port) < 1024)
    throw new TypeError("The Mac menu needs a local web listener.");
  return url.origin;
}

/** Check the deployed root without granting the probe any startup authority. */
export async function verifyDestination(
  { origin, document }: Publication,
  signal: AbortSignal,
  verify?: VerifyBrowser
) {
  if (browserOrigin(new URL(origin)) !== origin) throw new Error("Invalid local destination.");
  const check = AbortSignal.any([signal, AbortSignal.timeout(4_000)]);
  const response = await fetch(origin, {
    headers: { accept: "text/html" },
    redirect: "error",
    signal: check,
  });
  if (
    response.status !== 200 ||
    !/^text\/html(?:;|$)/i.test(response.headers.get("content-type") ?? "")
  ) {
    await response.body?.cancel();
    throw new Error("The local application has no browser entry.");
  }
  if ((await documentFingerprint(response)) !== document)
    throw new Error("The local application changed.");
  await verify?.(new URL(origin), check);
  check.throwIfAborted();
}

export async function resolveDestination(
  directory: string,
  artifact: string,
  signal: AbortSignal,
  expected?: Destination,
  verify?: VerifyBrowser
): Promise<Destination | Refusal> {
  try {
    const initial = live(directory);
    const value: Publication = JSON.parse(initial);
    const { owner, origin } = value;
    if (value.artifact !== artifact) return "incompatible";
    if (
      typeof owner !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(owner) ||
      typeof origin !== "string" ||
      (expected && (owner !== expected.owner || origin !== expected.origin))
    )
      return "stale";
    await verifyDestination(value, signal, verify);
    if (signal.aborted || live(directory) !== initial) return "stale";
    return { owner, origin };
  } catch {
    return expected ? "stale" : "busy";
  }
}
