import { MAX_LOCAL_PLUGIN_ISSUES } from "@habitat-ai/agent-plugin-lifecycle-service/client";
import type { Command } from "@oclif/core";
import type { Effect } from "effect";
import type { LifecycleClient as Client } from "./services.js";

type ByOperation = {
  "releases.check": Effect.Success<ReturnType<Client["releases"]["check"]>>;
  "releases.checkRepository": Effect.Success<ReturnType<Client["releases"]["checkRepository"]>>;
  "releases.releaseInputRecord": Effect.Success<
    ReturnType<Client["releases"]["releaseInputRecord"]>
  >;
  "releases.refreshReleaseInput": Effect.Success<
    ReturnType<Client["releases"]["refreshReleaseInput"]>
  >;
  "governance.currentMainRecord": Effect.Success<
    ReturnType<Client["governance"]["currentMainRecord"]>
  >;
  "governance.currentMainSelection": Effect.Success<
    ReturnType<Client["governance"]["currentMainSelection"]>
  >;
  "governance.currentMainTransition": Effect.Success<
    ReturnType<Client["governance"]["currentMainTransition"]>
  >;
  "packaging.package": Effect.Success<ReturnType<Client["packaging"]["package"]>>;
  "providers.listLocal": Effect.Success<ReturnType<Client["providers"]["listLocal"]>>;
  "providers.status": Effect.Success<ReturnType<Client["providers"]["status"]>>;
  "providers.sync": Effect.Success<ReturnType<Client["providers"]["sync"]>>;
  "providers.test": Effect.Success<ReturnType<Client["providers"]["test"]>>;
  "vendors.update": Effect.Success<ReturnType<Client["vendors"]["update"]>>;
};

/** One service result and its command-local presentation choice, never an aggregate of calls. */
export type LifecycleOutcome = {
  [K in keyof ByOperation]: {
    readonly operation: K;
    readonly result: ByOperation[K];
    readonly json: boolean;
  };
}[keyof ByOperation];

/** Preserves the service's distinction between drift, invalid authority and successful mutation. */
export function exitCode(outcome: LifecycleOutcome): 0 | 1 | 2 {
  switch (outcome.operation) {
    case "releases.check":
      return outcome.result.kind === "EligibleReport" ? 0 : 1;
    case "releases.checkRepository":
      return outcome.result.kind === "StagedRepositoryEligible" ||
        outcome.result.kind === "CleanRepositoryEligible"
        ? 0
        : 1;
    case "releases.releaseInputRecord":
    case "governance.currentMainRecord":
      return outcome.result.ok ? 0 : 1;
    case "releases.refreshReleaseInput":
      return outcome.result.kind === "ReleaseInputCandidateReady" ||
        outcome.result.kind === "ReleaseInputReadOnlyConverged"
        ? 0
        : 1;
    case "governance.currentMainSelection":
      return outcome.result.kind === "CURRENT_ELIGIBLE" ? 0 : 2;
    case "governance.currentMainTransition":
      return outcome.result.kind === "TRANSITION_REFUSED" ? 2 : 0;
    case "packaging.package":
      return outcome.result.kind === "ReadOnlyConverged" ||
        outcome.result.kind === "OutputReplacedVerified"
        ? 0
        : 1;
    case "vendors.update":
      return outcome.result.kind === "ReadOnlyConverged" ||
        outcome.result.kind === "AuthoredReviewableChanges"
        ? 0
        : 1;
    case "providers.listLocal":
      return outcome.result.coverage === "complete" ? 0 : 1;
    case "providers.status":
      return outcome.result.classification === "Blocked" && outcome.result.selection === null
        ? 2
        : outcome.result.classification === "Converged"
          ? 0
          : 1;
    case "providers.sync":
    case "providers.test":
      return outcome.result.classification === "Blocked"
        ? 2
        : outcome.result.classification === "Converged" ||
            outcome.result.classification === "Changed" ||
            (outcome.operation === "providers.sync" && outcome.result.classification === "Planned")
          ? 0
          : 1;
  }
}

function bytes(value: unknown): Uint8Array {
  if (!(value instanceof Uint8Array))
    throw new TypeError("Lifecycle returned a non-byte record carrier.");
  return value;
}

/** Formats only the CLI projection; successful human byte output is never reserialized. */
function render(outcome: LifecycleOutcome): string | Uint8Array {
  let recordBytes: Uint8Array | undefined;
  let result: unknown = outcome.result;
  switch (outcome.operation) {
    case "releases.releaseInputRecord":
    case "governance.currentMainRecord":
      if (outcome.result.ok) {
        const { bytes: carrier, ...value } = outcome.result.value;
        recordBytes = bytes(carrier);
        result = {
          ...outcome.result,
          value: {
            ...value,
            [outcome.operation === "releases.releaseInputRecord" ? "envelopeText" : "recordText"]:
              new TextDecoder("utf-8", { fatal: true }).decode(recordBytes),
          },
        };
      }
      break;
    case "releases.refreshReleaseInput":
      if (
        outcome.result.kind === "ReleaseInputCandidateReady" ||
        outcome.result.kind === "ReleaseInputReadOnlyConverged"
      ) {
        const { bytes: carrier, ...value } = outcome.result;
        recordBytes = bytes(carrier);
        result = {
          ...value,
          envelopeText: new TextDecoder("utf-8", { fatal: true }).decode(recordBytes),
        };
      }
      break;
  }
  if (!outcome.json && recordBytes !== undefined) return recordBytes;
  if (outcome.operation === "providers.listLocal" && !outcome.json) {
    return formatLocalList(outcome.result);
  }
  return `${JSON.stringify({ operation: outcome.operation, result }, null, outcome.json ? undefined : 2)}\n`;
}

function escapeTerminalText(value: string): string {
  return JSON.stringify(value).replace(
    /[\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/gu,
    (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`
  );
}

function label(value: string): string {
  return /^[A-Za-z0-9._+-]+$/u.test(value) ? value : escapeTerminalText(value);
}

function formatLocalList(result: ByOperation["providers.listLocal"]): string {
  const lines = [`${result.provider} · local ${result.coverage} · remote not checked`];
  for (const row of result.registrations) {
    const name = label(row.name);
    const selector =
      row.marketplace === null ? `${name}  ${row.origin}` : `${name}@${row.marketplace}`;
    const enabled = row.enabled === null ? "enabled unknown" : row.enabled ? "enabled" : "disabled";
    const version = row.version === null ? "unknown" : label(row.version);
    lines.push(`${selector}  ${enabled}  scope ${row.scope ?? "unknown"}  reported ${version}`);
  }
  if (result.registrations.length === 0) {
    lines.push(
      result.coverage === "complete"
        ? "No local registrations."
        : "No registrations observed. The installed set is unknown."
    );
  }
  for (const issue of result.issues) {
    const name = issue.name === null ? "" : ` ${label(issue.name)}`;
    const market = issue.marketplace === null ? "" : ` @${issue.marketplace}`;
    lines.push(`note: ${issue.code}${name}${market}`);
  }
  return `${lines.join("\n")}\n`;
}

function formatTargetDisplay(
  target: Readonly<{
    provider: string;
    home: string;
    location?: Readonly<{ kind: "ssh"; destination: string; port?: number }>;
  }>
): string {
  const location =
    target.location === undefined
      ? target.home
      : `ssh://${target.location.destination}${target.location.port === undefined ? "" : `:${target.location.port}`}${target.home}`;
  return `${target.provider}=${escapeTerminalText(location)}`;
}

/** Formats non-blocking Antigravity MCP omission notices for human CLI operators. */
export function formatOmittedMcpNotices(outcome: LifecycleOutcome): string {
  if (
    outcome.operation !== "providers.status" &&
    outcome.operation !== "providers.sync" &&
    outcome.operation !== "providers.test"
  ) {
    return "";
  }
  const lines: string[] = [];
  for (const target of outcome.result.targets) {
    for (const fact of target.facts) {
      if (fact.kind === "mcp-omitted") {
        lines.push(
          `note [${formatTargetDisplay(target.target)}]: omitted MCP server ${escapeTerminalText(fact.name)} in plugin ${escapeTerminalText(fact.pluginId)} (${fact.reason})`
        );
      }
    }
  }
  return lines.length === 0 ? "" : `${lines.join("\n")}\n`;
}

// The provider has a separate 3 MiB stream allowance. Count the exact CLI bytes,
// including escaping, envelope and final newline, before choosing the exit code.
const localOutputBytes = 1024 * 1024;

/** Return exactly the observation that will be printed and classified for exit. */
export function preparePresentation(outcome: LifecycleOutcome) {
  const output = render(outcome);
  if (
    outcome.operation !== "providers.listLocal" ||
    Buffer.byteLength(output) <= localOutputBytes
  ) {
    return { outcome, output };
  }

  const { result } = outcome;
  const { registrations, marketplaces } = result;
  const issues = result.issues
    .filter(
      (issue) => issue.code !== "LimitExceeded" || issue.name !== null || issue.marketplace !== null
    )
    .slice(0, MAX_LOCAL_PLUGIN_ISSUES - 1);
  // Keep diagnostics first, then registrations, then discovered market names.
  // Search whole records so even an oversized single string leaves valid JSON.
  function prefix(count: number): ByOperation["providers.listLocal"] {
    return {
      ...result,
      coverage: result.coverage === "unavailable" ? "unavailable" : "partial",
      issues: [{ code: "LimitExceeded", name: null, marketplace: null }, ...issues.slice(0, count)],
      registrations: registrations.slice(0, Math.max(0, count - issues.length)),
      marketplaces: marketplaces.slice(
        0,
        Math.max(0, count - issues.length - registrations.length)
      ),
    };
  }
  let low = 0;
  let high = issues.length + registrations.length + marketplaces.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const candidate = render({ ...outcome, result: prefix(mid) });
    if (Buffer.byteLength(candidate) <= localOutputBytes) low = mid;
    else high = mid - 1;
  }
  const bounded = { ...outcome, result: prefix(low) };
  return { outcome: bounded, output: render(bounded) };
}

/** Return the bounded presentation without writing to either output stream. */
export function formatOutcome(outcome: LifecycleOutcome): string | Uint8Array {
  return preparePresentation(outcome).output;
}

/** Awaits native stdout completion before applying the result's process exit classification. */
export async function present(input: LifecycleOutcome, command: Command): Promise<void> {
  const { outcome, output } = preparePresentation(input);
  await new Promise<void>((resolve, reject) =>
    process.stdout.write(output, (error) => (error ? reject(error) : resolve()))
  );
  if (!outcome.json) {
    const notices = formatOmittedMcpNotices(outcome);
    if (notices.length > 0) {
      await new Promise<void>((resolve, reject) =>
        process.stderr.write(notices, (error) => (error ? reject(error) : resolve()))
      );
    }
  }
  const code = exitCode(outcome);
  if (code !== 0) command.exit(code);
}
