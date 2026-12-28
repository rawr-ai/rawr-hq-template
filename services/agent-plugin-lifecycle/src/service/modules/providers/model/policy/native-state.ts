import type {
  ClaudePluginUpdateInput,
  NativeMarketplaceSource,
  NativeProviderCapabilities,
  NativeProviderInventory,
  NativeProviderMarketplaceObservation,
  NativeProviderPluginFileBatches,
  NativeProviderPluginFileBatchesReadInput,
  NativeProviderPluginFiles,
  NativeProviderPluginFilesReadInput,
  NativeProviderPluginObservation,
} from "@habitat-ai/resource-native-agent-provider";
import {
  MAX_NATIVE_PROVIDER_PLUGIN_FILE_BYTES,
  MAX_NATIVE_PROVIDER_PLUGIN_FILES,
  MAX_NATIVE_PROVIDER_PLUGIN_FILES_TOTAL_BYTES,
  MAX_NATIVE_PROVIDER_PLUGINS,
} from "@habitat-ai/resource-native-agent-provider";
import { decodeBase64 } from "../../../../model/policy/canonical-base64";
import { contentDigest } from "../../../../model/policy/release-digest";
import type {
  ConfirmedNativeOperation,
  ProviderId,
  ProviderIssue,
  ProviderSelectionPin,
  ProviderStatusTargetResult,
  ProviderSyncPreflightTarget,
  ProviderTarget,
  SimpleVerificationFactKind,
  VerificationFact,
} from "../dto/provider-lifecycle";
import { MAX_CONFIRMED_NATIVE_OPERATIONS, MAX_PROVIDER_FACTS } from "../dto/provider-lifecycle";
import type {
  SelectedContent,
  SelectedContentFile,
  SelectedContentMember,
  SelectedHostMcpServer,
} from "../dto/selected-content";
import { boundProviderIssues } from "./operation-result";
import { assessRuntimeCapabilities } from "./runtime-capabilities";
import { parseCanonicalLoopbackHttpUrl, providerIssue } from "./selected-content";

const MAX_OPERATIONS_PER_TARGET = MAX_CONFIRMED_NATIVE_OPERATIONS;

const MAX_PROVIDER_VERIFICATION_FILES = MAX_NATIVE_PROVIDER_PLUGIN_FILES;
const CODEX_DISABLED_REFRESH_VERSION = "codex-cli 0.180.0";

/** Determines whether canonical sync may retire omitted managed plugins. */
export interface NativeReconciliationPolicy {
  readonly retireOmitted: boolean;
}

/** One bounded native file batch selected for procedure-owned observation. */
export interface NativePluginFileReadPlan {
  readonly member: SelectedContentMember;
  readonly selector: string;
  readonly files: readonly SelectedContentFile[];
}

/** Pure classification of one native file batch against selected bytes. */
export interface NativePluginFileAssessment {
  readonly selector: string;
  readonly matches: boolean;
  readonly failed: boolean;
  readonly facts: readonly VerificationFact[];
  readonly issues: readonly ProviderIssue[];
}

/** Pure assessment of one selected host-scoped HTTP MCP server against live inventory. */
export interface NativeHostMcpAssessment {
  readonly server: SelectedHostMcpServer;
  readonly present: boolean;
  readonly exact: boolean;
  readonly replace: boolean;
}

interface NativeMemberAssessment {
  readonly member: SelectedContentMember;
  readonly selector: string;
  readonly installed: boolean;
  readonly enabled: boolean | null;
  readonly filesMatch: boolean;
  readonly update?: ClaudePluginUpdateInput;
  readonly preservedDisabledVersion?: string;
}

interface NativeTargetAssessmentBase {
  readonly target: ProviderTarget;
  readonly marketplacePresent: boolean;
  readonly marketplaceExact: boolean;
  readonly marketplaceRefreshRequired: boolean;
  readonly members: readonly NativeMemberAssessment[];
  readonly mcpServers: readonly NativeHostMcpAssessment[];
  readonly selectedStaleMcpServers: readonly string[];
  readonly omittedMcpServers: readonly string[];
  readonly facts: readonly VerificationFact[];
  readonly issues: readonly ProviderIssue[];
  readonly collision: boolean;
  readonly failed: boolean;
  readonly needsMutation: boolean;
}

/** Validated native target state available for status or mutation planning. */
export interface NativeAvailableTargetAssessment extends NativeTargetAssessmentBase {
  readonly kind: "Available";
  readonly capabilities: NativeProviderCapabilities;
  readonly inventory: NativeProviderInventory;
  readonly observedOmittedPluginSelectors: readonly string[];
}

/** Typed target refusal produced when native observation cannot be admitted. */
export interface NativeUnavailableTargetAssessment extends NativeTargetAssessmentBase {
  readonly kind: "Unavailable";
  readonly marketplacePresent: false;
  readonly marketplaceExact: false;
  readonly marketplaceRefreshRequired: false;
  readonly collision: false;
  readonly failed: true;
  readonly needsMutation: false;
}

/** Effect-free Provider preflight result; live sessions remain procedure-local. */
export type NativeTargetAssessment =
  NativeAvailableTargetAssessment | NativeUnavailableTargetAssessment;

function providerPluginSelector(member: SelectedContentMember, identity: string): string {
  return `${member.pluginId}@${identity}`;
}

/** Determines whether an observed marketplace is the exact selected source. */
export function marketplaceSourceMatches(
  provider: ProviderId,
  observed: NativeProviderMarketplaceObservation,
  desired: NativeMarketplaceSource
): boolean {
  const source = observed.source;
  if (source === null || source.kind !== desired.kind) return false;
  if (source.kind === "local" && desired.kind === "local") return source.root === desired.root;
  if (source.kind !== "git" || desired.kind !== "git") return false;
  return (
    source.repositoryUrl === desired.repositoryUrl &&
    (source.revision === desired.revision || (provider !== "claude" && source.revision === null))
  );
}

/** Determines whether an observed marketplace belongs to the selected source family. */
export function marketplaceSourceIsRelated(
  observed: NativeProviderMarketplaceObservation,
  desired: NativeMarketplaceSource
): boolean {
  const source = observed.source;
  if (source === null || source.kind !== desired.kind) return false;
  if (source.kind === "git" && desired.kind === "git") {
    return source.repositoryUrl === desired.repositoryUrl;
  }
  return source.kind === "local" && desired.kind === "local" && source.root === desired.root;
}

/** Selects the bounded payload manifest required for native file verification. */
export function verificationFiles(
  member: SelectedContentMember,
  provider: ProviderId
): readonly SelectedContentFile[] | null {
  if (provider === "antigravity") {
    if (
      member.antigravityManifest === null ||
      member.antigravityManifest.length > MAX_PROVIDER_VERIFICATION_FILES
    ) {
      return null;
    }
    return Object.freeze(
      [...member.antigravityManifest].sort((left, right) => compareText(left.path, right.path))
    );
  }
  const manifestPath =
    provider === "codex" ? ".codex-plugin/plugin.json" : ".claude-plugin/plugin.json";
  if (!member.manifest.some((file) => file.path === manifestPath)) return null;
  if (member.manifest.length > MAX_PROVIDER_VERIFICATION_FILES) return null;
  return Object.freeze(
    [...member.manifest].sort((left, right) => compareText(left.path, right.path))
  );
}

function codexConfigDisables(
  inventory: NativeProviderInventory,
  marketplaceIdentity: string,
  selector: string
): boolean {
  return (
    inventory.pluginConfig?.marketplaceIdentity === marketplaceIdentity &&
    inventory.pluginConfig.disabledSelectors?.includes(selector) === true
  );
}

function codexDisablementRequiresPreservation(
  inventory: NativeProviderInventory,
  identity: string,
  selector: string,
  live: NativeProviderPluginObservation | undefined
): boolean {
  const config = inventory.pluginConfig;
  return (
    live?.enabled === false ||
    codexConfigDisables(inventory, identity, selector) ||
    (config?.marketplaceIdentity === identity &&
      config.selectors.includes(selector) &&
      config.disabledSelectors === undefined &&
      live?.enabled !== true)
  );
}

/** Refuses a command that would touch a selected member with unadmitted disablement evidence. */
export function codexDisabledMutationIssue(
  content: SelectedContent,
  before: NativeAvailableTargetAssessment,
  inventory: NativeProviderInventory,
  operation: ConfirmedNativeOperation
): ProviderIssue | undefined {
  if (inventory.provider !== "codex") return undefined;
  const marketplaceChange =
    operation.kind === "marketplace-removed" || operation.kind === "marketplace-added";
  const selector =
    operation.kind === "plugin-removed" || operation.kind === "plugin-installed"
      ? operation.selector
      : undefined;
  if (!marketplaceChange && selector === undefined) return undefined;

  const identity = content.marketplace.identity;
  for (const member of before.members) {
    if (
      marketplaceChange
        ? member.preservedDisabledVersion !== undefined
        : member.selector !== selector
    ) {
      continue;
    }
    const live = inventory.plugins.find(
      (entry) => entry.selector === member.selector && entry.marketplaceIdentity === identity
    );
    if (codexDisablementRequiresPreservation(inventory, identity, member.selector, live)) {
      return providerIssue(
        "PluginDisabled",
        `Codex disablement evidence for ${member.selector} was not admitted by preflight. Re-run from fresh provider state.`,
        member.member.pluginId
      );
    }
  }
  return undefined;
}

function codexDisabledMemberVersion(
  content: SelectedContent,
  inventory: NativeProviderInventory,
  selector: string,
  verified: NativePluginFileAssessment | undefined,
  requireExactMarketplace: boolean
): string | undefined {
  const { identity, source } = content.marketplace;
  if (
    !codexConfigDisables(inventory, identity, selector) ||
    !verified?.matches ||
    verified.failed
  ) {
    return undefined;
  }
  const marketplaces = inventory.marketplaces.filter((entry) => entry.identity === identity);
  const marketplace = marketplaces[0];
  if (
    marketplaces.length !== 1 ||
    marketplace === undefined ||
    !marketplaceSourceIsRelated(marketplace, source) ||
    (requireExactMarketplace &&
      source.kind === "git" &&
      (marketplace.source?.kind !== "git" || marketplace.source.revision !== source.revision))
  ) {
    return undefined;
  }
  const plugins = inventory.plugins.filter((entry) => entry.selector === selector);
  const plugin = plugins[0];
  return plugins.length === 1 &&
    plugin?.marketplaceIdentity === identity &&
    plugin.installed &&
    plugin.enabled === false
    ? (plugin.version ?? undefined)
    : undefined;
}

function codexDisabledMemberIssue(member: SelectedContentMember, selector: string): ProviderIssue {
  return providerIssue(
    "PluginDisabled",
    `Cannot verify preservation of disabled Codex plugin ${selector} with its selected files and installed version.`,
    member.pluginId
  );
}

/** Binds the member evidence for one Codex home to its existing SSH selection pin. */
export function codexDisabledPreservationDigest(
  assessment: NativeAvailableTargetAssessment,
  selectionPin: ProviderSelectionPin
): string {
  const members = assessment.members
    .flatMap(({ selector, preservedDisabledVersion }) =>
      preservedDisabledVersion === undefined ? [] : [[selector, preservedDisabledVersion] as const]
    )
    .sort(([left], [right]) => compareText(left, right));
  return contentDigest(
    new TextEncoder().encode(
      JSON.stringify(["codex-disabled-preservation", selectionPin, assessment.target.home, members])
    )
  );
}

/** Requires each disabled member admitted before mutation to retain the same native evidence. */
export function codexDisabledPreservationIssue(
  content: SelectedContent,
  before: NativeAvailableTargetAssessment,
  inventory: NativeProviderInventory,
  fileAssessments: readonly NativePluginFileAssessment[],
  requireExactMarketplace: boolean
): ProviderIssue | undefined {
  for (const member of before.members) {
    if (member.preservedDisabledVersion === undefined) continue;
    const verified = fileAssessments.find((entry) => entry.selector === member.selector);
    const version = codexDisabledMemberVersion(
      content,
      inventory,
      member.selector,
      verified,
      requireExactMarketplace
    );
    if (version !== member.preservedDisabledVersion) {
      return codexDisabledMemberIssue(member.member, member.selector);
    }
  }
  return undefined;
}

/**
 * Plans the exact native file batches required to assess installed selected members.
 *
 * @remarks
 * The procedure executes these plans in selected-member order. Policy receives
 * only admitted observations and never retains the live provider session.
 */
export function planNativePluginFileReads(
  content: SelectedContent,
  target: ProviderTarget,
  inventory: NativeProviderInventory
): readonly NativePluginFileReadPlan[] {
  const plans: NativePluginFileReadPlan[] = [];
  for (const member of content.members) {
    const selector = providerPluginSelector(member, content.marketplace.identity);
    if (installedPlugin(inventory, selector) === undefined) continue;
    const files = verificationFiles(member, target.provider);
    if (files === null) continue;
    plans.push(Object.freeze({ member, selector, files }));
  }
  return Object.freeze(plans);
}

/**
 * Groups file-read plans into the fewest aggregate-bounded native reads, in plan order.
 *
 * @remarks
 * One group costs one native listing, so the listing count follows the selected byte and
 * file totals instead of the member count. A plan that exceeds a bound alone keeps its own
 * group and is refused by the provider, exactly as a single oversized read is.
 */
export function batchNativePluginFileReads(
  plans: readonly NativePluginFileReadPlan[]
): readonly (readonly NativePluginFileReadPlan[])[] {
  const batches: NativePluginFileReadPlan[][] = [];
  let current: NativePluginFileReadPlan[] = [];
  let selectors = new Set<string>();
  let files = 0;
  let bytes = 0;
  for (const plan of plans) {
    const planBytes = plan.files.reduce((total, file) => total + file.byteLength, 0);
    if (
      current.length > 0 &&
      (current.length === MAX_NATIVE_PROVIDER_PLUGINS ||
        selectors.has(plan.selector) ||
        files + plan.files.length > MAX_NATIVE_PROVIDER_PLUGIN_FILES ||
        bytes + planBytes > MAX_NATIVE_PROVIDER_PLUGIN_FILES_TOTAL_BYTES)
    ) {
      batches.push(current);
      current = [];
      selectors = new Set();
      files = 0;
      bytes = 0;
    }
    current.push(plan);
    selectors.add(plan.selector);
    files += plan.files.length;
    bytes += planBytes;
  }
  if (current.length > 0) batches.push(current);
  return Object.freeze(batches.map((batch) => Object.freeze(batch)));
}

/** Maps a normalized payload file mode into the provider wire format. */
function nativePluginFileMode(mode: SelectedContentFile["mode"]): "0644" | "0755" {
  return mode === 0o755 ? "0755" : "0644";
}

/** Projects one plan into a whole-manifest provider read with complete-tree verification. */
export function nativePluginFileReadRequest(
  plan: NativePluginFileReadPlan
): NativeProviderPluginFilesReadInput {
  return Object.freeze({
    selector: plan.selector,
    verifyCompleteTree: true as const,
    files: Object.freeze(
      plan.files.map((file) =>
        Object.freeze({
          relativePath: file.path,
          maxBytes: file.byteLength,
          mode: nativePluginFileMode(file.mode),
        })
      )
    ),
  });
}

/** Projects one group of plans into the provider's exact point-addressed read request. */
export function nativePluginFileBatchRequest(
  batch: readonly NativePluginFileReadPlan[]
): NativeProviderPluginFileBatchesReadInput {
  return Object.freeze({
    plugins: Object.freeze(batch.map(nativePluginFileReadRequest)),
  });
}

/** Classifies every plan of one group as failed with a plan-specific detail. */
export function failedNativePluginFileBatch(
  batch: readonly NativePluginFileReadPlan[],
  detail: (plan: NativePluginFileReadPlan) => string
): readonly NativePluginFileAssessment[] {
  return Object.freeze(batch.map((plan) => failedNativePluginFiles(plan, detail(plan))));
}

/**
 * Classifies one TypeBox-admitted multi-plugin observation against its group of plans.
 *
 * @remarks
 * Outcomes correlate with plans by position and selector. Exact byte identity stays with
 * `assessNativePluginFiles`; an unavailable plugin fails only its own plan.
 */
export function assessNativePluginFileBatch(
  batch: readonly NativePluginFileReadPlan[],
  observed: NativeProviderPluginFileBatches
): readonly NativePluginFileAssessment[] {
  const invalid = (plan: NativePluginFileReadPlan) =>
    `Native provider returned an invalid file batch for ${plan.selector}.`;
  if (observed.plugins.length !== batch.length) {
    return failedNativePluginFileBatch(batch, invalid);
  }
  return Object.freeze(
    batch.map((plan, index) => {
      const outcome = observed.plugins.at(index);
      if (outcome === undefined) return failedNativePluginFiles(plan, invalid(plan));
      if (outcome.kind === "Observed") return assessNativePluginFiles(plan, outcome.observation);
      return outcome.selector === plan.selector
        ? failedNativePluginFiles(
            plan,
            `Could not read the selected files for ${plan.selector}: ${outcome.detail}`
          )
        : failedNativePluginFiles(plan, invalid(plan));
    })
  );
}

/**
 * Classifies one TypeBox-admitted native file batch against selected bytes.
 *
 * @remarks
 * Structural validation belongs to the procedure boundary. This policy owns
 * exact member identity, ordering, byte length, and digest semantics.
 */
export function assessNativePluginFiles(
  plan: NativePluginFileReadPlan,
  observed: NativeProviderPluginFiles
): NativePluginFileAssessment {
  const facts: VerificationFact[] = [];
  const issues: ProviderIssue[] = [];
  let failed = false;
  if (observed.selector !== plan.selector || observed.files.length !== plan.files.length) {
    return failedNativePluginFiles(
      plan,
      `Native provider returned an invalid file batch for ${plan.selector}.`
    );
  }
  if (observed.completeTreeMatches === undefined) {
    return failedNativePluginFiles(
      plan,
      `Native provider omitted complete-tree verification for ${plan.selector}.`
    );
  }
  for (const [index, file] of plan.files.entries()) {
    const item = observed.files.at(index);
    if (item === undefined) {
      return failedNativePluginFiles(
        plan,
        `Native provider omitted a file observation for ${plan.selector}/${file.path}.`
      );
    }
    if (item.relativePath !== file.path) {
      failed = true;
      issues.push(
        providerIssue(
          "NativeObservationFailed",
          `Native provider returned another file for ${plan.selector}/${file.path}.`,
          plan.member.pluginId
        )
      );
      continue;
    }
    if (item.kind === "Missing" || item.kind === "TooLarge") {
      issues.push(
        providerIssue(
          item.kind === "Missing" ? "PluginFileMissing" : "PluginFileMismatch",
          item.kind === "Missing"
            ? `Installed plugin ${plan.selector} is missing ${file.path}.`
            : `Installed plugin file exceeds the selected size: ${plan.selector}/${file.path}.`,
          plan.member.pluginId
        )
      );
      continue;
    }
    if (item.mode === undefined) {
      return failedNativePluginFiles(
        plan,
        `Native provider omitted the requested mode for ${plan.selector}/${file.path}.`
      );
    }
    const decoded = decodeBase64(
      item.contentBase64,
      `nativeProviderPluginFiles.${plan.selector}.${file.path}`
    );
    const bytes = decoded.ok ? decoded.value : null;
    const expectedMode = nativePluginFileMode(file.mode);
    if (
      bytes === null ||
      bytes.byteLength > MAX_NATIVE_PROVIDER_PLUGIN_FILE_BYTES ||
      item.byteLength !== bytes.byteLength ||
      item.byteLength !== file.byteLength ||
      item.mode !== expectedMode ||
      contentDigest(bytes) !== file.contentDigest
    ) {
      issues.push(
        providerIssue(
          "PluginFileMismatch",
          `Installed plugin file differs from selected content: ${plan.selector}/${file.path}.`,
          plan.member.pluginId
        )
      );
      continue;
    }
    pushFact(facts, "plugin-file", `${plan.selector}/${file.path}`, file.contentDigest);
  }
  if (!observed.completeTreeMatches) {
    issues.push(
      providerIssue(
        "PluginFileMismatch",
        `Installed plugin ${plan.selector} does not match the complete selected file tree.`,
        plan.member.pluginId
      )
    );
  }
  return Object.freeze({
    selector: plan.selector,
    matches: issues.length === 0,
    failed,
    facts: Object.freeze(facts),
    issues: Object.freeze(issues),
  });
}

/** Classifies a typed or structurally invalid native file observation. */
export function failedNativePluginFiles(
  plan: NativePluginFileReadPlan,
  detail: string
): NativePluginFileAssessment {
  return Object.freeze({
    selector: plan.selector,
    matches: false,
    failed: true,
    facts: Object.freeze([]),
    issues: Object.freeze([providerIssue("NativeObservationFailed", detail, plan.member.pluginId)]),
  });
}

/**
 * Assesses one validated native target from procedure-observed inventory and file facts.
 *
 * @param content - Exact selected content whose native state is assessed.
 * @param target - Canonical provider target associated with the observation.
 * @param capabilities - TypeBox-admitted provider command capabilities.
 * @param inventory - TypeBox-admitted live provider inventory.
 * @param fileAssessments - Pure classifications of procedure-owned file reads.
 * @param policy - Omitted-member policy for the calling operation.
 * @param mutationIntent - Whether missing command capabilities block this preflight.
 */
export function assessNativeTarget(
  content: SelectedContent,
  target: ProviderTarget,
  capabilities: NativeProviderCapabilities,
  inventory: NativeProviderInventory,
  fileAssessments: readonly NativePluginFileAssessment[],
  policy: NativeReconciliationPolicy,
  mutationIntent: boolean,
  previous?: NativeTargetAssessment,
  requireExactDisabledMarketplace = false
): NativeAvailableTargetAssessment {
  const issues: ProviderIssue[] = [];
  const facts: VerificationFact[] = [];
  const priorityFacts: VerificationFact[] = [];
  let collision = false;
  let failed = false;
  let needsMutation = false;
  const identity = content.marketplace.identity;
  const marketplaceMatches = inventory.marketplaces.filter(
    (marketplace) => marketplace.identity === identity
  );
  if (marketplaceMatches.length > 1) {
    collision = true;
    issues.push(
      providerIssue(
        "MarketplaceCollision",
        `Provider reports more than one ${identity} marketplace.`
      )
    );
  }
  const marketplace = marketplaceMatches[0];
  const marketplaceExact =
    marketplace !== undefined &&
    marketplaceSourceMatches(inventory.provider, marketplace, content.marketplace.source);
  if (marketplace === undefined) {
    needsMutation = true;
    issues.push(providerIssue("MarketplaceDrift", `Marketplace ${identity} is absent.`));
  } else if (
    target.provider === "claude" &&
    marketplaceRevisionIsUnobservable(marketplace, content.marketplace.source)
  ) {
    failed = true;
    issues.push(
      providerIssue(
        "NativeObservationFailed",
        "Claude did not report the Git revision for " +
          identity +
          ". Verify its pin and preview again."
      )
    );
  } else if (!marketplaceExact) {
    if (!marketplaceSourceIsRelated(marketplace, content.marketplace.source)) {
      collision = true;
      issues.push(
        providerIssue(
          "MarketplaceCollision",
          `Marketplace ${identity} is owned by an unrelated source.`
        )
      );
    } else {
      needsMutation = true;
      issues.push(
        providerIssue("MarketplaceDrift", `Marketplace ${identity} is on a different revision.`)
      );
    }
  } else {
    pushFact(facts, "marketplace-source", identity, "Marketplace source matches the selection.");
  }

  if (target.provider === "antigravity") {
    const desiredNames = new Map<string, SelectedContentMember["pluginId"]>(
      content.members.map((member) => [member.pluginId, member.pluginId])
    );
    for (const live of inventory.plugins) {
      if (!live.installed || live.marketplaceIdentity === identity) continue;
      const pluginId = desiredNames.get(live.name.toLowerCase());
      if (pluginId === undefined) continue;
      collision = true;
      issues.push(
        providerIssue(
          "PluginCollision",
          `Plugin name ${live.name} occupies the Antigravity install slot under ${live.marketplaceIdentity}.`,
          pluginId
        )
      );
    }
  }

  const members: NativeMemberAssessment[] = [];
  for (const member of content.members) {
    const selector = providerPluginSelector(member, identity);
    if (target.provider === "antigravity") {
      for (const omitted of member.antigravityOmittedMcpServers) {
        pushRecordFact(
          facts,
          Object.freeze({
            kind: "mcp-omitted",
            pluginId: member.pluginId,
            name: omitted.name,
            reason: omitted.reason,
            subject: `${selector}:${omitted.name}`,
            detail: `Omitted MCP server ${omitted.name} from Antigravity projection (${omitted.reason}).`,
          })
        );
      }
    }
    const live = inventory.plugins.find(
      (plugin) => plugin.selector === selector && plugin.marketplaceIdentity === identity
    );
    const verified = fileAssessments.find((assessment) => assessment.selector === selector);
    const previousVersion = previous?.members.find(
      (entry) => entry.selector === selector
    )?.preservedDisabledVersion;
    const protectDisabled =
      target.provider === "codex" &&
      (previousVersion !== undefined ||
        codexDisablementRequiresPreservation(inventory, identity, selector, live));
    const preservedDisabledVersion = protectDisabled
      ? codexDisabledMemberVersion(
          content,
          inventory,
          selector,
          verified,
          requireExactDisabledMarketplace
        )
      : undefined;
    if (protectDisabled) {
      if (
        preservedDisabledVersion === undefined ||
        (previousVersion !== undefined && preservedDisabledVersion !== previousVersion)
      ) {
        failed = true;
        issues.push(codexDisabledMemberIssue(member, selector));
      } else {
        pushFact(
          priorityFacts,
          "plugin-disabled",
          selector,
          "Codex user configuration explicitly disables this installed, verified plugin."
        );
      }
    }
    if (target.provider === "antigravity" && member.antigravityProjectionError !== undefined) {
      failed = true;
      issues.push(
        providerIssue("DesiredContentInvalid", member.antigravityProjectionError, member.pluginId)
      );
      members.push({
        member,
        selector,
        installed: live?.installed ?? false,
        enabled: live?.enabled ?? null,
        filesMatch: false,
      });
      continue;
    }
    if (live === undefined || !live.installed) {
      needsMutation = true;
      issues.push(
        providerIssue("PluginMissing", `Plugin ${selector} is not installed.`, member.pluginId)
      );
      members.push({
        member,
        selector,
        installed: false,
        enabled: null,
        filesMatch: false,
      });
      continue;
    }
    pushFact(
      facts,
      "plugin-installed",
      selector,
      "Plugin is installed from the selected marketplace."
    );
    if (previous?.kind === "Available" && target.provider === "claude") {
      const expected = previous.members.find((entry) => entry.selector === selector)?.update;
      if (
        expected &&
        !mutationIntent &&
        (live.scope !== "user" || live.version !== expected.selectedVersion)
      ) {
        failed = true;
        issues.push(
          providerIssue(
            "VerificationFailed",
            "Reinspect the updated user registration for " + selector + ".",
            member.pluginId
          )
        );
      }
    }
    const enabled = live.enabled;
    if (target.provider !== "codex" && enabled !== true) {
      needsMutation = true;
      issues.push(
        providerIssue(
          "PluginDisabled",
          enabled === null
            ? `${target.provider === "claude" ? "Claude" : "Antigravity"} did not report enabled state for ${selector}.`
            : `Plugin ${selector} is disabled.`,
          member.pluginId
        )
      );
    } else if (enabled === true && !protectDisabled) {
      pushFact(facts, "plugin-enabled", selector, "Plugin is enabled for the provider.");
    }
    const files = verificationFiles(member, target.provider);
    if (files === null) {
      failed = true;
      issues.push(
        providerIssue(
          "DesiredContentInvalid",
          `Plugin ${member.pluginId} lacks a bounded ${target.provider} manifest and verification set.`,
          member.pluginId
        )
      );
      members.push({ member, selector, installed: true, enabled, filesMatch: false });
      continue;
    }
    if (verified === undefined) {
      failed = true;
      needsMutation = true;
      issues.push(
        providerIssue(
          "NativeObservationFailed",
          `Native provider did not return the selected file batch for ${selector}.`,
          member.pluginId
        )
      );
      members.push({ member, selector, installed: true, enabled, filesMatch: false });
      continue;
    }
    for (const fact of verified.facts) pushRecordFact(facts, fact);
    if (verified.failed) failed = true;
    if (!verified.matches) {
      needsMutation = true;
      issues.push(...verified.issues);
    }
    let update: ClaudePluginUpdateInput | undefined;
    if (mutationIntent && target.provider === "claude" && !verified.failed && !verified.matches) {
      const source = content.marketplace.source;
      const selectedVersion = member.claudeVersion;
      const reject = (detail: string) => {
        failed = true;
        issues.unshift(
          providerIssue(
            "CapabilityMissing",
            `Cannot refresh ${selector}. ${detail}`,
            member.pluginId
          )
        );
      };
      if (live.scope !== "user") {
        reject("Verify a single user-scope Claude registration and preview again.");
      } else if (source.kind === "local") {
        reject("Use a fresh disposable Claude home for local plugin tests.");
      } else if (!marketplace || !marketplaceSourceIsRelated(marketplace, source)) {
        reject("Restore the selected Git marketplace registration and preview again.");
      } else if (!live.version) {
        reject("Restore a verifiable installed Claude version and preview again.");
      } else if (!selectedVersion || selectedVersion === live.version) {
        reject(
          "Publish the selected files under a fresh Claude plugin patch version and select the new release."
        );
      } else if (!new Set<string>(capabilities.capabilities).has("plugin-update")) {
        reject("Use a Claude installation supporting user-scoped plugin update.");
      } else {
        update = {
          selector,
          source,
          installedVersion: live.version,
          installedEnabled: live.enabled,
          selectedVersion,
        };
      }
    }
    members.push({
      member,
      selector,
      installed: true,
      enabled,
      ...(update ? { update } : {}),
      filesMatch: verified.matches,
      ...(preservedDisabledVersion === undefined ? {} : { preservedDisabledVersion }),
    });
  }

  const marketplaceRefreshRequired =
    !marketplaceExact ||
    (marketplaceRevisionIsUnobservable(marketplace, content.marketplace.source) &&
      members.some((member) => !member.installed || !member.filesMatch));
  if (marketplaceRefreshRequired && marketplaceExact) {
    needsMutation = true;
    issues.push(
      providerIssue(
        "MarketplaceDrift",
        `Marketplace ${identity} must be refreshed before selected bytes can be repaired.`
      )
    );
  }

  if (
    marketplaceRefreshRequired &&
    capabilities.provider === "codex" &&
    capabilities.version !== CODEX_DISABLED_REFRESH_VERSION &&
    members.some((member) => member.preservedDisabledVersion !== undefined)
  ) {
    failed = true;
    issues.push(
      providerIssue(
        "CapabilityMissing",
        `Preserving an installed disabled plugin across marketplace refresh requires ${CODEX_DISABLED_REFRESH_VERSION}. Observed ${capabilities.version}.`
      )
    );
  }

  const candidateOmitted = candidateOmittedSelectors(content, inventory);
  const ownershipIssue = policy.retireOmitted
    ? codexOmittedPluginOwnershipIssue(content, inventory, candidateOmitted)
    : undefined;
  if (ownershipIssue !== undefined) {
    collision = true;
    issues.push(ownershipIssue);
  }
  const omittedSelectors = Object.freeze(
    marketplaceMatches.length === 1 && marketplaceExact ? candidateOmitted : []
  );
  if (policy.retireOmitted && ownershipIssue === undefined && omittedSelectors.length > 0) {
    needsMutation = true;
    for (const selector of omittedSelectors) {
      issues.push(
        providerIssue(
          "OmittedPluginPresent",
          `Managed plugin ${selector} is absent from the selected complete set.`
        )
      );
    }
  }

  const mcpServers: NativeHostMcpAssessment[] = [];
  const selectedStaleNames: string[] = [];
  const omittedStaleNames: string[] = [];
  const ledgerByName = new Map(
    inventory.managedMcpServers.map((record) => [record.name, record] as const)
  );
  for (const desired of content.hostMcpServers) {
    const liveMcp = inventory.mcpServers.find((entry) => entry.name === desired.name);
    const ledgerEntry = ledgerByName.get(desired.name);
    const isManaged =
      ledgerEntry !== undefined &&
      liveMcp !== undefined &&
      liveMcp.transport === "http" &&
      liveMcp.url === ledgerEntry.url;
    if (liveMcp === undefined) {
      needsMutation = true;
      issues.push(
        providerIssue(
          "McpServerMissing",
          `Host MCP server ${desired.name} is not configured.`,
          desired.ownerPluginId
        )
      );
      mcpServers.push(
        Object.freeze({ server: desired, present: false, exact: false, replace: false })
      );
      continue;
    }
    if (
      liveMcp.transport !== "http" ||
      liveMcp.url === null ||
      parseCanonicalLoopbackHttpUrl(liveMcp.url) === undefined
    ) {
      collision = true;
      issues.push(
        providerIssue(
          "McpServerCollision",
          `MCP server ${desired.name} uses a non-loopback or non-HTTP configuration.`,
          desired.ownerPluginId
        )
      );
      mcpServers.push(
        Object.freeze({ server: desired, present: true, exact: false, replace: false })
      );
      continue;
    }

    if (liveMcp.url !== desired.url) {
      if (!isManaged) {
        collision = true;
        issues.push(
          providerIssue(
            "McpServerCollision",
            `MCP server ${desired.name} is configured with unmanaged URL ${liveMcp.url}.`,
            desired.ownerPluginId
          )
        );
        mcpServers.push(
          Object.freeze({ server: desired, present: true, exact: false, replace: false })
        );
      } else {
        needsMutation = true;
        issues.push(
          providerIssue(
            "McpServerDrift",
            `Host MCP server ${desired.name} points to ${liveMcp.url} instead of ${desired.url}.`,
            desired.ownerPluginId
          )
        );
        mcpServers.push(
          Object.freeze({ server: desired, present: true, exact: false, replace: true })
        );
      }
      continue;
    }

    if (liveMcp.enabled === false) {
      if (!isManaged) {
        collision = true;
        issues.push(
          providerIssue(
            "McpServerCollision",
            `MCP server ${desired.name} is disabled by unmanaged configuration.`,
            desired.ownerPluginId
          )
        );
        mcpServers.push(
          Object.freeze({ server: desired, present: true, exact: false, replace: false })
        );
      } else {
        needsMutation = true;
        issues.push(
          providerIssue(
            "McpServerDisabled",
            `Host MCP server ${desired.name} is disabled.`,
            desired.ownerPluginId
          )
        );
        mcpServers.push(
          Object.freeze({ server: desired, present: true, exact: false, replace: true })
        );
      }
      continue;
    }

    if (isManaged && ledgerEntry.ownerPluginId !== desired.ownerPluginId) {
      needsMutation = true;
      issues.push(
        providerIssue(
          "McpServerDrift",
          `Host MCP server ${desired.name} ownership moved from ${ledgerEntry.ownerPluginId} to ${desired.ownerPluginId}.`,
          desired.ownerPluginId
        )
      );
      mcpServers.push(
        Object.freeze({ server: desired, present: true, exact: false, replace: true })
      );
      continue;
    }

    pushFact(facts, "mcp-configured", desired.name, desired.url);
    mcpServers.push(Object.freeze({ server: desired, present: true, exact: true, replace: false }));
  }

  const desiredMcpNames = new Set<string>(content.hostMcpServers.map((server) => server.name));
  const selectedPluginIds = new Set<string>(content.members.map((member) => member.pluginId));
  for (const record of inventory.managedMcpServers) {
    if (desiredMcpNames.has(record.name) || !selectedPluginIds.has(record.ownerPluginId)) {
      continue;
    }
    const ownerMember = content.members.find((member) => member.pluginId === record.ownerPluginId);
    const liveMcp = inventory.mcpServers.find((entry) => entry.name === record.name);
    if (liveMcp !== undefined && (liveMcp.transport !== "http" || liveMcp.url !== record.url)) {
      collision = true;
      issues.push(
        providerIssue(
          "McpServerCollision",
          `MCP server ${record.name} was modified outside Habitat and cannot be retired.`,
          ownerMember?.pluginId
        )
      );
      continue;
    }
    needsMutation = true;
    selectedStaleNames.push(record.name);
    issues.push(
      providerIssue(
        "OmittedMcpServerPresent",
        `Managed host MCP server ${record.name} is no longer declared by selected plugin ${record.ownerPluginId}.`,
        ownerMember?.pluginId
      )
    );
  }

  if (policy.retireOmitted) {
    for (const record of inventory.managedMcpServers) {
      if (desiredMcpNames.has(record.name) || selectedPluginIds.has(record.ownerPluginId)) {
        continue;
      }
      const liveMcp = inventory.mcpServers.find((entry) => entry.name === record.name);
      if (liveMcp !== undefined && (liveMcp.transport !== "http" || liveMcp.url !== record.url)) {
        collision = true;
        issues.push(
          providerIssue(
            "McpServerCollision",
            `MCP server ${record.name} was modified outside Habitat and cannot be retired.`
          )
        );
        continue;
      }
      needsMutation = true;
      omittedStaleNames.push(record.name);
      issues.push(
        providerIssue(
          "OmittedMcpServerPresent",
          `Managed host MCP server ${record.name} belongs to an omitted plugin.`
        )
      );
    }
  }
  const selectedStaleMcpServers = Object.freeze(selectedStaleNames.sort(compareText));
  const candidateOmittedMcpServers = Object.freeze(omittedStaleNames.sort(compareText));

  const staleMcpRemovals = [...selectedStaleMcpServers, ...candidateOmittedMcpServers];
  const retiredPlugins =
    policy.retireOmitted &&
    ownershipIssue === undefined &&
    marketplaceMatches.length === 1 &&
    marketplace !== undefined &&
    marketplaceSourceIsRelated(marketplace, content.marketplace.source)
      ? candidateOmitted
      : [];
  const runtime = assessRuntimeCapabilities(
    content,
    inventory,
    retiredPlugins,
    staleMcpRemovals,
    members
      .filter((member) => member.preservedDisabledVersion !== undefined)
      .map((member) => member.selector)
  );
  collision ||= runtime.issues.some((issue) => issue.code === "RuntimeCapabilityConflict");
  if (runtime.visibility !== undefined) priorityFacts.unshift(runtime.visibility);
  issues.unshift(...runtime.issues);

  if (mutationIntent && !collision && !failed && needsMutation) {
    if (
      maximumPlannedOperations(
        target,
        marketplace !== undefined,
        marketplaceRefreshRequired,
        members,
        mcpServers,
        policy.retireOmitted ? candidateOmitted : [],
        staleMcpRemovals
      ) > MAX_OPERATIONS_PER_TARGET
    ) {
      failed = true;
      issues.push(
        providerIssue(
          "DesiredContentInvalid",
          "Selected native changes exceed the per-target operation bound."
        )
      );
    }
    const missing = missingMutationCapabilities(
      target,
      capabilities,
      marketplace !== undefined,
      marketplaceRefreshRequired,
      members,
      mcpServers,
      policy.retireOmitted ? candidateOmitted : [],
      staleMcpRemovals
    );
    if (missing.length > 0) {
      failed = true;
      issues.push(
        providerIssue(
          "CapabilityMissing",
          `Native provider lacks required commands: ${missing.join(", ")}.`
        )
      );
    }
  }

  const boundedIssues = boundProviderIssues(issues, runtime.omitted);
  return Object.freeze({
    kind: "Available",
    target,
    capabilities,
    inventory,
    observedOmittedPluginSelectors:
      marketplaceMatches.length === 1 &&
      marketplace !== undefined &&
      marketplaceSourceIsRelated(marketplace, content.marketplace.source)
        ? candidateOmitted
        : Object.freeze([]),
    marketplacePresent: marketplace !== undefined,
    marketplaceExact,
    marketplaceRefreshRequired,
    members: Object.freeze(members),
    mcpServers: Object.freeze(mcpServers),
    selectedStaleMcpServers,
    omittedMcpServers: candidateOmittedMcpServers,
    facts: Object.freeze([...priorityFacts, ...facts].slice(0, MAX_PROVIDER_FACTS)),
    issues: boundedIssues,
    collision,
    failed,
    needsMutation,
  });
}

/** Projects a typed or structurally invalid native observation as unavailable. */
export function unavailableNativeTarget(
  target: ProviderTarget,
  detail: string
): NativeUnavailableTargetAssessment {
  return Object.freeze({
    kind: "Unavailable",
    target,
    marketplaceExact: false,
    marketplacePresent: false,
    marketplaceRefreshRequired: false,
    members: Object.freeze([]),
    mcpServers: Object.freeze([]),
    selectedStaleMcpServers: Object.freeze([]),
    omittedMcpServers: Object.freeze([]),
    facts: Object.freeze([]),
    issues: Object.freeze([providerIssue("TargetUnavailable", detail)]),
    collision: false,
    failed: true,
    needsMutation: false,
  });
}

/** Projects one pure native assessment into the read-only status contract. */
export function statusTargetResult(assessment: NativeTargetAssessment): ProviderStatusTargetResult {
  const base = {
    target: assessment.target,
    operations: Object.freeze([]) as readonly [],
    facts: assessment.facts,
    issues: assessment.issues,
  };
  if (assessment.collision) return Object.freeze({ ...base, classification: "Blocked" as const });
  if (assessment.failed) return Object.freeze({ ...base, classification: "Failed" as const });
  if (assessment.needsMutation)
    return Object.freeze({ ...base, classification: "Drifted" as const });
  return Object.freeze({ ...base, classification: "Converged" as const });
}

/** Projects a mutation preflight that already matches selected content. */
export function convergedMutationTargetResult(
  assessment: NativeAvailableTargetAssessment
): ProviderSyncPreflightTarget {
  return Object.freeze({
    target: assessment.target,
    classification: "Converged",
    operations: Object.freeze([]),
    facts: assessment.facts,
    issues: assessment.issues,
  });
}

/** Projects one all-target mutation refusal without losing target-local observations. */
export function blockedTargetResults(
  assessments: readonly NativeTargetAssessment[]
): readonly ProviderSyncPreflightTarget[] {
  const hasCollision = assessments.some((assessment) => assessment.collision);
  const hasFailure = assessments.some((assessment) => assessment.failed);
  return Object.freeze(
    assessments.map((assessment) => {
      const ownBlocking = assessment.collision || assessment.failed;
      const issues = ownBlocking
        ? assessment.issues
        : boundProviderIssues([
            ...assessment.issues,
            providerIssue(
              "NotAttempted",
              hasCollision
                ? "No target was mutated because another target has a preflight conflict."
                : hasFailure
                  ? "No target was mutated because another target could not be completely inspected."
                  : "No target was mutated."
            ),
          ]);
      return Object.freeze({
        target: assessment.target,
        classification: assessment.failed
          ? ("Failed" as const)
          : assessment.collision || !hasFailure
            ? ("Blocked" as const)
            : ("NotAttempted" as const),
        operations: Object.freeze([]),
        facts: assessment.facts,
        issues,
      });
    })
  );
}

/** Determines whether one full preflight blocks every target mutation. */
export function hasBlockingAssessment(assessments: readonly NativeTargetAssessment[]): boolean {
  return assessments.some((assessment) => assessment.collision || assessment.failed);
}

/** Determines whether every available target already matches the selected content. */
export function allTargetsConverged(
  assessments: readonly NativeTargetAssessment[]
): assessments is readonly NativeAvailableTargetAssessment[] {
  return assessments.every(
    (assessment) =>
      assessment.kind === "Available" &&
      !assessment.collision &&
      !assessment.failed &&
      !assessment.needsMutation
  );
}

/** Selects one installed native plugin observation by exact selector. */
export function installedPlugin(
  inventory: NativeProviderInventory,
  selector: string
): NativeProviderPluginObservation | undefined {
  return inventory.plugins.find((plugin) => plugin.selector === selector && plugin.installed);
}

/** Selects one native plugin observation regardless of installed state. */
export function observedPlugin(
  inventory: NativeProviderInventory,
  selector: string
): NativeProviderPluginObservation | undefined {
  return inventory.plugins.find((plugin) => plugin.selector === selector);
}

/** Determines whether inventory contains exactly one selected marketplace source. */
export function hasOneExactMarketplace(
  inventory: NativeProviderInventory,
  content: SelectedContent
): boolean {
  const matches = inventory.marketplaces.filter(
    (marketplace) => marketplace.identity === content.marketplace.identity
  );
  const marketplace = matches.at(0);
  return (
    matches.length === 1 &&
    marketplace !== undefined &&
    marketplaceSourceMatches(inventory.provider, marketplace, content.marketplace.source)
  );
}

/** Requires Codex to have reported each omitted selector under the related marketplace before refresh. */
export function codexOmittedPluginOwnershipIssue(
  content: SelectedContent,
  openingInventory: NativeProviderInventory,
  selectors: readonly string[]
): ProviderIssue | undefined {
  if (openingInventory.provider !== "codex" || selectors.length === 0) return undefined;
  const identity = content.marketplace.identity;
  const marketplaces = openingInventory.marketplaces.filter((entry) => entry.identity === identity);
  const marketplace = marketplaces[0];
  const catalogSelectors = new Set(
    openingInventory.plugins
      .filter((entry) => entry.marketplaceIdentity === identity && entry.installed)
      .map((entry) => entry.selector)
  );
  const unproven =
    marketplaces.length !== 1 ||
    marketplace === undefined ||
    !marketplaceSourceIsRelated(marketplace, content.marketplace.source)
      ? selectors[0]
      : selectors.find((selector) => !catalogSelectors.has(selector));
  return unproven === undefined
    ? undefined
    : providerIssue(
        "PluginCollision",
        `Cannot verify that Codex plugin ${unproven} belongs to the managed marketplace before refresh.`
      );
}

/**
 * Requires the last observation before a Codex marketplace refresh to prove each
 * omitted selector seen either at preflight or at the refresh guard.
 */
export function codexMarketplaceRefreshOmittedPluginIssue(
  content: SelectedContent,
  preflight: NativeProviderInventory,
  beforeRefresh: NativeProviderInventory
): ProviderIssue | undefined {
  if (beforeRefresh.provider !== "codex") return undefined;
  return codexOmittedPluginOwnershipIssue(content, beforeRefresh, [
    ...candidateOmittedSelectors(content, preflight),
    ...candidateOmittedSelectors(content, beforeRefresh),
  ]);
}

/** Selects omitted managed plugins only when marketplace provenance is exact. */
export function exactManagedOmittedSelectors(
  content: SelectedContent,
  inventory: NativeProviderInventory
): readonly string[] | null {
  return hasOneExactMarketplace(inventory, content)
    ? candidateOmittedSelectors(content, inventory)
    : null;
}

function candidateOmittedSelectors(
  content: SelectedContent,
  inventory: NativeProviderInventory
): readonly string[] {
  const identity = content.marketplace.identity;
  const desiredSelectors = new Set(
    content.members.map((member) => providerPluginSelector(member, identity))
  );
  const observedSelectors = inventory.plugins
    .filter((plugin) => plugin.marketplaceIdentity === identity)
    .map((plugin) => plugin.selector);
  const configuredSelectors =
    inventory.pluginConfig?.marketplaceIdentity === identity
      ? inventory.pluginConfig.selectors
      : [];
  return Object.freeze(
    [...new Set([...observedSelectors, ...configuredSelectors])]
      .filter((selector) => !desiredSelectors.has(selector))
      .sort(compareText)
  );
}

function marketplaceRevisionIsUnobservable(
  observed: NativeProviderInventory["marketplaces"][number] | undefined,
  desired: SelectedContent["marketplace"]["source"]
): boolean {
  return (
    desired.kind === "git" &&
    observed?.source?.kind === "git" &&
    observed.source.repositoryUrl === desired.repositoryUrl &&
    observed.source.revision === null
  );
}

function missingMutationCapabilities(
  target: ProviderTarget,
  capabilities: NativeProviderCapabilities,
  marketplacePresent: boolean,
  marketplaceRefreshRequired: boolean,
  members: readonly NativeMemberAssessment[],
  mcpServers: readonly NativeHostMcpAssessment[],
  omittedSelectors: readonly string[],
  omittedMcpServers: readonly string[]
): readonly string[] {
  const required = new Set<string>();
  const requiresMarketplaceRemoval =
    marketplacePresent && marketplaceRefreshRequired && target.provider !== "claude";
  if (marketplaceRefreshRequired) required.add("marketplace-add");
  if (requiresMarketplaceRemoval) required.add("marketplace-remove");
  for (const member of members) {
    const replace = target.provider !== "claude" && member.installed && !member.filesMatch;
    const needsInstall = !member.installed || replace;
    if (needsInstall) {
      required.add("plugin-install");
    }
    if (replace) {
      required.add("plugin-remove");
    }
    if (
      (target.provider === "claude" || target.provider === "antigravity") &&
      (member.enabled !== true || needsInstall)
    ) {
      required.add("plugin-enable");
    }
  }
  for (const mcp of mcpServers) {
    if (!mcp.exact) required.add("mcp-add");
    if (mcp.replace) required.add("mcp-remove");
  }
  if (omittedSelectors.length > 0) required.add("plugin-remove");
  if (omittedMcpServers.length > 0) required.add("mcp-remove");
  const observed = new Set<string>(capabilities.capabilities);
  return Object.freeze(
    [...required].filter((capability) => !observed.has(capability)).sort(compareText)
  );
}

function maximumPlannedOperations(
  target: ProviderTarget,
  marketplacePresent: boolean,
  marketplaceRefreshRequired: boolean,
  members: readonly NativeMemberAssessment[],
  mcpServers: readonly NativeHostMcpAssessment[],
  omittedSelectors: readonly string[],
  omittedMcpServers: readonly string[]
): number {
  const requiresMarketplaceRemoval =
    marketplacePresent && marketplaceRefreshRequired && target.provider !== "claude";
  let operations = marketplaceRefreshRequired ? (requiresMarketplaceRemoval ? 2 : 1) : 0;
  for (const member of members) {
    const replace = target.provider !== "claude" && member.installed && !member.filesMatch;
    const needsInstall = !member.installed || replace;
    if (member.update) operations += 1;
    else if (replace) operations += 2;
    else if (!member.installed) operations += 1;
    if (
      (target.provider === "claude" || target.provider === "antigravity") &&
      (member.enabled !== true || needsInstall)
    ) {
      operations += 1;
    }
  }
  for (const mcp of mcpServers) {
    if (mcp.replace) operations += 2;
    else if (!mcp.exact) operations += 1;
  }
  return operations + omittedSelectors.length + omittedMcpServers.length;
}

function pushFact(
  facts: VerificationFact[],
  kind: SimpleVerificationFactKind,
  subject: string,
  detail: string
): void {
  pushRecordFact(facts, Object.freeze({ kind, subject, detail }));
}

function pushRecordFact(facts: VerificationFact[], fact: VerificationFact): void {
  if (facts.length >= MAX_PROVIDER_FACTS) return;
  facts.push(fact);
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
