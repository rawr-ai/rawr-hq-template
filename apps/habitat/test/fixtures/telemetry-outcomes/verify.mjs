import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

const fixture = fileURLToPath(new URL("./process.mjs", import.meta.url));

async function receive(scenario, mode) {
  const records = { traces: [], logs: [], metrics: [], requests: [] };
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString();
    assert.ok(!body.includes("PRIVATE_"), "Leaked application marker");
    const packet = JSON.parse(body);
    const signal = req.url.split("/").at(-1);
    const key = signal === "traces" ? "Spans" : signal === "logs" ? "Logs" : "Metrics";
    const receivedAt = Date.now();
    records.requests.push({ signal, received: performance.now() });
    for (const group of packet["resource" + key]) {
      for (const scope of group["scope" + key]) {
        const items =
          scope[signal === "traces" ? "spans" : signal === "logs" ? "logRecords" : "metrics"];
        if (signal === "logs") {
          for (const log of items) records.logs.push({ log, receivedAt });
        } else records[signal].push(...items);
      }
    }
    if (mode !== "stalled") res.writeHead(200, { "Content-Type": "application/json" }).end("{}");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = "http://127.0.0.1:" + server.address().port;
  if (mode === "absent") await new Promise((resolve) => server.close(resolve));
  const started = performance.now();
  try {
    const child = spawn(
      process.execPath,
      ["--unhandled-rejections=strict", fixture, scenario, mode, addr],
      {
        env: {
          HOME: process.cwd(),
          PATH: process.env.PATH,
          NO_COLOR: "1",
          NODE_ENV: "test",
          LANG: "C",
        },
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 9500,
        killSignal: "SIGKILL",
      }
    );
    let out = "",
      err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    const [code, signal] = await once(child, "close");
    const elapsed = Math.round(performance.now() - started);
    assert.equal(signal, null, "natural exit required");
    if (mode === "stalled") {
      const stalled = records.requests.find(
        (r) => r.signal === (scenario === "handled" ? "traces" : "logs")
      );
      assert.ok(stalled, "the receiver must have read the expected signal");
      assert.ok(
        performance.now() - stalled.received < 3000,
        "natural exit must precede the 5s exporter timeout"
      );
    }
    if (err || !out.trim())
      throw new Error(
        `${scenario} / ${mode} child failed with exit ${code}. ${err.slice(0, 1800)}`
      );
    const report = JSON.parse(out.trim());
    return { report, code, elapsed, ...records };
  } finally {
    if (server.listening) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  }
}

const failure = { fail: true, defect: false, interrupt: false };
const success = { success: 0 };
const value = { success: 1 };
const cases = {
  // service exit, command exit, presentation, service span, execution span
  success: [success, success, 0, 0, 0],
  value: [value, value, 1, 0, 0],
  handled: [failure, value, 1, 2, 0],
  propagated: [failure, failure, undefined, 2, 2],
  defect: [{ fail: false, defect: true, interrupt: false }, failure, undefined, 2, 2],
  interrupt: [{ fail: false, defect: false, interrupt: true }, failure, undefined, 0, 2],
};

function ancestry(spans, spanId, traceId, names) {
  assert.match(traceId, /^[0-9a-f]{32}$/u);
  for (const name of names) {
    assert.match(spanId, /^[0-9a-f]{16}$/u);
    const hits = spans.filter((s) => s.spanId === spanId && s.traceId === traceId);
    assert.equal(hits.length, 1);
    assert.equal(hits[0].name, name);
    spanId = hits[0].parentSpanId;
  }
  assert.ok(!spanId);
}

function checkCommand({ report, code, traces }, scenario, mode) {
  const [service, command, present, child, root] = cases[scenario];
  assert.deepEqual(report.service, service);
  assert.deepEqual(report.command, command);
  assert.equal(report.rejected, present === undefined);
  assert.equal(report.presentation, present);
  assert.equal(code, present ?? 1);
  if (mode !== "healthy" && mode !== "stalled") return;
  const [operation] = traces.filter((s) => s.name === "service.operation");
  const [execution] = traces.filter((s) => s.name === "runtime.execution");
  assert.equal(traces.length, 4);
  assert.equal(operation.status.code, child);
  assert.equal(execution.status.code, root);
  ancestry(traces, operation.spanId, operation.traceId, [
    "service.operation",
    "handler",
    "call_procedure",
    "runtime.execution",
  ]);
}

// Match identities and every outcome flag before totals. Preserve duplicate keys in the comparison.
function multiset(rows) {
  return rows.map((row) => JSON.stringify(row)).sort();
}
function checkHost({ report, code, traces, logs }, mode) {
  assert.equal(code, 0);
  const { runs } = report;
  assert.deepEqual(
    runs.map((r) => r.observer),
    ["healthy", "throw", "reject", "pending", "off", "absent"]
  );
  assert.ok(runs.every((r) => r.finishes === 5));
  if (mode === "stalled") assert.equal(logs.length, 5);
  if (mode !== "healthy") return;
  const roots = traces.filter((s) => s.name === "runtime.execution");
  assert.equal(roots.length, runs.length);
  assert.equal(new Set(roots.map((r) => r.traceId)).size, roots.length);
  assert.deepEqual(
    multiset(roots.map((r) => [r.traceId, r.spanId])),
    multiset(runs.map((run) => run.root))
  );
  assert.ok(roots.every((r) => r.status.code === 0));
  // The handler observes its own identity before any call settles. Its native parent
  // must be the call that emitted the terminal log, even for overlapping siblings.
  const calls = new Map();
  for (const run of runs) {
    assert.equal(run.handlers.length, 5);
    const siblings = new Set();
    for (const [event, traceId, spanId] of run.handlers) {
      assert.equal(traceId, run.root[0]);
      ancestry(traces, spanId, traceId, ["handler", "call_procedure", "runtime.execution"]);
      const handler = traces.find((s) => s.traceId === traceId && s.spanId === spanId);
      assert.ok(!calls.has(event));
      calls.set(event, [traceId, handler.parentSpanId]);
      siblings.add(handler.parentSpanId);
    }
    assert.equal(siblings.size, 5);
  }
  const [healthy] = runs;
  const expected = healthy.local.map((row) =>
    Object.entries(row)
      .map(([k, v]) => ["attempt." + k, v])
      .sort()
  );
  function verifyLog({ log, receivedAt }) {
    assert.equal(log.eventName, "probe.terminal");
    assert.deepEqual(log.body, {});
    const attrs = log.attributes
      .map(({ key, value }) => [key, value.boolValue ?? value.intValue])
      .sort();
    const event = attrs.find(([key]) => key === "attempt.event")[1];
    assert.deepEqual([log.traceId, log.spanId], calls.get(event));
    assert.ok(attrs.find(([key]) => key === "attempt.source_ms")[1] <= receivedAt);
    return attrs;
  }
  const actual = logs.map(verifyLog);
  const match = (rows) => assert.deepEqual(multiset(rows), multiset(expected));
  match(actual);
  // Same-size wrong answers must fail even when all other records were delivered.
  const copy = structuredClone(actual);
  copy[1] = copy[0];
  assert.throws(() => match(copy), assert.AssertionError);
  const flipped = structuredClone(actual);
  const flag = flipped[0].find(([k]) => k === "attempt.returned");
  flag[1] = !flag[1];
  assert.throws(() => match(flipped), assert.AssertionError);
  const mixed = structuredClone(actual);
  const [left, right] = mixed.slice(0, 2).map((row) => row.find(([k]) => k === "attempt.early"));
  [left[1], right[1]] = [right[1], left[1]];
  assert.throws(() => match(mixed), assert.AssertionError);
  const [a, b] = structuredClone(logs).filter(({ log }) =>
    log.attributes.some(({ key, value }) => key === "attempt.returned" && value.boolValue)
  );
  [a.log.spanId, b.log.spanId] = [b.log.spanId, a.log.spanId];
  assert.throws(() => verifyLog(a), assert.AssertionError);
  assert.throws(() => verifyLog(b), assert.AssertionError);
}

const results = [];
async function run(scenario, mode = "healthy") {
  const result = await receive(scenario, mode);
  const { report, elapsed, traces, logs, requests } = result;
  const host = scenario === "direct" || scenario === "evlog";
  if (host) checkHost(result, mode);
  else checkCommand(result, scenario, mode);
  assert.ok(report.shutDownMs < (mode === "stalled" ? 1300 : 3500));
  const { callbacks } = report;
  if (mode === "disabled" || mode === "absent") assert.equal(requests.length, 0);
  assert.equal(report.availability, mode === "disabled" ? "disabled" : "available");
  if (mode === "absent") {
    // An unavailable receiver still has a live exporter. Disabled telemetry has none.
    assert.ok(callbacks.traces.failureItems > 0);
    if (host) assert.equal(callbacks.logs.failureItems, 5);
  }
  for (const [signal, rows] of [
    ["traces", traces],
    ["logs", logs],
  ]) {
    const { successItems, failureItems } = callbacks[signal];
    assert.equal(successItems, mode === "healthy" ? rows.length : 0);
    if (mode === "healthy" || mode === "disabled") assert.equal(failureItems, 0);
  }
  results.push({
    scenario,
    mode,
    code: result.code,
    elapsed,
    stopMs: report.shutDownMs,
    spans: traces.length,
    logs: logs.length,
    callbacks,
  });
}

const candidates = process.argv.includes("--compare-evlog") ? ["direct", "evlog"] : ["direct"];
for (const candidate of candidates) await run(candidate);
for (const scenario of Object.keys(cases)) await run(scenario);
for (const mode of ["absent", "disabled", "stalled"]) {
  for (const scenario of [...candidates, "handled"]) await run(scenario, mode);
}
console.log(JSON.stringify(results));
