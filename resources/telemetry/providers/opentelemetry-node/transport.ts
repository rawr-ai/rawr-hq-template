import { setTimeout as delay } from "node:timers/promises";
import type { ExportResponse, IExporterTransport } from "@opentelemetry/otlp-exporter-base";
import type { OpenTelemetryNodeOtlpHttpConfiguration } from "./enabled.js";

// The pinned HTTP delegate owns an uncancellable retry timer and does not abort
// sockets at shutdown. Give its native network delegate the same lease boundary
// for the first POST, retries, and sends requested by final metric collection.
export class ExportLifetime {
  private readonly controller = new AbortController();
  readonly signal: AbortSignal = this.controller.signal;
  deadline = Infinity;

  close() {
    this.controller.abort();
  }
}

const maxResponseBytes = 4 * 1024 * 1024;
const retryableStatus = new Set([429, 502, 503, 504]);
const retryableCode = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "EPIPE",
  "ETIMEDOUT",
  "EAI_AGAIN",
  "ENOTFOUND",
  "ENETUNREACH",
  "EHOSTUNREACH",
]);

function failure(): ExportResponse {
  return { status: "failure", error: new Error("OTLP export failed") };
}

function retryDelay(value: string | undefined, attempt: number): number {
  if (value !== undefined) {
    if (/^\d+$/.test(value)) return Number(value) * 1000;
    const when = Date.parse(value);
    if (Number.isFinite(when)) return Math.max(0, when - Date.now());
  }
  return Math.min(5000, 1000 * 1.5 ** attempt * (0.8 + Math.random() * 0.4));
}

export function makeTransport(
  config: OpenTelemetryNodeOtlpHttpConfiguration,
  lifetime: ExportLifetime
): IExporterTransport {
  const url = new URL(config.url);
  // Load HTTP on first use, after any native instrumentation has registered.
  const connect = () =>
    Promise.all([
      url.protocol === "http:" ? import("node:http") : import("node:https"),
      config.agentFactory(url.protocol),
    ]);
  let client: ReturnType<typeof connect> | undefined;
  let closed = false;

  async function post(
    data: Uint8Array,
    signal: AbortSignal,
    expires: number,
    attempt: number
  ): Promise<ExportResponse> {
    const [{ request }, agent] = await (client ??= connect());
    const headers = { "User-Agent": "Habitat-OTLP-Exporter", ...(await config.headers()) };
    if (closed || signal.aborted || performance.now() >= Math.min(expires, lifetime.deadline))
      return failure();
    return new Promise((resolve) => {
      const req = request(url, { method: "POST", agent, headers, signal }, (response) => {
        const status = response.statusCode ?? 0;
        const chunks: Buffer[] = [];
        let bytes = 0;
        response.on("error", () => resolve(failure()));
        response.on("data", (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > maxResponseBytes) {
            resolve(failure());
            response.destroy();
          } else if (status >= 200 && status < 300) chunks.push(chunk);
        });
        response.on("end", () => {
          if (status >= 200 && status < 300)
            resolve({ status: "success", data: Buffer.concat(chunks) });
          else if (retryableStatus.has(status))
            resolve({
              status: "retryable",
              retryInMillis: retryDelay(response.headers["retry-after"], attempt),
            });
          else resolve(failure());
        });
      });
      req.on("error", (error: NodeJS.ErrnoException) => {
        if (error.code && retryableCode.has(error.code))
          resolve({ status: "retryable", retryInMillis: retryDelay(undefined, attempt) });
        else resolve(failure());
      });
      req.end(data);
    });
  }
  return {
    async send(data, timeoutMillis) {
      if (closed || lifetime.signal.aborted || performance.now() >= lifetime.deadline)
        return failure();
      const expires = performance.now() + timeoutMillis;
      const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(timeoutMillis)]);
      try {
        for (let attempt = 0; attempt <= 5; attempt++) {
          const result = await post(data, signal, expires, attempt);
          if (result.status !== "retryable") return result;
          const wait = result.retryInMillis ?? 0;
          if (attempt === 5 || performance.now() + wait >= Math.min(expires, lifetime.deadline))
            break;
          await delay(wait, undefined, { signal });
        }
      } catch {
        // Neither a collector response nor an untrusted socket error is a diagnostic.
      }
      return failure();
    },
    shutdown() {
      closed = true;
      void client?.then(
        ([, agent]) => agent.destroy(),
        () => undefined
      );
    },
  };
}
