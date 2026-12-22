import { fork } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inspect } from "node:util";

const markers = [
  "PROBE_EXCEPTION_MESSAGE",
  "PROBE_EXCEPTION_TYPE",
  "PROBE_EXCEPTION_STACK",
  "PROBE_ATTRIBUTE",
  "PROBE_EVENT_ATTRIBUTE",
  "PROBE_LINK_ATTRIBUTE",
  "PROBE_STATUS_MESSAGE",
  "PROBE_LOG_BODY",
  "PROBE_LOG_ATTRIBUTE",
  "PROBE_LOG_EXCEPTION",
  "PROBE_TECHNICAL_BODY",
  "PROBE_TECHNICAL_ATTRIBUTE",
  "PROBE_METRIC_ATTRIBUTE",
];
const collector = "PROBE_COLLECTOR_DETAIL";
const partial = "PROBE_PARTIAL";
const malformed = "PROBE_BAD_JSON";
const late = "PROBE_POST_CLOSE";
const control = "PROBE_DIAGNOSTIC_CONTROL";
const qualificationId = "d1892dcc-16b4-470f-9f40-73ec4785f417";
const modes = [
  "healthy",
  "disabled",
  "unreachable",
  "stalled",
  "rejected",
  "retrying",
  "recovered",
  "response",
];
function limits(mode) {
  if (mode === "stalled" || mode === "retrying") return { export: 1500, release: 300 };
  if (mode === "recovered") return { export: 2500, release: 3500 };
  return { export: 400, release: 1500 };
}
class ProofFailure extends Error {}
function check(ok, reason) {
  if (!ok) throw new ProofFailure(reason);
}
function scan(value) {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return [...markers, collector, partial, malformed, late].filter((marker) =>
    text.includes(marker)
  );
}
function array(value) {
  check(Array.isArray(value), "Malformed OTLP array.");
  return value;
}
function attr(record, key, value) {
  return array(record.attributes).some(
    (entry) => entry.key === key && entry.value?.stringValue === value
  );
}
function attributes(record) {
  for (const entry of array(record?.attributes))
    check(
      typeof entry?.key === "string" && entry?.value && typeof entry.value === "object",
      "Malformed OTLP attribute."
    );
}

async function installedImports(reference) {
  const consumer = createRequire(join(process.cwd(), "package.json"));
  // An ordinary Bun consumer installs only the CLI. Its SDK may be nested.
  const modules = realpathSync(join(process.cwd(), "node_modules"));
  const cliManifest = realpathSync(consumer.resolve("@habitat-ai/cli/package.json"));
  const manifest = realpathSync(createRequire(cliManifest).resolve("@habitat-ai/sdk/package.json"));
  const direct = join(modules, "@habitat-ai/sdk/package.json");
  check(
    [cliManifest, manifest].every((path) => path.startsWith(modules + sep)) &&
      (!existsSync(direct) || realpathSync(direct) === manifest),
    "Expected one installed SDK selected by the consumer's CLI."
  );
  const cli = JSON.parse(readFileSync(cliManifest, "utf8"));
  const { name, dependencies, version } = JSON.parse(readFileSync(manifest, "utf8"));
  check(
    cli.name === "@habitat-ai/cli" &&
      name === "@habitat-ai/sdk" &&
      typeof version === "string" &&
      cli.version === version &&
      cli.dependencies?.[name] === version,
    "Installed CLI and SDK do not form an exact pair."
  );
  check(!reference || version === "0.15.0", "Raw reference must be the published 0.15.0 pair.");
  const sdk = createRequire(manifest);
  const load = (specifier) => {
    check(
      specifier.startsWith("@habitat-ai/sdk/") || Object.hasOwn(dependencies, specifier),
      "Undeclared native dependency."
    );
    return import(pathToFileURL(sdk.resolve(specifier)).href);
  };
  return Promise.all([
    load("@habitat-ai/sdk/app"),
    load("@habitat-ai/sdk/plugins/agent"),
    load("@habitat-ai/sdk/plugins/agent/effect"),
    load("@habitat-ai/sdk/plugins/agent/schema"),
    load("@habitat-ai/sdk/runtime/profiles"),
    load("@habitat-ai/sdk/runtime/resources"),
    load("@habitat-ai/sdk/telemetry"),
    load("effect"),
    load("@opentelemetry/api"),
    load("@opentelemetry/api-logs"),
    load("@orpc/server"),
  ]);
}

async function consumer(mode, endpoint, reference) {
  check(
    modes.includes(mode) && /^http:\/\/127\.0\.0\.1:\d+$/u.test(endpoint),
    "Invalid fixture endpoint."
  );
  phase = "imports";
  const [
    { defineApp, defineEntrypoint, defineProcessCatalog, startApp },
    { defineAgentToolPlugin },
    { defineTool },
    { toolSchema },
    { defineRuntimeProfile, providerSelection },
    { requireResource },
    { defineOpenTelemetryNodeRuntimeProvider, TelemetryRuntimeResource },
    { Effect },
    { trace, diag, DiagLogLevel, metrics },
    { logs },
    { createRouterClient, os },
  ] = await installedImports(reference);
  phase = "configuration";
  const enabled = mode !== "disabled";
  const timeouts = limits(mode);
  const processIdentity = {
    serviceName: "qualification",
    processRole: "agent",
    processInstanceId: "probe",
  };
  const exporter = (signal) => ({
    url: `${endpoint}/v1/${signal}`,
    headers: {},
    timeoutMilliseconds: timeouts.export,
  });
  const config = enabled
    ? {
        enabled,
        processIdentity,
        defaultAttributes: { "qualification.id": qualificationId },
        exportedAttributePaths: [
          "qualification.id",
          "operation.outcome",
          "rpc.method",
          "operation.acquire_ms",
          "test.value",
        ],
        ...(reference
          ? {}
          : {
              exportedNames: [
                "qualification",
                "service.operation",
                "probe.lookup",
                "probe.event",
                "probe.log",
                "probe.technical",
                "probe.calls",
              ],
              exportedAttributeValues: {
                "operation.outcome": ["refused", "completed"],
                "rpc.method": ["probe.execute"],
              },
            }),
        traces: exporter("traces"),
        metrics: exporter("metrics"),
        logs: exporter("logs"),
        metricExportIntervalMilliseconds: 60_000,
        constructionCleanupTimeoutMilliseconds: 500,
      }
    : { enabled, processIdentity };
  const vendorDiagnostics = [];
  let diagnosticBytes = 0;
  let overflow = false;
  const capture = (...args) => {
    if (overflow) return;
    // Inspect full values with cycle detection. Fail outside the logger so
    // a swallowed diagnostic error cannot make the proof pass.
    try {
      const record = args.map((arg) =>
        typeof arg === "string"
          ? arg
          : inspect(arg, {
              depth: null,
              maxArrayLength: null,
              maxStringLength: null,
              customInspect: false,
            })
      );
      diagnosticBytes += Buffer.byteLength(JSON.stringify(record));
      overflow =
        vendorDiagnostics.length >= 256 ||
        diagnosticBytes > 1_048_576 ||
        record.some((text) => text.includes("Inspection interrupted prematurely"));
      if (!overflow) vendorDiagnostics.push(record);
    } catch {
      overflow = true;
    }
  };
  diag.setLogger(
    { error: capture, warn: capture, info: capture, debug: capture, verbose: capture },
    DiagLogLevel.DEBUG
  );
  diag.warn(control);
  let deadlineCalls = 0;
  let telemetry;
  let retained;
  let tool;
  const evidence = {};
  let caught;
  const nativeError = Object.assign(new Error("PROBE_EXCEPTION_MESSAGE"), {
    code: "PROBE_EXCEPTION_TYPE",
    stack: "Error: PROBE_EXCEPTION_STACK",
  });
  const intact = (error) =>
    error === nativeError &&
    error.message === "PROBE_EXCEPTION_MESSAGE" &&
    error.code === "PROBE_EXCEPTION_TYPE" &&
    error.stack === "Error: PROBE_EXCEPTION_STACK";
  const demand = requireResource({ resource: TelemetryRuntimeResource, reason: "qualification" });
  const provider = defineOpenTelemetryNodeRuntimeProvider({
    releaseDeadline: () => {
      deadlineCalls += 1;
      return { deadlineMonotonicMilliseconds: performance.now() + timeouts.release };
    },
  });
  async function execute(fail) {
    const tracer = trace.getTracer("qualification");
    const logger = logs.getLogger("qualification");
    const counter = metrics.getMeter("qualification").createCounter("probe.calls");
    const root = trace.getActiveSpan();
    const client = createRouterClient({
      execute: os.handler(async () => {
        if (!fail) {
          trace.getActiveSpan()?.setStatus({ code: 1 });
          return tracer.startActiveSpan("service.operation", (span) => {
            span.setAttribute("operation.acquire_ms", 89);
            tracer.startSpan("probe.lookup").end();
            span.end();
            return "caller-success";
          });
        }
        return tracer.startActiveSpan("service.operation", async (span) => {
          try {
            evidence.service = span.spanContext();
            span.setAttribute("rpc.method", "probe.execute");
            span.setAttribute("test.value", "PROBE_ATTRIBUTE");
            span.setStatus({ code: 2, message: "PROBE_STATUS_MESSAGE" });
            span.recordException(nativeError);
            span.addEvent("probe.event", { "test.value": "PROBE_EVENT_ATTRIBUTE" });
            span.addLink({
              context: span.spanContext(),
              attributes: { "test.value": "PROBE_LINK_ATTRIBUTE" },
            });
            logger.emit({
              eventName: "probe.log",
              severityNumber: 17,
              body: { inner: ["PROBE_LOG_BODY"] },
              attributes: {
                "test.value": "PROBE_LOG_ATTRIBUTE",
                "exception.message": "PROBE_LOG_EXCEPTION",
              },
            });
            await Effect.runPromise(
              telemetry.emitTechnicalLog({
                eventName: "probe.technical",
                severity: "error",
                message: "PROBE_TECHNICAL_BODY",
                attributes: { "test.value": "PROBE_TECHNICAL_ATTRIBUTE" },
              })
            );
            throw nativeError;
          } finally {
            span.end();
          }
        });
      }),
    });
    if (fail) {
      evidence.errorRoot = root?.spanContext();
      try {
        await client.execute();
      } catch (error) {
        caught = error;
        evidence.original = intact(error);
      }
      root?.setAttribute("operation.outcome", "refused");
      counter.add(1, { "test.value": "PROBE_METRIC_ATTRIBUTE" });
      retained = { tracer, logger, counter };
      return "caller-error";
    }
    evidence.successRoot = root?.spanContext();
    const result = await client.execute();
    root?.setAttribute("operation.outcome", "completed");
    return result;
  }
  const authoredTool = defineTool({
    id: "bind",
    description: "Exercise installed telemetry",
    input: toolSchema.object({ outcome: toolSchema.string() }),
    effect: function* (context) {
      telemetry = context.resources.get(demand);
      return yield* Effect.promise(() => execute(context.input.outcome === "error"));
    },
  });
  const plugin = defineAgentToolPlugin.factory()({
    capability: "probe",
    services: {},
    resourceRequirements: [demand],
    tools: [authoredTool],
  })();
  const app = defineApp({ id: "qualification", plugins: [plugin] });
  const profile = defineRuntimeProfile({
    id: "test",
    configSources: [{ kind: "test" }],
    providers: [
      providerSelection({
        resource: TelemetryRuntimeResource,
        provider,
        config: { kind: "runtime.config", key: "telemetry" },
      }),
    ],
    harnesses: ["qualification.host"],
  });
  const selected = defineProcessCatalog({ main: { id: "main", roles: ["agent"] } }).main;
  const entrypoint = defineEntrypoint({
    id: "qualification",
    app,
    profile,
    process: selected,
    identity: {
      app: app.id,
      process: selected.id,
      entrypoint: "qualification",
      deployment: "test",
      source: "qualification",
    },
  });
  const harness = {
    id: "qualification.host",
    roles: ["agent"],
    surfaces: ["agent/tools"],
    async mount(input) {
      tool = input.mountReadyPayloads[0].payload[0];
      return {
        stop: async () => {},
        readiness: async () => ({
          launchIdentity: input.launchIdentity,
          harnessId: "qualification.host",
          kind: "readiness",
          status: "passing",
          findings: [],
        }),
      };
    },
  };
  let pendingFlush;
  phase = "startup";
  const runtime = await startApp(entrypoint, {
    sources: { appRoot: process.cwd(), test: { telemetry: config } },
    integrations: [{ surface: "agent/tools", harness }],
    finalization: { policy: "waitForNativeStop", deadlineMs: 2500 },
  });
  try {
    phase = "invocation";
    evidence.errorResult = await tool.invoke({ outcome: "error" });
    evidence.successResult = await tool.invoke({ outcome: "success" });
    evidence.availability = telemetry.availability;
    if (mode === "retrying") {
      // The retry must already be pending when release starts. An immediate
      // shutdown would simply reject a retry longer than its remaining time.
      const received = once(process, "message");
      pendingFlush = Effect.runPromise(
        telemetry.flush({ deadlineMonotonicMilliseconds: performance.now() + timeouts.export })
      );
      check((await received)[0] === "retry", "No retry response received.");
      await delay(40);
    }
  } finally {
    phase = "release";
    evidence.releaseStartedAt = Date.now();
    evidence.releaseStartNs = process.hrtime.bigint().toString();
    const first = runtime.stop();
    const concurrent = runtime.stop();
    evidence.shared = first === concurrent;
    await Promise.all([first, concurrent]);
    await runtime.stop();
    evidence.releaseEndNs = process.hrtime.bigint().toString();
    evidence.releaseCompletedAt = Date.now();
    evidence.deadlineCalls = deadlineCalls;
    evidence.finalization = runtime.finalization().state;
  }
  // Establish the transport cutoff before trying retained handles after stop.
  phase = "post-close";
  const acknowledged = once(process, "message");
  process.send({ kind: "closed" });
  check((await acknowledged)[0] === "continue", "Invalid cutoff acknowledgement.");
  await pendingFlush;
  retained.tracer.startSpan("service.operation", { attributes: { "test.value": late } }).end();
  retained.logger.emit({ eventName: "probe.log", body: late });
  retained.counter.add(1, { "test.value": late });
  await Effect.runPromise(
    telemetry.emitTechnicalLog({
      eventName: "probe.technical",
      severity: "info",
      message: late,
      attributes: {},
    })
  );
  evidence.release = await Effect.runPromise(
    telemetry.flush({ deadlineMonotonicMilliseconds: performance.now() + timeouts.release })
  );
  await delay(150);
  evidence.originalAfterRelease = intact(caught);
  evidence.accounting = await Effect.runPromise(telemetry.readExportCallbackAccounting());
  evidence.neutralDiagnostics = await Effect.runPromise(telemetry.readDiagnostics());
  diag.warn(control);
  check(!overflow, "Vendor diagnostics were incomplete or exceeded the bound.");
  evidence.vendorDiagnostics = vendorDiagnostics;
  process.send({ kind: "result", evidence }, () => process.disconnect());
}

const signals = {
  "/v1/traces": ["resourceSpans", "scopeSpans", "spans"],
  "/v1/logs": ["resourceLogs", "scopeLogs", "logRecords"],
  "/v1/metrics": ["resourceMetrics", "scopeMetrics", "metrics"],
};
function decode(path, body) {
  const [resourceKey, scopeKey, recordKey] = signals[path];
  const records = [];
  for (const resource of array(body?.[resourceKey])) {
    attributes(resource.resource);
    check(
      attr(resource.resource, "qualification.id", qualificationId) &&
        attr(resource.resource, "service.name", "qualification") &&
        attr(resource.resource, "service.instance.id", "probe") &&
        attr(resource.resource, "habitat.process.role", "agent"),
      "Exported process identity was lost."
    );
    for (const group of array(resource[scopeKey])) {
      check(typeof group?.scope?.name === "string", "Malformed OTLP scope.");
      for (const record of array(group[recordKey])) {
        if (path === "/v1/traces") {
          attributes(record);
          check(
            typeof record.name === "string" &&
              /^[a-f0-9]{32}$/u.test(record.traceId) &&
              /^[a-f0-9]{16}$/u.test(record.spanId) &&
              /^\d+$/u.test(record.startTimeUnixNano) &&
              /^\d+$/u.test(record.endTimeUnixNano) &&
              Number.isInteger(record.status?.code),
            "Malformed OTLP span."
          );
          for (const event of array(record.events)) {
            attributes(event);
            check(typeof event.name === "string", "Malformed OTLP event.");
          }
          for (const link of array(record.links)) attributes(link);
        } else if (path === "/v1/logs") {
          attributes(record);
          check(
            Number.isInteger(record.severityNumber) && /^\d+$/u.test(record.timeUnixNano),
            "Malformed OTLP log."
          );
        } else {
          check(typeof record.name === "string", "Malformed OTLP metric.");
          for (const point of array(record.sum?.dataPoints)) attributes(point);
        }
        records.push({ scope: group.scope.name, record });
      }
    }
  }
  return records;
}
// Verify exact locations on the released positive control. A marker found
// anywhere else in the batch cannot stand in for its intended carrier.
function checkRawCarriers(service, logs, counters) {
  const attribute = (record, key) => record?.attributes.find((field) => field.key === key)?.value;
  const exception = service.events.find((event) => event.name === "exception");
  const event = service.events.find((event) => event.name === "probe.event");
  const log = logs.find(({ record }) => record.eventName === "probe.log")?.record;
  const technical = logs.find(({ record }) => record.eventName === "probe.technical")?.record;
  const carriers = {
    PROBE_EXCEPTION_TYPE: attribute(exception, "exception.type"),
    PROBE_EXCEPTION_MESSAGE: attribute(exception, "exception.message"),
    PROBE_EXCEPTION_STACK: attribute(exception, "exception.stacktrace"),
    PROBE_STATUS_MESSAGE: service.status.message,
    PROBE_ATTRIBUTE: attribute(service, "test.value"),
    PROBE_EVENT_ATTRIBUTE: attribute(event, "test.value"),
    PROBE_LINK_ATTRIBUTE: attribute(service.links[0], "test.value"),
    PROBE_LOG_ATTRIBUTE: attribute(log, "test.value"),
    PROBE_LOG_EXCEPTION: attribute(log, "exception.message"),
    PROBE_LOG_BODY: log?.body,
    PROBE_TECHNICAL_ATTRIBUTE: attribute(technical, "test.value"),
    PROBE_TECHNICAL_BODY: technical?.body,
    PROBE_METRIC_ATTRIBUTE: attribute(counters[0]?.record.sum.dataPoints[0], "test.value"),
  };
  for (const marker of markers) {
    check(
      carriers[marker] !== undefined && scan(carriers[marker]).includes(marker),
      "Reference missed a specific OTLP carrier."
    );
  }
}
function checkHealthy(requests, reference, evidence) {
  const bySignal = (signal) =>
    requests.filter((request) => request.path === signal).flatMap((request) => request.records);
  const scopedSpans = bySignal("/v1/traces");
  const spans = scopedSpans.map(({ record }) => record);
  check(new Set(spans.map((span) => span.spanId)).size === spans.length, "Duplicate native span.");
  const find = (id) => spans.find((span) => span.spanId === id);
  const service = find(evidence.service?.spanId);
  const handler = find(service?.parentSpanId);
  const call = find(handler?.parentSpanId);
  const root = find(call?.parentSpanId);
  check(
    service?.name === "service.operation" &&
      handler?.name === "handler" &&
      call?.name === "call_procedure" &&
      root?.name === "runtime.execution" &&
      root.spanId === evidence.errorRoot?.spanId,
    "Failed native ancestry did not connect to actual execution."
  );
  check(
    !root.parentSpanId && root.status.code !== 2,
    "Handled refusal changed the native execution root."
  );
  check(
    [service, handler, call, root].every((span) => span.traceId === evidence.errorRoot.traceId) &&
      service.traceId === evidence.service.traceId,
    "Failed ancestry crossed traces."
  );
  const inScope = (span, name) =>
    scopedSpans.some(({ scope, record }) => scope === name && record === span);
  check(
    inScope(service, "qualification") &&
      inScope(root, "habitat.runtime") &&
      [handler, call].every((span) => inScope(span, "@orpc/opentelemetry")),
    "Selected instrumentation scopes were lost."
  );
  check(
    attr(service, "rpc.method", "probe.execute") && attr(root, "operation.outcome", "refused"),
    "Selected error attributes were lost."
  );
  for (const span of [handler, call, service]) {
    const exceptions = span.events.filter((event) => event.name === "exception");
    check(
      span.status.code === 2 && exceptions.length > 0,
      "Error status or exception event was lost."
    );
    if (!reference) {
      check(
        !Object.hasOwn(span.status, "message") && attr(span, "error.type", "_OTHER"),
        "Unsafe error status or type."
      );
      check(
        exceptions.every(
          (event) => event.attributes.length === 1 && attr(event, "exception.type", "unknown")
        ),
        "Unsafe exception event."
      );
    }
  }
  check(
    service.events.some((event) => event.name === "probe.event") &&
      service.links.some(
        (link) => link.traceId === service.traceId && link.spanId === service.spanId
      ),
    "Selected event or link was lost."
  );
  const success = find(evidence.successRoot?.spanId);
  const successCall = spans.find(
    (span) => span.parentSpanId === success?.spanId && span.name === "call_procedure"
  );
  const successHandler = spans.find(
    (span) => span.parentSpanId === successCall?.spanId && span.name === "handler"
  );
  check(
    success?.name === "runtime.execution" &&
      !success.parentSpanId &&
      success.status.code !== 2 &&
      inScope(success, "habitat.runtime") &&
      attr(success, "operation.outcome", "completed") &&
      successCall &&
      successCall.status.code !== 2 &&
      successHandler?.status.code === 1 &&
      [successCall, successHandler].every((span) => inScope(span, "@orpc/opentelemetry")) &&
      [success, successCall, successHandler].every(
        (span) => span.traceId === evidence.successRoot.traceId
      ) &&
      success.traceId !== root.traceId,
    "Success ancestry or outcome was lost."
  );
  const selected = spans.find(
    (span) => span.parentSpanId === successHandler.spanId && span.name === "service.operation"
  );
  const lookup = spans.find((span) => span.name === "probe.lookup");
  const duration = selected?.attributes.find(
    (entry) => entry.key === "operation.acquire_ms"
  )?.value;
  check(
    selected &&
      selected.traceId === success.traceId &&
      lookup?.parentSpanId === selected.spanId &&
      lookup.traceId === success.traceId &&
      inScope(lookup, "qualification") &&
      (duration?.intValue === 89 || duration?.intValue === "89") &&
      !service.attributes.some((entry) => entry.key === "operation.acquire_ms") &&
      !spans.some((span) => span.name === "probe.lookup" && span.traceId === root.traceId),
    "Named child or integer timing was lost or attributed to a refused operation."
  );
  const logs = bySignal("/v1/logs");
  for (const [scope, name] of [
    ["qualification", "probe.log"],
    ["@habitat-ai/sdk/telemetry", "probe.technical"],
  ]) {
    const log = logs.find(
      (entry) => entry.scope === scope && entry.record.eventName === name
    )?.record;
    check(
      log?.severityNumber === 17 &&
        log.traceId === service.traceId &&
        log.spanId === service.spanId,
      "Selected correlated error log was lost."
    );
    // The native JSON serializer encodes a missing body as an empty AnyValue.
    if (!reference)
      check(
        JSON.stringify(log.body) === "{}" && attr(log, "error.type", "_OTHER"),
        "Exported error log retained body or lost safe error type."
      );
  }
  const counters = bySignal("/v1/metrics").filter(
    ({ scope, record }) => scope === "qualification" && record.name === "probe.calls"
  );
  if (reference) checkRawCarriers(service, logs, counters);
  check(
    counters.some(
      ({ record }) =>
        record.sum.isMonotonic &&
        record.sum.dataPoints.some((point) => point.asDouble === 1 || point.asInt === "1")
    ),
    "Selected metric point was lost."
  );
}

function checkDelivery(mode, result, requests) {
  const { release, accounting, neutralDiagnostics } = result;
  const expired = mode === "stalled" || mode === "retrying";
  const failed = mode === "rejected" || mode === "unreachable";
  const outcome = expired ? "deadline-exceeded" : failed ? "degraded" : "flushed";
  check(release.outcome === outcome, "Unexpected retained flush outcome.");
  check(scan([release, accounting]).length === 0, "Callback or flush result disclosed a marker.");
  const stages = ["construction", "technical-log", "export", "flush", "shutdown"];
  for (const records of [release.diagnostics, neutralDiagnostics]) {
    check(
      array(records).length <= 32 &&
        records.every(
          ({ stage, code, detail }) =>
            stages.includes(stage) &&
            typeof code === "string" &&
            /^[A-Z][A-Z0-9_]{0,255}$/u.test(code) &&
            typeof detail === "string" &&
            detail.length > 0 &&
            detail.length <= 2048
        ),
      "Malformed neutral diagnostics."
    );
  }
  check(
    neutralDiagnostics.length > 0 === (failed || expired),
    "Neutral diagnostics did not reflect transport outcome."
  );
  // Deadline snapshots may precede final failure callbacks. Never infer
  // collector delivery or rejected item identities from successful callbacks.
  for (const signal of ["traces", "logs", "metrics"]) {
    const { successItems, failureItems } = accounting[signal];
    const initial = release.accounting[signal];
    check(
      [successItems, failureItems, initial.successItems, initial.failureItems].every(
        (n) => Number.isSafeInteger(n) && n >= 0
      ) &&
        initial.successItems === successItems &&
        (expired ? initial.failureItems <= failureItems : initial.failureItems === failureItems),
      "Unexpected callback accounting through release."
    );
    if (mode === "disabled") {
      check(successItems === 0 && failureItems === 0, "Disabled callback observed.");
    } else if (failed || expired) {
      check(successItems === 0 && failureItems > 0, "Missing failed export callbacks.");
    } else {
      const batches = requests.filter(({ path }) => path === "/v1/" + signal);
      const accepted = mode === "recovered" && signal === "logs" ? batches.slice(1) : batches;
      const count = accepted.flatMap(({ records }) => records).length;
      check(
        count > 0 && successItems === count && failureItems === 0,
        "Callback counts did not match decoded OTLP records."
      );
    }
  }
  if (mode === "disabled") return "disabled";
  if (failed || expired) return "failed";
  if (mode === "response") {
    const rejected = requests.reduce((sum, request) => sum + request.rejectedSpans, 0);
    check(
      rejected === 1 && accounting.traces.successItems >= rejected,
      "Missing collector rejection despite successful callbacks."
    );
    return "incomplete-one-span-rejected-identity-unknown";
  }
  return "wire-only";
}

async function closeReceiver(server) {
  if (!server.listening) return;
  const closed = once(server, "close");
  server.close();
  server.closeAllConnections();
  await closed;
}
async function qualify(mode, reference) {
  const requests = [];
  const starts = [];
  const faults = [];
  let cutoff;
  let child;
  let offeredRetry = false;
  const receiver = createServer((request, response) => {
    const started = process.hrtime.bigint();
    starts.push(started);
    const path = request.url;
    const rejectedSpans = mode === "response" && path === "/v1/traces" ? 1 : 0;
    const chunks = [];
    let bytes = 0;
    if (
      starts.length > 32 ||
      request.method !== "POST" ||
      !Object.hasOwn(signals, path) ||
      !request.headers["content-type"]?.startsWith("application/json")
    ) {
      faults.push("invalid");
      request.destroy();
      return;
    }
    request.on("error", () => faults.push("request error"));
    request.on("data", (chunk) => {
      bytes += chunk.length;
      if (bytes > 1_048_576) {
        faults.push("oversize");
        request.destroy();
      } else chunks.push(chunk);
    });
    request.on("end", () => {
      try {
        const raw = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
        const body = JSON.parse(raw);
        requests.push({
          path,
          started,
          rejectedSpans,
          headers: request.rawHeaders,
          raw,
          body,
          records: decode(path, body),
        });
      } catch {
        faults.push("malformed OTLP");
      }
      if (mode === "stalled") return;
      if (mode === "recovered" && path === "/v1/logs" && !offeredRetry) {
        offeredRetry = true;
        response.writeHead(503, { "Retry-After": "1", "content-type": "application/json" });
        response.end(JSON.stringify({ message: collector }));
        return;
      }
      if (mode === "retrying") {
        response.writeHead(503, { "Retry-After": "1", "content-type": "application/json" });
        response.end(JSON.stringify({ message: collector }), () => {
          if (!offeredRetry && child.connected) {
            offeredRetry = true;
            child.send("retry");
          }
        });
        return;
      }
      if (mode === "response") {
        response.writeHead(200, { "content-type": "application/json" });
        if (path === "/v1/logs") response.end(malformed);
        else if (path === "/v1/traces")
          response.end(
            JSON.stringify({
              partialSuccess: { rejectedSpans: String(rejectedSpans), errorMessage: partial },
            })
          );
        else response.end("{}");
        return;
      }
      response.writeHead(mode === "rejected" ? 400 : 200, { "content-type": "application/json" });
      response.end(mode === "rejected" ? JSON.stringify({ message: collector }) : "{}");
    });
  });
  receiver.listen(0, "127.0.0.1");
  await once(receiver, "listening");
  const endpoint = `http://127.0.0.1:${receiver.address().port}`;
  if (mode === "unreachable") await closeReceiver(receiver);
  try {
    child = fork(
      fileURLToPath(import.meta.url),
      ["--child", mode, endpoint, reference ? "reference" : "protected"],
      {
        cwd: process.cwd(),
        execArgv: [],
        stdio: ["ignore", "pipe", "pipe", "ipc"],
        env: {
          PATH: process.env.PATH,
          SYSTEMROOT: process.env.SYSTEMROOT,
          WINDIR: process.env.WINDIR,
          HOME: process.cwd(),
          USERPROFILE: process.cwd(),
          LANG: "C",
          TZ: "UTC",
        },
      }
    );
    let result;
    let childFailure;
    let failed = false;
    let timedOut = false;
    const stdout = [],
      stderr = [];
    let outputBytes = 0;
    const capture = (destination, chunk) => {
      outputBytes += chunk.length;
      if (outputBytes > 1_048_576) {
        failed = true;
        child.kill("SIGKILL");
      } else destination.push(chunk);
    };
    child.stdout.on("data", (chunk) => capture(stdout, chunk));
    child.stderr.on("data", (chunk) => capture(stderr, chunk));
    child.on("error", () => {
      failed = true;
    });
    child.on("message", (message) => {
      if (message?.kind === "closed" && cutoff === undefined) {
        cutoff = starts.length;
        child.send("continue");
      } else if (message?.kind === "result" && cutoff !== undefined && result === undefined)
        result = message.evidence;
      else if (
        message?.kind === "failure" &&
        ["imports", "configuration", "startup", "invocation", "release", "post-close"].includes(
          message.phase
        )
      )
        childFailure = message.phase;
      else {
        failed = true;
        child.kill("SIGKILL");
      }
    });
    const watchdog = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, 10_000);
    let exitCode, exitSignal;
    try {
      [exitCode, exitSignal] = await once(child, "close");
    } finally {
      clearTimeout(watchdog);
    }
    const exitedAt = Date.now();
    check(
      !failed && !timedOut && exitCode === 0 && exitSignal === null && result,
      childFailure
        ? `Consumer failed during ${childFailure}.`
        : "Consumer did not exit naturally within its real deadline."
    );
    check(
      faults.length === 0 && requests.length === starts.length,
      "Malformed or incomplete OTLP request."
    );
    check(
      result.errorResult === "caller-error" &&
        result.successResult === "caller-success" &&
        result.original === true &&
        result.originalAfterRelease === true,
      "Native caller error identity or success changed."
    );
    const stoppedIn = result.releaseCompletedAt - result.releaseStartedAt;
    const exitedIn = exitedAt - result.releaseStartedAt;
    check(
      result.availability === (mode === "disabled" ? "disabled" : "available") &&
        result.shared === true &&
        result.deadlineCalls === 1 &&
        result.finalization === "settled" &&
        stoppedIn >= 0 &&
        stoppedIn <= limits(mode).release + 200,
      "Selected process did not settle one bounded stop."
    );
    if (!reference) {
      check(
        exitedIn <= limits(mode).release + 600,
        "Native process outlived its release deadline."
      );
      check(
        cutoff !== undefined &&
          starts.length === cutoff &&
          starts.every((started) => started <= BigInt(result.releaseEndNs)),
        "OTLP sent after selected process stop."
      );
    }
    check(
      Array.isArray(result.vendorDiagnostics) &&
        result.vendorDiagnostics.filter((entry) => entry.includes(control)).length === 2,
      "Vendor diagnostic positive controls were lost."
    );
    const delivery = checkDelivery(mode, result, requests);
    const wire = new Set(
      requests.flatMap(({ raw, body, headers }) => [...scan(raw), ...scan(body), ...scan(headers)])
    );
    const diagnostics = scan(result.vendorDiagnostics);
    check(
      scan(Buffer.concat(stdout).toString("utf8")).length === 0 &&
        scan(Buffer.concat(stderr).toString("utf8")).length === 0 &&
        scan(result.neutralDiagnostics).length === 0,
      "Child output or neutral diagnostics disclosed a marker."
    );
    if (reference && mode === "healthy") {
      check(
        markers.every((marker) => wire.has(marker)),
        "Reference did not prove all raw wire markers."
      );
      check(
        markers.every((marker) => diagnostics.includes(marker)),
        "Reference did not prove native diagnostic carriers."
      );
    }
    if (!reference)
      check(wire.size === 0 && diagnostics.length === 0, "Protected telemetry disclosed a marker.");
    check(!wire.has(late), "Post-stop marker reached OTLP.");
    if (["healthy", "rejected", "response", "recovered"].includes(mode))
      check(
        Object.keys(signals).every((signal) =>
          requests.some((request) => request.path === signal && request.records.length)
        ),
        "Receiver did not observe all three OTLP signals."
      );
    else if (mode === "retrying")
      check(
        offeredRetry && starts.length === 1 && starts[0] < BigInt(result.releaseStartNs),
        "No in-flight retry was exercised."
      );
    else if (mode === "stalled") check(requests.length > 0, "Stall did not exercise transport.");
    else check(requests.length === 0, "Disabled or unreachable transport received OTLP.");
    if (mode === "response") {
      check(
        requests.filter(({ path }) => path === "/v1/traces").length === 1 &&
          requests.filter(({ path }) => path === "/v1/logs").length === 1,
        "Retried a partial or malformed success response."
      );
      if (reference)
        check(
          diagnostics.includes(partial) && diagnostics.includes(malformed),
          "Raw response did not reach native diagnostics."
        );
      else {
        const notices = JSON.stringify(result.vendorDiagnostics);
        check(
          notices.includes("OTLP reported partial success") &&
            notices.includes("Unparseable OTLP export response"),
          "Lost bounded response diagnostics."
        );
      }
    }
    if (mode === "recovered") {
      const batches = requests.filter(({ path }) => path === "/v1/logs");
      check(
        offeredRetry &&
          batches.length === 2 &&
          batches[0].raw === batches[1].raw &&
          batches[1].started - batches[0].started >= 950_000_000n,
        "Expected one real retry of the identical log batch after Retry-After."
      );
    }
    if (mode === "healthy" || mode === "recovered") checkHealthy(requests, reference, result);
    if (reference && mode === "rejected")
      check(
        diagnostics.includes(collector),
        "Reference did not prove collector diagnostic carrier."
      );
    return {
      mode,
      requests: requests.length,
      vendorDiagnosticRecords: result.vendorDiagnostics.length,
      neutralDiagnostics: result.neutralDiagnostics.length,
      flush: result.release.outcome,
      delivery,
      wireMarkers: wire.size,
      diagnosticMarkers: diagnostics.length,
      releaseStartedAt: result.releaseStartedAt,
      releaseCompletedAt: result.releaseCompletedAt,
      exitedIn,
      naturalExit: true,
    };
  } finally {
    await closeReceiver(receiver);
  }
}

let phase = "arguments";
try {
  const [command, mode, endpoint, policy, ...extra] = process.argv.slice(2);
  if (command === "--child") {
    check(
      process.connected && extra.length === 0 && ["protected", "reference"].includes(policy),
      "Invalid child invocation."
    );
    phase = "consumer";
    await consumer(mode, endpoint, policy === "reference");
  } else {
    check(
      process.argv.length === 2 || (process.argv.length === 3 && command === "--raw-reference"),
      "Invalid fixture invocation."
    );
    const reference = command === "--raw-reference";
    const reports = [];
    for (const scenario of reference ? ["healthy", "rejected", "response"] : modes) {
      phase = scenario;
      reports.push(await qualify(scenario, reference));
    }
    console.log(JSON.stringify({ policy: reference ? "reference" : "protected", reports }));
  }
} catch (error) {
  // Never relay an exporter-controlled exception, request, or child output.
  console.error(
    `Telemetry fixture ${phase} failed. ${error instanceof ProofFailure ? error.message : "Unexpected error."}`
  );
  process.exitCode = 1;
  if (process.connected) process.send({ kind: "failure", phase }, () => process.disconnect());
}
