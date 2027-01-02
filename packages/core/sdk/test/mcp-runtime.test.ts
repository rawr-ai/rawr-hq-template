import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Schema } from "effect";
import { McpProtocol, McpSchema } from "effect/ai";
import { expect, test } from "vitest";

const fixture = fileURLToPath(new URL("./fixtures/mcp-runtime.ts", import.meta.url));

test("isolates verified MCP callers across shared sessions, selection and shutdown", async () => {
  await promisify(execFile)("bun", [fixture], { timeout: 12_000 });
}, 15_000);

test("keeps attached MCP callers isolated and joins each interrupted service before releasing its slot", async () => {
  await promisify(execFile)("bun", [fixture, "--attached"], { timeout: 12_000 });
}, 15_000);

test("closes MCP stdio once, rejects stop, and releases the provider when stdout fails", async () => {
  await promisify(execFile)("bun", [fixture, "fixture-local", "stdout-failure"], {
    timeout: 12_000,
  });
}, 15_000);

test("serves the same selected MCP plugin over stdio and releases the process on EOF", async () => {
  const localActor = "fixture-local";
  const child = spawn("bun", [fixture, localActor], {
    stdio: "pipe",
    timeout: 12_000,
    killSignal: "SIGKILL",
  });
  const completed = once(child, "close").then(
    ([code, signal]) => ({ code, signal }),
    (error: unknown) => ({ error })
  );
  const stdout = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const lines = stdout[Symbol.asyncIterator]();
  const holdEntered = Promise.withResolvers<void>();
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk;
    if (stderr.includes("MCP fixture held service entered")) holdEntered.resolve();
  });
  // Write callbacks report their errors. Handle the corresponding stream event as well.
  child.stdin.on("error", () => undefined);

  const metadata = {
    "io.modelcontextprotocol/protocolVersion": McpProtocol.v2026_07_28.protocolVersion,
    "io.modelcontextprotocol/clientInfo": { name: "fixture-stdio-client", version: "1" },
    "io.modelcontextprotocol/clientCapabilities": {},
  };
  const decodeResponse = Schema.decodeUnknownSync(Schema.fromJsonString(McpSchema.JsonRpcResponse));
  const decodeToolResult = Schema.decodeUnknownSync(McpSchema.CallToolResult);

  async function send(
    id: number | "9007199254740993" | "1.00000000000000001",
    method: string,
    params: Readonly<Record<string, unknown>>
  ) {
    // Preserve the raw token. JSON.parse rounds the long fraction to the valid integer 1.
    const methodJson = JSON.stringify(method);
    const paramsJson = JSON.stringify({ ...params, _meta: metadata });
    const request = `{"jsonrpc":"2.0","id":${id},"method":${methodJson},"params":${paramsJson}}`;
    await new Promise<void>((resolve, reject) => {
      child.stdin.write(`${request}\n`, (error) => (error ? reject(error) : resolve()));
    });
  }

  async function readResponse(method: string) {
    const line = await lines.next();
    if (line.done) throw new Error(`Stdio closed before ${method} returned. ${stderr}`);
    return decodeResponse(line.value);
  }

  async function exchange(
    id: number,
    method: string,
    params: Readonly<Record<string, unknown>> = {}
  ) {
    await send(id, method, params);
    const reply = await readResponse(method);
    expect(reply.id).toBe(id);
    if ("error" in reply) throw new Error(`MCP ${method} failed with code ${reply.error.code}.`);
    return reply.result;
  }

  try {
    for (const id of [1.5, "9007199254740993", "1.00000000000000001"] as const) {
      await send(id, "tools/list", {});
      expect(await readResponse("tools/list"), `response to raw request id ${id}`).toMatchObject({
        id: null,
        error: { code: -32600 },
      });
    }
    const listing = Schema.decodeUnknownSync(McpSchema.ListToolsResult)(
      await exchange(49, "tools/list")
    );
    expect(listing.tools.map(({ name }) => name)).toEqual(["inspect"]);
    const invalid = decodeToolResult(
      await exchange(2, "tools/call", { name: "inspect", arguments: { mode: 42 } })
    );
    expect(invalid.isError).toBe(true);
    expect(invalid._meta?.["website.effect/toolError"]).toEqual({ kind: "invalidInput" });

    const result = decodeToolResult(
      await exchange(3, "tools/call", {
        name: "inspect",
        arguments: { mode: "read", actor: "untrusted-protocol-argument" },
      })
    );
    expect(result.structuredContent).toEqual({
      actor: localActor,
      providerValue: "fixture-provider-value",
    });
    expect(result.isError).not.toBe(true);

    const failure = decodeToolResult(
      await exchange(4, "tools/call", { name: "inspect", arguments: { mode: "fail" } })
    );
    expect(failure.isError).toBe(true);
    expect(failure._meta?.["website.effect/toolError"]).toEqual({ kind: "failure" });
    const [detail] = failure.content;
    if (detail?.type !== "text") throw new Error("Expected the declared failure as text.");
    expect(JSON.parse(detail.text)).toEqual({ code: "MISSING", message: "No fixture record" });

    await send(5, "tools/call", { name: "inspect", arguments: { mode: "hold" } });
    await Promise.race([
      holdEntered.promise,
      completed.then(() => {
        throw new Error(`Stdio exited before the held call entered the service. ${stderr}`);
      }),
    ]);
    child.stdin.end();
    expect(await completed, stderr).toEqual({ code: 0, signal: null });
    expect((await lines.next()).done).toBe(true);
    for (const diagnostic of [
      "MCP fixture provider acquired",
      "MCP fixture registrations acquired",
      "MCP fixture tool called",
      "MCP fixture service called",
      "MCP fixture provider released",
    ]) {
      expect(stderr).toContain(diagnostic);
    }
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await completed;
    stdout.close();
  }
}, 15_000);
