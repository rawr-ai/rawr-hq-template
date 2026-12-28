import type {
  NativeProviderCommandPhase,
  NativeProviderInventory,
} from "@habitat-ai/resource-native-agent-provider";

import type {
  ConfirmedNativeOperation,
  NativeOperationAttempt,
  ProviderIssue,
  ProviderMutationTargetResult,
  ProviderSyncCommandCondition,
  ProviderSyncPlannedStep,
  ProviderSyncPreviewTarget,
  VerificationFact,
} from "../dto/provider-lifecycle";
import { MAX_CONFIRMED_NATIVE_OPERATIONS, MAX_PROVIDER_FACTS } from "../dto/provider-lifecycle";
import type { SelectedContent } from "../dto/selected-content";
import type {
  NativeAvailableTargetAssessment,
  NativePluginFileReadPlan,
  NativeReconciliationPolicy,
  NativeTargetAssessment,
} from "./native-state";
import {
  codexOmittedPluginOwnershipIssue,
  exactManagedOmittedSelectors,
  hasOneExactMarketplace,
  installedPlugin,
  marketplaceSourceIsRelated,
  observedPlugin,
  verificationFiles,
} from "./native-state";
import { boundProviderIssues } from "./operation-result";
import { providerIssue } from "./selected-content";

interface NativeCommandPlan {
  readonly kind: "Command";
  readonly operation: ConfirmedNativeOperation;
  readonly condition: ProviderSyncCommandCondition;
}

interface NativeMarketplaceRefreshGuard {
  readonly kind: "GuardMarketplaceRefresh";
}

interface NativeMemberVerificationPlan {
  readonly kind: "VerifyMember";
  readonly plan: NativePluginFileReadPlan;
}

interface NativeOmittedRetirementPlan {
  readonly kind: "RetireOmitted";
}

/** Identifies one executable command, guard or verification step in a sync plan. */
export type NativeMutationPlanStep =
  | NativeCommandPlan
  | NativeMarketplaceRefreshGuard
  | NativeMemberVerificationPlan
  | NativeOmittedRetirementPlan;

/** Procedure-observed command outcome supplied to pure transition policy. */
export type NativeCommandAttempt =
  | Readonly<{ kind: "Returned" }>
  | Readonly<{
      kind: "Failed";
      commandPhase: NativeProviderCommandPhase;
      detail: string;
    }>;

/** Procedure-observed inventory outcome supplied to pure transition policy. */
export type NativeInventoryAttempt =
  | Readonly<{ kind: "Observed"; inventory: NativeProviderInventory }>
  | Readonly<{ kind: "Failed"; detail: string }>;

/** Pure result of one command plus its immediate native re-observation. */
export type NativeMutationStep =
  | Readonly<{
      kind: "Confirmed" | "AlreadySatisfied";
      inventory: NativeProviderInventory;
    }>
  | Readonly<{ kind: "Failed"; issue: ProviderIssue }>
  | Readonly<{
      kind: "Uncertain";
      issue: ProviderIssue;
      attempted: NativeOperationAttempt;
    }>;

/** Builds the bounded command and verification order for one admitted target. */
export function planNativeTargetMutation(
  content: SelectedContent,
  assessment: NativeAvailableTargetAssessment,
  policy: NativeReconciliationPolicy
): readonly NativeMutationPlanStep[] {
  const steps: NativeMutationPlanStep[] = [];
  const repointMarketplaceInPlace =
    assessment.target.provider === "claude" && assessment.marketplacePresent;
  if (assessment.marketplaceRefreshRequired) {
    if (assessment.marketplacePresent) {
      steps.push(Object.freeze({ kind: "GuardMarketplaceRefresh" }));
      if (!repointMarketplaceInPlace) {
        steps.push(
          commandPlan(
            { kind: "marketplace-removed", identity: content.marketplace.identity },
            "Always"
          )
        );
      }
    }
    steps.push(
      commandPlan({ kind: "marketplace-added", identity: content.marketplace.identity }, "Always")
    );
  }

  for (const member of assessment.members) {
    const replace =
      assessment.target.provider !== "claude" && member.installed && !member.filesMatch;
    const needsInstall = !member.installed || replace;
    const needsEnable =
      (assessment.target.provider === "claude" || assessment.target.provider === "antigravity") &&
      (member.enabled !== true || needsInstall);
    if (member.update) {
      steps.push(commandPlan({ kind: "plugin-updated", selector: member.selector }, "Always"));
    }
    if (replace) {
      steps.push(commandPlan({ kind: "plugin-removed", selector: member.selector }, "IfInstalled"));
    }
    if (needsInstall) {
      steps.push(commandPlan({ kind: "plugin-installed", selector: member.selector }, "IfMissing"));
    }
    if (needsEnable) {
      steps.push(
        commandPlan({ kind: "plugin-enabled", selector: member.selector }, "IfPluginNotEnabled")
      );
    }
    if (needsInstall || member.update) {
      const files = verificationFiles(member.member, assessment.target.provider);
      if (files !== null) {
        steps.push(
          Object.freeze({
            kind: "VerifyMember",
            plan: Object.freeze({
              member: member.member,
              selector: member.selector,
              files,
            }),
          })
        );
      }
    }
  }

  for (const mcp of assessment.mcpServers) {
    if (mcp.replace) {
      steps.push(
        commandPlan({ kind: "mcp-removed", name: mcp.server.name }, "IfMcpOrLedgerPresent")
      );
    }
    if (!mcp.exact) {
      steps.push(
        commandPlan(
          { kind: "mcp-added", name: mcp.server.name, url: mcp.server.url },
          "IfMcpNotExact"
        )
      );
    }
  }

  for (const staleName of assessment.selectedStaleMcpServers) {
    steps.push(commandPlan({ kind: "mcp-removed", name: staleName }, "IfMcpOrLedgerPresent"));
  }

  if (policy.retireOmitted) steps.push(Object.freeze({ kind: "RetireOmitted" }));
  return Object.freeze(steps);
}

/** Determines whether the current inventory still requires one planned command. */
export function nativeCommandIsRequired(
  content: SelectedContent,
  plan: NativeCommandPlan,
  inventory: NativeProviderInventory
): boolean {
  const { operation } = plan;
  switch (plan.condition) {
    case "Always":
      return true;
    case "IfInstalled":
      return (
        operation.kind === "plugin-removed" &&
        installedPlugin(inventory, operation.selector) !== undefined
      );
    case "IfMissing":
      return (
        operation.kind === "plugin-installed" &&
        installedPlugin(inventory, operation.selector) === undefined
      );
    case "IfPluginNotEnabled":
      return (
        operation.kind === "plugin-enabled" &&
        installedPlugin(inventory, operation.selector)?.enabled !== true
      );
    case "IfMcpOrLedgerPresent": {
      if (operation.kind !== "mcp-removed") return false;
      const ledger = inventory.managedMcpServers.find((entry) => entry.name === operation.name);
      if (ledger === undefined) return false;
      const live = inventory.mcpServers.find((entry) => entry.name === operation.name);
      return live === undefined || (live.transport === "http" && live.url === ledger.url);
    }
    case "IfMcpNotExact": {
      if (operation.kind !== "mcp-added") return false;
      const desired = content.hostMcpServers.find((entry) => entry.name === operation.name);
      return (
        desired !== undefined &&
        !hasExactManagedMcpServer(inventory, desired.name, desired.url, desired.ownerPluginId)
      );
    }
  }
}

/** Admits a marketplace refresh only while the marketplace still belongs to the selected source family. */
export function marketplaceRefreshIssue(
  content: SelectedContent,
  inventory: NativeProviderInventory
): ProviderIssue | undefined {
  const matches = inventory.marketplaces.filter(
    (marketplace) => marketplace.identity === content.marketplace.identity
  );
  const marketplace = matches.at(0);
  return matches.length === 1 &&
    marketplace !== undefined &&
    marketplaceSourceIsRelated(marketplace, content.marketplace.source)
    ? undefined
    : providerIssue(
        "MarketplaceCollision",
        "Marketplace ownership changed after preflight; nothing was removed."
      );
}

/**
 * Selects the latest exact-provenance omitted members before canonical retirement.
 *
 * @param content - Exact selected complete-set content.
 * @param openingInventory - TypeBox-admitted inventory before any marketplace mutation.
 * @param inventory - Latest TypeBox-admitted provider inventory.
 * @param confirmedOperationCount - Confirmed prefix already applied to this target.
 */
export function planOmittedRetirement(
  content: SelectedContent,
  openingInventory: NativeProviderInventory,
  inventory: NativeProviderInventory,
  confirmedOperationCount: number
):
  | Readonly<{ ok: true; mcpNames: readonly string[]; selectors: readonly string[] }>
  | Readonly<{ ok: false; issue: ProviderIssue }> {
  const selectors = exactManagedOmittedSelectors(content, inventory);
  if (selectors === null) {
    return Object.freeze({
      ok: false,
      issue: retirementMarketplaceIssue(),
    });
  }
  const ownershipIssue = codexOmittedPluginOwnershipIssue(content, openingInventory, selectors);
  if (ownershipIssue !== undefined) {
    return Object.freeze({ ok: false, issue: ownershipIssue });
  }
  const desiredMcpNames = new Set<string>(content.hostMcpServers.map((server) => server.name));
  const retiredMcpNames: string[] = [];
  for (const record of inventory.managedMcpServers) {
    if (desiredMcpNames.has(record.name)) continue;
    const live = inventory.mcpServers.find((entry) => entry.name === record.name);
    if (live !== undefined && (live.transport !== "http" || live.url !== record.url)) {
      return Object.freeze({
        ok: false,
        issue: providerIssue(
          "McpServerCollision",
          `MCP server ${record.name} was modified outside Habitat and cannot be retired.`
        ),
      });
    }
    retiredMcpNames.push(record.name);
  }
  const mcpNames = Object.freeze([...new Set(retiredMcpNames)].sort(compareText));
  if (
    confirmedOperationCount + mcpNames.length + selectors.length >
    MAX_CONFIRMED_NATIVE_OPERATIONS
  ) {
    return Object.freeze({
      ok: false,
      issue: providerIssue(
        "DesiredContentInvalid",
        "Selected native changes exceed the per-target operation bound."
      ),
    });
  }
  return Object.freeze({ ok: true, mcpNames, selectors });
}

/** Identifies installed selectors whose configuration survives a confirmed marketplace removal. */
export function codexMarketplaceRefreshCandidates(
  beforeRemoval: NativeProviderInventory,
  afterRemoval: NativeProviderInventory
): ReadonlySet<string> {
  const configuredBefore = new Set(beforeRemoval.pluginConfig?.selectors);
  const configuredAfter = new Set(afterRemoval.pluginConfig?.selectors);
  return new Set(
    beforeRemoval.plugins
      .filter(
        (plugin) =>
          plugin.installed &&
          plugin.marketplaceIdentity === beforeRemoval.pluginConfig?.marketplaceIdentity &&
          configuredBefore.has(plugin.selector) &&
          configuredAfter.has(plugin.selector)
      )
      .map((plugin) => plugin.selector)
  );
}

/** Retains only selectors that remain configured and catalog-hidden after refresh. */
export function retainCodexRefreshProof(
  candidates: ReadonlySet<string> | undefined,
  inventory: NativeProviderInventory
): ReadonlySet<string> | undefined {
  if (candidates === undefined || candidates.size === 0) return candidates;
  const catalog = new Set(inventory.plugins.map((plugin) => plugin.selector));
  return new Set(
    inventory.pluginConfig?.selectors.filter(
      (selector) => candidates.has(selector) && !catalog.has(selector)
    )
  );
}

/** Requires a current installed row or a proven config-only transition from this sync's refresh. */
export function revalidateCodexOmittedPluginRemoval(
  content: SelectedContent,
  inventory: NativeProviderInventory,
  selector: string,
  refreshProof: ReadonlySet<string> | undefined
): Readonly<{ ok: true; present: boolean }> | Readonly<{ ok: false; issue: ProviderIssue }> {
  if (!hasOneExactMarketplace(inventory, content)) {
    return Object.freeze({ ok: false, issue: retirementMarketplaceIssue() });
  }

  const plugin = observedPlugin(inventory, selector);
  const configured = inventory.pluginConfig?.selectors.includes(selector) === true;
  if (plugin === undefined && !configured) {
    return Object.freeze({ ok: true, present: false });
  }
  if (
    (plugin?.installed === true && plugin.marketplaceIdentity === content.marketplace.identity) ||
    (plugin === undefined && configured && refreshProof?.has(selector))
  ) {
    return Object.freeze({ ok: true, present: true });
  }
  return Object.freeze({
    ok: false,
    issue: providerIssue(
      "PluginCollision",
      `Cannot verify current ownership of omitted Codex plugin ${selector} before removal.`
    ),
  });
}

/** Recheck the last observed user registrations and pin before each Claude removal. */
export function claudeRetirementIssue(
  content: SelectedContent,
  assessment: NativeAvailableTargetAssessment,
  inventory: NativeProviderInventory
): ProviderIssue | undefined {
  if (inventory.provider !== "claude") return undefined;
  if (!hasOneExactMarketplace(inventory, content)) return retirementMarketplaceIssue();
  for (const { update } of assessment.members) {
    if (!update) continue;
    const live = installedPlugin(inventory, update.selector);
    if (live?.scope !== "user" || live.version !== update.selectedVersion) {
      return providerIssue(
        "VerificationFailed",
        "The refreshed Claude user registration changed for " + update.selector + ". Preview again."
      );
    }
  }
  return undefined;
}

/** Explains why a native marketplace cannot authorize a retirement. */
export function retirementMarketplaceIssue(): ProviderIssue {
  return providerIssue(
    "MarketplaceCollision",
    "Managed plugin retirement requires one exact observed marketplace source."
  );
}

/**
 * Classifies one command and its immediate native re-observation.
 *
 * @remarks
 * A failed command may still be confirmed by live state. A command that may
 * have started becomes uncertain only when the confirming observation is also
 * unavailable.
 *
 * @param content - Selected content whose postcondition must be observed.
 * @param operation - Native operation admitted by the target mutation plan.
 * @param command - Exact outcome of invoking the native provider command.
 * @param observation - Immediate inventory observation after the command attempt.
 */
export function classifyNativeMutationStep(
  content: SelectedContent,
  operation: ConfirmedNativeOperation,
  command: NativeCommandAttempt,
  observation: NativeInventoryAttempt
): NativeMutationStep {
  if (command.kind === "Failed") {
    if (observation.kind === "Observed") {
      if (nativeOperationPostcondition(content, operation, observation.inventory)) {
        return Object.freeze({
          kind: command.commandPhase === "not-started" ? "AlreadySatisfied" : "Confirmed",
          inventory: observation.inventory,
        });
      }
      return Object.freeze({
        kind: "Failed",
        issue: providerIssue("NativeCommandFailed", command.detail),
      });
    }
    if (command.commandPhase === "not-started") {
      return Object.freeze({
        kind: "Failed",
        issue: providerIssue("NativeCommandFailed", command.detail),
      });
    }
    return Object.freeze({
      kind: "Uncertain",
      issue: providerIssue(
        "NativeObservationFailed",
        `Provider state could not be observed after a command started: ${observation.detail}`
      ),
      attempted: Object.freeze({ operation, commandPhase: command.commandPhase }),
    });
  }

  if (observation.kind === "Observed") {
    return nativeOperationPostcondition(content, operation, observation.inventory)
      ? Object.freeze({ kind: "Confirmed", inventory: observation.inventory })
      : Object.freeze({
          kind: "Failed",
          issue: providerIssue(
            "VerificationFailed",
            operation.kind === "plugin-updated"
              ? "Recheck the selected Claude Git pin and user registration for " +
                  operation.selector +
                  " before retrying."
              : `Native operation ${operation.kind} returned without its postcondition.`
          ),
        });
  }
  return Object.freeze({
    kind: "Uncertain",
    issue: providerIssue(
      "NativeObservationFailed",
      `Provider state could not be observed after a command returned: ${observation.detail}`
    ),
    attempted: Object.freeze({ operation, commandPhase: "command-returned" }),
  });
}

/**
 * Projects a failed target with its exact confirmed operation prefix.
 *
 * @param assessment - Preflight assessment that owns the target identity.
 * @param operations - Exact native operations confirmed before failure.
 * @param facts - Terminal verification facts observed after failure.
 * @param issues - Provider-domain issues that explain the failure.
 */
export function failedMutationTarget(
  assessment: NativeTargetAssessment,
  operations: readonly ConfirmedNativeOperation[],
  facts: readonly VerificationFact[],
  issues: readonly ProviderIssue[]
): ProviderMutationTargetResult {
  return Object.freeze({
    target: assessment.target,
    classification: "Failed",
    operations: Object.freeze([...operations]),
    facts: Object.freeze([...facts].slice(0, MAX_PROVIDER_FACTS)),
    issues: boundProviderIssues(issues),
  });
}

/**
 * Projects an uncertain target with the unconfirmed command kept separate.
 *
 * @param assessment - Preflight assessment that owns the target identity.
 * @param operations - Exact native operations confirmed before uncertainty.
 * @param attempted - Command that may have started but could not be confirmed.
 * @param facts - Terminal verification facts recovered after uncertainty.
 * @param issues - Provider-domain issues that explain the uncertainty.
 */
export function uncertainMutationTarget(
  assessment: NativeTargetAssessment,
  operations: readonly ConfirmedNativeOperation[],
  attempted: NativeOperationAttempt,
  facts: readonly VerificationFact[],
  issues: readonly ProviderIssue[]
): ProviderMutationTargetResult {
  return Object.freeze({
    target: assessment.target,
    classification: "Uncertain",
    operations: Object.freeze([...operations]),
    attempted,
    facts: Object.freeze([...facts].slice(0, MAX_PROVIDER_FACTS)),
    issues: boundProviderIssues(issues),
  });
}

/**
 * Projects one converged or changed target after final native verification.
 *
 * @param assessment - Preflight assessment that owns the target identity.
 * @param operations - Exact native operations confirmed by final verification.
 * @param facts - Final verification facts for the selected content.
 * @param issues - Non-terminal Provider observations retained for diagnostics.
 */
export function completedMutationTarget(
  assessment: NativeTargetAssessment,
  operations: readonly ConfirmedNativeOperation[],
  facts: readonly VerificationFact[],
  issues: readonly ProviderIssue[]
): ProviderMutationTargetResult {
  const base = {
    target: assessment.target,
    operations: Object.freeze([...operations]),
    facts: Object.freeze([...facts].slice(0, MAX_PROVIDER_FACTS)),
    issues: boundProviderIssues(issues),
  };
  return operations.length === 0
    ? Object.freeze({ ...base, classification: "Converged" as const })
    : Object.freeze({ ...base, classification: "Changed" as const });
}

/** Projects remaining targets after a prior target reaches a terminal mutation failure. */
export function notAttemptedAfterMutation(
  assessments: readonly NativeTargetAssessment[]
): readonly ProviderMutationTargetResult[] {
  return Object.freeze(
    assessments.map((assessment) =>
      Object.freeze({
        target: assessment.target,
        classification: "NotAttempted" as const,
        operations: Object.freeze([]),
        facts: assessment.facts,
        issues: Object.freeze([
          providerIssue("NotAttempted", "A prior target failed, so this target was not mutated."),
        ]),
      })
    )
  );
}

/** Determines whether final target observation satisfies selected convergence. */
export function finalNativeAssessmentIssue(
  assessment: NativeTargetAssessment
): ProviderIssue | undefined {
  return assessment.failed || assessment.collision || assessment.needsMutation
    ? providerIssue("VerificationFailed", "Final native provider verification did not converge.")
    : undefined;
}

/** Emits `mcp-absent` facts for stale host MCP servers retired and verified absent. */
export function retiredOmittedMcpFacts(
  content: SelectedContent,
  operations: readonly ConfirmedNativeOperation[],
  finalInventory: NativeProviderInventory
): readonly VerificationFact[] {
  const desiredNames = new Set<string>(content.hostMcpServers.map((server) => server.name));
  const liveNames = new Set<string>(finalInventory.mcpServers.map((server) => server.name));
  const managedNames = new Set<string>(
    finalInventory.managedMcpServers.map((server) => server.name)
  );
  const names = [
    ...new Set(
      operations
        .filter(
          (operation): operation is Extract<ConfirmedNativeOperation, { kind: "mcp-removed" }> =>
            operation.kind === "mcp-removed" &&
            !desiredNames.has(operation.name) &&
            !liveNames.has(operation.name) &&
            !managedNames.has(operation.name)
        )
        .map((operation) => operation.name)
    ),
  ].sort(compareText);
  return Object.freeze(
    names.map((name) =>
      Object.freeze({
        kind: "mcp-absent" as const,
        subject: name,
        detail: "Host-scoped HTTP MCP server was retired.",
      })
    )
  );
}

function commandPlan(
  operation: NativeCommandPlan["operation"],
  condition: ProviderSyncCommandCondition
): NativeCommandPlan {
  return Object.freeze({ kind: "Command", operation, condition });
}

/** Shows the admitted native sequence without evaluating post-mutation conditions. */
export function previewNativeTargetPlan(
  content: SelectedContent,
  assessment: NativeAvailableTargetAssessment,
  plan: readonly NativeMutationPlanStep[]
): ProviderSyncPreviewTarget {
  const observed = {
    target: assessment.target,
    operations: [] as const,
    issues: assessment.issues,
    facts: assessment.facts,
  };
  if (!assessment.needsMutation) {
    return Object.freeze({ ...observed, classification: "Converged", plannedSteps: [] });
  }
  const identity = content.marketplace.identity;
  return Object.freeze({
    ...observed,
    classification: "Planned",
    plannedSteps: Object.freeze(
      plan.map((step): ProviderSyncPlannedStep => {
        switch (step.kind) {
          case "GuardMarketplaceRefresh":
            return {
              kind:
                assessment.target.provider === "claude"
                  ? "guard-marketplace-refresh"
                  : "guard-marketplace-removal",
              identity,
            };
          case "VerifyMember":
            return { kind: "verify-member", selector: step.plan.selector };
          case "RetireOmitted":
            return {
              kind: "retire-omitted",
              identity,
              ...(assessment.target.provider === "claude"
                ? {
                    lastInstallWarning:
                      "Sync rechecks omissions after marketplace changes. Removing the last Claude installation can delete saved options, secrets and persistent plugin data.",
                  }
                : {}),
              observedPluginSelectors: assessment.observedOmittedPluginSelectors,
              observedMcpNames: assessment.omittedMcpServers,
            };
          case "Command":
            return previewNativeCommand(
              step,
              assessment.inventory.antigravityHomeState === "Uninitialized"
            );
        }
      })
    ),
  });
}

function previewNativeCommand(
  step: NativeCommandPlan,
  initializesAntigravityHome: boolean
): ProviderSyncPlannedStep {
  const { condition, operation } = step;
  const command = { kind: "command", condition } as const;
  switch (operation.kind) {
    case "marketplace-added":
      return {
        ...command,
        action: "marketplace-add",
        identity: operation.identity,
        ...(initializesAntigravityHome ? { initializesAntigravityHome: true as const } : {}),
      };
    case "marketplace-removed":
      return { ...command, action: "marketplace-remove", identity: operation.identity };
    case "plugin-updated":
      return {
        ...command,
        action: "plugin-update",
        selector: operation.selector,
        scope: "user",
        cacheCheck:
          "The destination must be absent before sync. If this marketplace refresh stages files, sync verifies them before updating. If a previous attempt left that directory, publish a fresh plugin patch version.",
      };
    case "plugin-installed":
      return { ...command, action: "plugin-install", selector: operation.selector };
    case "plugin-enabled":
      return { ...command, action: "plugin-enable", selector: operation.selector };
    case "plugin-removed":
      return { ...command, action: "plugin-remove", selector: operation.selector };
    case "mcp-added":
      return { ...command, action: "mcp-add", name: operation.name, url: operation.url };
    case "mcp-removed":
      return { ...command, action: "mcp-remove", name: operation.name };
  }
}

function nativeOperationPostcondition(
  content: SelectedContent,
  operation: ConfirmedNativeOperation,
  inventory: NativeProviderInventory
): boolean {
  switch (operation.kind) {
    case "marketplace-removed":
      return !inventory.marketplaces.some(
        (marketplace) => marketplace.identity === operation.identity
      );
    case "marketplace-added":
      return hasOneExactMarketplace(inventory, content);
    case "plugin-removed":
      return !pluginSelectorIsPresent(inventory, operation.selector);
    case "plugin-updated": {
      const live = installedPlugin(inventory, operation.selector);
      return (
        inventory.provider === "claude" &&
        live?.scope === "user" &&
        live.version !== null &&
        live.version ===
          content.members.find((member) => member.pluginId === live.name)?.claudeVersion &&
        hasOneExactMarketplace(inventory, content)
      );
    }
    case "plugin-installed":
      return installedPlugin(inventory, operation.selector) !== undefined;
    case "plugin-enabled":
      return installedPlugin(inventory, operation.selector)?.enabled === true;
    case "mcp-removed":
      return (
        !inventory.mcpServers.some((server) => server.name === operation.name) &&
        !inventory.managedMcpServers.some((server) => server.name === operation.name)
      );
    case "mcp-added": {
      const desired = content.hostMcpServers.find((entry) => entry.name === operation.name);
      return desired === undefined
        ? hasExactMcpServer(inventory, operation.name, operation.url)
        : hasExactManagedMcpServer(inventory, operation.name, operation.url, desired.ownerPluginId);
    }
  }
}

function pluginSelectorIsPresent(inventory: NativeProviderInventory, selector: string): boolean {
  return (
    observedPlugin(inventory, selector) !== undefined ||
    inventory.pluginConfig?.selectors.includes(selector) === true
  );
}

function hasExactMcpServer(inventory: NativeProviderInventory, name: string, url: string): boolean {
  const live = inventory.mcpServers.find((entry) => entry.name === name);
  return (
    live !== undefined && live.transport === "http" && live.url === url && live.enabled !== false
  );
}

function hasExactManagedMcpServer(
  inventory: NativeProviderInventory,
  name: string,
  url: string,
  ownerPluginId: string
): boolean {
  return (
    hasExactMcpServer(inventory, name, url) &&
    inventory.managedMcpServers.some(
      (record) =>
        record.name === name && record.url === url && record.ownerPluginId === ownerPluginId
    )
  );
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
