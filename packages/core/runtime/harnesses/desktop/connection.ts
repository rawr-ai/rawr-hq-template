import { createOwnerStop } from "../src/native-contract";

export type Refusal = "busy" | "incompatible" | "stale" | "startup" | "unavailable";
export type Destination = { readonly owner: string; readonly origin: string };
type Reply =
  | { readonly kind: "mount" | "withdrawn"; readonly owner: string }
  | ({ readonly kind: "owned" | "borrowed" | "verified" } & Destination)
  | { readonly kind: "refused"; readonly code: Refusal };

export interface MenuBinding {
  readonly signal: AbortSignal;
  attach(): Promise<void>;
  detach(): Promise<void>;
}

/** One private parent pipe per helper. EOF means the parent has detached or exited. */
export function appKitConnection(owner: string, signal?: AbortSignal) {
  const disconnected = new AbortController();
  const cancelled = new AbortController();
  const lifetime = AbortSignal.any([
    cancelled.signal,
    disconnected.signal,
    ...(signal ? [signal] : []),
  ]);
  const cancel = () => cancelled.abort();
  const disconnect = () => disconnected.abort();
  const detached = new Promise<void>((resolve) => {
    disconnected.signal.addEventListener("abort", () => resolve(), { once: true });
  });
  const ended = new Promise<void>((resolve) => {
    if (lifetime.aborted) resolve();
    else lifetime.addEventListener("abort", () => resolve(), { once: true });
  });
  let staged = false;
  let published = false;
  let refused = false;
  let complete: (() => void) | undefined;
  const acknowledgement = Buffer.from("mounted " + owner + "\n");
  let consumed = 0;
  function read(chunk: Buffer) {
    if (!complete || !acknowledgement.subarray(consumed, consumed + chunk.length).equals(chunk)) {
      cancel();
      return;
    }
    consumed += chunk.length;
    if (consumed === acknowledgement.length) {
      complete();
      complete = undefined;
    }
  }
  const send = async (frame: Reply) => {
    if (disconnected.signal.aborted || refused) return;
    if (frame.kind === "owned") published = true;
    if (frame.kind === "refused") refused = true;
    try {
      await Bun.write(Bun.stdout, JSON.stringify({ v: 1, ...frame }) + "\n");
    } catch {
      disconnect();
    }
  };
  process.on("SIGTERM", cancel);
  process.on("SIGINT", cancel);
  process.stdin.once("end", disconnect).once("close", disconnect).once("error", disconnect);
  process.stdin.on("data", read);
  process.stdin.resume();

  const binding: MenuBinding = {
    signal: lifetime,
    async attach() {
      lifetime.throwIfAborted();
      if (staged) throw new Error("The native menu is already bound.");
      staged = true;
      const received = new Promise<void>((resolve) => {
        complete = resolve;
      });
      const timer = setTimeout(cancel, 6_000);
      try {
        await send({ kind: "mount", owner });
        await Promise.race([received, ended]);
        lifetime.throwIfAborted();
      } finally {
        clearTimeout(timer);
      }
    },
    detach: createOwnerStop(async () => {
      if (!staged || disconnected.signal.aborted) return;
      await send(published ? { kind: "withdrawn", owner } : { kind: "refused", code: "startup" });
      await detached;
    }),
  };

  return {
    binding,
    ended,
    send,
    dispose() {
      process.removeListener("SIGTERM", cancel);
      process.removeListener("SIGINT", cancel);
      process.stdin.pause();
      process.stdin
        .off("data", read)
        .off("end", disconnect)
        .off("close", disconnect)
        .off("error", disconnect);
    },
  };
}
