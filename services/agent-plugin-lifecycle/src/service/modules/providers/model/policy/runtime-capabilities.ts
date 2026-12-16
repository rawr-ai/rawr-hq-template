import type {
  NativePluginRuntimeCapability,
  NativePluginRuntimeObservation,
  NativeProviderInventory,
  NativeProviderInventoryOptions,
  NativeProviderPluginObservation,
} from "@habitat-ai/resource-native-agent-provider";
import { isComparableHookMatcher } from "@habitat-ai/resource-native-agent-provider/plugin-runtime";

import {
  MAX_PROVIDER_ISSUES,
  MAX_RUNTIME_UNOBSERVED_SELECTORS,
  type ProviderIssue,
  type VerificationFact,
} from "../dto/provider-lifecycle";
import type { SelectedContent, SelectedContentMember } from "../dto/selected-content";
import { providerIssue } from "./selected-content";

interface DesiredCapability {
  readonly capability: Readonly<{ surface: RuntimeConflict["surface"]; name: string }>;
  readonly member: SelectedContentMember;
  readonly selector: string;
}

type RuntimeConflict = NonNullable<ProviderIssue["runtimeConflict"]>;
type Contender = RuntimeConflict["contender"];
type Hook = NonNullable<NativePluginRuntimeObservation["hooks"]>[number];
type HookComparison = NonNullable<RuntimeConflict["hookComparison"]>;

const hookInvocationDetails = {
  "shell-command": " A shell command-string option leaves the execution target unobserved.",
  "environment-launcher":
    " An env launcher can change the environment or resolve a command through PATH.",
  "argument-substitution":
    " A substitution-shaped argument leaves the effective arguments unobserved.",
} satisfies Record<NonNullable<Hook["invocationUnobserved"]>, string>;

interface RuntimeAssessment {
  readonly issues: readonly ProviderIssue[];
  readonly visibility?: Extract<VerificationFact, { kind: "runtime-visibility" }>;
  readonly omitted: number;
}

interface DesiredHook {
  readonly entry: Omit<DesiredCapability, "capability">;
  readonly hook: Hook;
  readonly loader: string | undefined;
}

/** Requests bounded runtime reads with the selected marketplace observed after other roots. */
export function runtimeInventoryOptions(
  content: SelectedContent,
  provider: NativeProviderInventory["provider"],
  enabled = true
): Pick<
  NativeProviderInventoryOptions,
  "observeRuntimeCapabilities" | "runtimeSelectedMarketplace"
> {
  if (!enabled || provider === "antigravity") return {};
  return {
    observeRuntimeCapabilities: true,
    runtimeSelectedMarketplace: content.marketplace.identity,
  };
}

/** The Codex host namespace must be read if selected content contributes any global MCP name. */
export function observesCodexRuntimeMcp(content: SelectedContent): boolean {
  return content.members.some((member) =>
    member.runtime?.codex.capabilities.some((entry) => entry.surface === "mcp")
  );
}

function capabilityKey(capability: NativePluginRuntimeCapability): string {
  return `${capability.surface}\0${capability.name}`;
}

function conflictIssue(
  { capability, member, selector }: DesiredCapability,
  contender: Contender,
  enabled: true | null,
  detail: string,
  code: ProviderIssue["code"] = enabled === null
    ? "RuntimeCapabilityUnobserved"
    : capability.surface === "skill"
      ? "RuntimeCapabilityConflict"
      : "RuntimeCapabilityShadowed",
  hookComparison?: HookComparison
): ProviderIssue {
  const other = contender.kind === "plugin" ? contender.selector : "user-scope MCP configuration";
  return Object.freeze({
    ...providerIssue(
      code,
      `${capability.surface} ${capability.name}: ${selector} and ${other}. ${detail}`,
      member.pluginId
    ),
    runtimeConflict: Object.freeze({
      surface: capability.surface,
      name: capability.name,
      selectedSelector: selector,
      contender,
      ...(hookComparison === undefined ? {} : { hookComparison }),
      effectiveEnabledAfterSync: Object.freeze({ selected: true, contender: enabled }),
    }),
  });
}

function hookLoader(runtime: NativePluginRuntimeObservation | undefined): string | undefined {
  return runtime?.capabilities.find(({ surface }) => surface === "hook-loader")?.name;
}

function comparableHookAction(hook: Hook): string | undefined {
  return hook.comparableAcrossPackages === true && hook.actionDigest !== null
    ? JSON.stringify([hook.event, hook.matcher, hook.actionDigest])
    : undefined;
}

function rememberHookOwner(index: Map<string, DesiredHook[]>, key: string, item: DesiredHook) {
  const existing = index.get(key);
  if (existing === undefined) {
    index.set(key, [item]);
    return;
  }
  // Two distinct owners suffice to find a contender other than the current owner.
  const first = existing[0];
  if (
    existing.length === 1 &&
    first !== undefined &&
    (item.loader ?? item.entry.selector) !== (first.loader ?? first.entry.selector)
  ) {
    existing.push(item);
  }
}

function otherHookOwner(
  hooks: readonly DesiredHook[] | undefined,
  selector: string,
  loader: string | undefined
): DesiredHook | undefined {
  return hooks?.find(
    (candidate) =>
      candidate.entry.selector !== selector && (loader === undefined || candidate.loader !== loader)
  );
}

function compareHookDeclarations(
  desired: DesiredHook,
  contender: Contender,
  hook: Hook,
  enabled: true | null
): ProviderIssue {
  const action =
    desired.hook.actionDigest === null || hook.actionDigest === null
      ? "unknown"
      : desired.hook.actionDigest === hook.actionDigest
        ? "same"
        : "different";
  const event = desired.hook.event;
  const matchingMatcher = desired.hook.matcher === hook.matcher;
  const matcherDetail = !matchingMatcher
    ? " The event matcher declarations differ. Matcher equivalence was not established."
    : hook.matcher !== null && !isComparableHookMatcher(hook.matcher)
      ? " The event matcher could not be compared."
      : "";
  const sharedAction =
    action === "same" &&
    desired.hook.comparableAcrossPackages === true &&
    hook.comparableAcrossPackages === true;
  const duplicate = enabled === true && matchingMatcher && sharedAction;
  const invocationDetail = [
    ...new Set([desired.hook.invocationUnobserved, hook.invocationUnobserved]),
  ]
    .map((reason) => (reason === undefined ? "" : hookInvocationDetails[reason]))
    .join("");
  const actionDetail = duplicate
    ? "Duplicate enabled hook declaration in the observed scope."
    : sharedAction
      ? "The observed declarations use the same context-independent command."
      : action === "same"
        ? matcherDetail === "" && invocationDetail === "" && hook.matcher !== null
          ? "The command spellings match. Their execution targets could not be compared across packages."
          : "The observed action declarations match. A shared invocation was not established."
        : action === "different"
          ? "The commands differ. Their effective actions could not be compared."
          : "At least one declared action could not be compared.";
  return conflictIssue(
    { ...desired.entry, capability: { surface: "hook-effect", name: event } },
    contender,
    enabled,
    actionDetail + matcherDetail + invocationDetail + " Execution trust was not observed.",
    duplicate ? "RuntimeCapabilityConflict" : "RuntimeCapabilityUnobserved",
    {
      event,
      selectedMatcher: desired.hook.matcher,
      contenderMatcher: hook.matcher,
      declaredAction: action,
      executionTrust: "unobserved",
    }
  );
}

function comparisonDetail(
  live: NativeProviderPluginObservation,
  member: SelectedContentMember,
  provider: "codex" | "claude"
): string {
  const selected = new Set(member.runtime?.[provider].capabilities.map(capabilityKey));
  const withoutSelectedCounterpart = live.runtime?.capabilities.filter(
    (capability) => !selected.has(capabilityKey(capability))
  );
  if (withoutSelectedCounterpart === undefined || withoutSelectedCounterpart.length === 0) {
    return "";
  }
  const names = withoutSelectedCounterpart.map(({ surface, name }) => `${surface} ${name}`);
  return ` No matching declaration in the selected package for ${names.join(", ")}.`;
}

function catalogSourceRemovalRisk(
  live: NativeProviderPluginObservation,
  member: SelectedContentMember,
  identity: string
): ProviderIssue | undefined {
  const overlap = live.localMarketplaceCacheOverlap;
  if (overlap === undefined) return undefined;
  const selectedSelector = `${member.pluginId}@${identity}`;
  const observedRegistration =
    live.enabled === true
      ? "InstalledEnabled"
      : live.enabled === false
        ? "InstalledDisabled"
        : "InstalledEnablementUnknown";
  const state =
    live.enabled === true
      ? "enabled"
      : live.enabled === false
        ? "disabled"
        : "of unknown enablement";
  return {
    ...providerIssue(
      "CatalogSourceRemovalRisk",
      `${live.selector} is installed and ${state}. Native uninstall would remove catalog source ${overlap.sourceRoot} inside cache ${overlap.cacheRoot}. Selected registration: ${selectedSelector}.` +
        comparisonDetail(live, member, "codex"),
      member.pluginId
    ),
    catalogSourceRemovalRisk: {
      selector: live.selector,
      selectedSelector,
      observedRegistration,
      ...overlap,
    },
  };
}

function codexSkillVisibilityGap(
  inventory: NativeProviderInventory,
  name: string,
  comparedSelectors: readonly string[]
): string | undefined {
  const overrides = inventory.codexSkillOverrides;
  if (overrides === undefined) return "The user-scope skill rules are unavailable.";
  const gaps: string[] = (overrides.unobserved ?? []).map((reason) => {
    switch (reason) {
      case "MalformedConfig":
        return "The user configuration is malformed.";
      case "UnreadableConfig":
        return "The user configuration could not be read.";
      case "UnsupportedSkillOverrides":
        return "The user configuration includes unsupported skill rules.";
    }
  });
  if (overrides.hasPaths)
    gaps.push("A path rule could not be assigned to a qualified registration.");
  const affected = comparedSelectors.filter((selector) => overrides.selectors?.includes(selector));
  if (affected.length > 0) gaps.push(`A skill path rule targets ${affected.join(", ")}.`);
  if (overrides.names.includes(name)) gaps.push("A user-scope rule targets this skill name.");
  return gaps.length > 0 ? gaps.join(" ") : undefined;
}

/** Checks runtime lookup names in the effective state the selected sync would produce. */
export function assessRuntimeCapabilities(
  content: SelectedContent,
  inventory: NativeProviderInventory,
  retiredSelectors: readonly string[],
  retiredHostNames: readonly string[],
  preservedDisabledSelectors: readonly string[]
): RuntimeAssessment {
  const { provider } = inventory;
  if (provider === "antigravity") return { issues: [], omitted: 0 };
  const desired = new Map<string, DesiredCapability>();
  const hooksByEvent = new Map<string, DesiredHook[]>();
  const hooksByAction = new Map<string, DesiredHook[]>();
  const unknownRuntimes: string[] = [];
  const runtimeGapReasons = new Set<string>();
  const selectedSelectors = new Set<string>();
  const selectedMembers = new Map(content.members.map((member) => [member.pluginId, member]));
  const blockers: ProviderIssue[] = [];
  const summaries: ProviderIssue[] = [];
  const observations: ProviderIssue[] = [];
  let omitted = 0;
  const addIssue = (issue: ProviderIssue, summary = false) => {
    const list =
      issue.code === "RuntimeCapabilityConflict" ? blockers : summary ? summaries : observations;
    if (list.length < MAX_PROVIDER_ISSUES) list.push(issue);
    else omitted++;
  };
  const hookRows = new Map<string, { issue: ProviderIssue; count: number }>();
  const addHookRow = (issue: ProviderIssue) => {
    const conflict = issue.runtimeConflict;
    const comparison = conflict?.hookComparison;
    if (conflict?.contender.kind !== "plugin" || comparison === undefined) return;
    const key = JSON.stringify([
      conflict.contender.selector,
      comparison.event,
      comparison.contenderMatcher,
    ]);
    const previous = hookRows.get(key);
    if (previous === undefined) {
      hookRows.set(key, { issue, count: 1 });
      return;
    }
    previous.count++;
    if (issue.code === "RuntimeCapabilityConflict") previous.issue = issue;
  };

  const identity = content.marketplace.identity;
  const preservedDisabled = new Set(preservedDisabledSelectors);
  for (const member of content.members) {
    const selector = `${member.pluginId}@${identity}`;
    selectedSelectors.add(selector);
    if (preservedDisabled.has(selector)) continue;
    const runtime = member.runtime?.[provider];
    for (const capability of runtime?.capabilities ?? []) {
      const key = capabilityKey(capability);
      const previous = desired.get(key);
      if (previous === undefined) desired.set(key, { capability, member, selector });
      else if (previous.selector !== selector) {
        const skillGap =
          provider === "codex" && capability.surface === "skill"
            ? codexSkillVisibilityGap(inventory, capability.name, [previous.selector, selector])
            : undefined;
        addIssue(
          conflictIssue(
            previous,
            { kind: "plugin", selector, ownership: "selected" },
            skillGap === undefined ? true : null,
            skillGap === undefined
              ? "The selected release contains both declarations."
              : `The selected release contains both declarations. Effective Codex skill overrides were not resolved. ${skillGap}`
          )
        );
      }
    }
    const loader = hookLoader(runtime);
    for (const hook of runtime?.hooks ?? []) {
      const key = comparableHookAction(hook);
      const sameAction =
        key === undefined ? undefined : otherHookOwner(hooksByAction.get(key), selector, loader);
      const prior = sameAction ?? otherHookOwner(hooksByEvent.get(hook.event), selector, loader);
      if (prior !== undefined) {
        addHookRow(
          compareHookDeclarations(
            prior,
            { kind: "plugin", selector, ownership: "selected" },
            hook,
            true
          )
        );
      }
      const entry = { entry: { member, selector }, hook, loader };
      rememberHookOwner(hooksByEvent, hook.event, entry);
      if (key !== undefined) rememberHookOwner(hooksByAction, key, entry);
    }
    if (runtime !== undefined && runtime.unobserved.length > 0) {
      addIssue(
        providerIssue(
          "RuntimeCapabilityUnobserved",
          `Selected ${selector} runtime visibility: ${runtime.unobserved.join(", ")}.`,
          member.pluginId
        )
      );
    }
  }

  const retired = new Set(retiredSelectors);
  const desiredHostNames = new Map(content.hostMcpServers.map((server) => [server.name, server]));
  for (const live of inventory.plugins) {
    if (!live.installed || selectedSelectors.has(live.selector) || retired.has(live.selector)) {
      continue;
    }
    const runtime = live.runtime;
    const observed = runtime?.capabilities ?? [];
    const matchingMember = selectedMembers.get(live.name);
    if (provider === "codex" && matchingMember !== undefined) {
      const removalRisk = catalogSourceRemovalRisk(live, matchingMember, identity);
      if (removalRisk !== undefined) addIssue(removalRisk);
    }
    if (live.enabled === false) {
      const matchingCapability = observed.map(capabilityKey).find((key) => desired.has(key));
      const matchingHook = (runtime?.hooks ?? [])
        .map(comparableHookAction)
        .find((key) => key !== undefined && hooksByAction.has(key));
      const selected =
        matchingCapability !== undefined
          ? desired.get(matchingCapability)?.member
          : matchingHook === undefined
            ? matchingMember
            : hooksByAction.get(matchingHook)?.at(0)?.entry.member;
      if (selected !== undefined) {
        const scope =
          provider === "claude"
            ? " The observation covers the provider home. Project settings can re-enable this copy."
            : " The observation covers the Codex provider home.";
        addIssue(
          providerIssue(
            "RuntimeRegistrationDisabled",
            `${live.selector} remains installed and disabled. Selected registration: ${selected.pluginId}@${identity}.${scope}`,
            selected.pluginId
          )
        );
      }
      continue;
    }
    if (runtime === undefined || runtime.unobserved.length > 0) {
      unknownRuntimes.push(live.selector);
      for (const reason of runtime?.unobserved ?? [
        "Installed capability inventory is unavailable",
      ]) {
        if (runtimeGapReasons.size < 8) runtimeGapReasons.add(reason);
      }
    }
    const contender = {
      kind: "plugin",
      selector: live.selector,
      ownership: live.marketplaceIdentity === identity ? "same-marketplace" : "foreign",
    } as const;
    const loader = hookLoader(runtime);
    for (const hook of runtime?.hooks ?? []) {
      const key = comparableHookAction(hook);
      const sameAction =
        key === undefined
          ? undefined
          : otherHookOwner(hooksByAction.get(key), live.selector, loader);
      const prior =
        sameAction ?? otherHookOwner(hooksByEvent.get(hook.event), live.selector, loader);
      if (prior !== undefined) {
        addHookRow(
          compareHookDeclarations(prior, contender, hook, live.enabled === true ? true : null)
        );
      }
    }
    for (const capability of observed) {
      const entry = desired.get(capabilityKey(capability));
      if (entry !== undefined) {
        const skillGap =
          provider === "codex" && capability.surface === "skill"
            ? codexSkillVisibilityGap(inventory, capability.name, [entry.selector, live.selector])
            : undefined;
        const scope =
          provider === "claude"
            ? "Observed from the provider home. Project settings can change effective enablement."
            : skillGap === undefined
              ? "Both qualified registrations contribute this runtime name."
              : `Both registrations declare this name. Effective Codex skill overrides were not resolved. ${skillGap}`;
        addIssue(
          conflictIssue(
            entry,
            contender,
            live.enabled === true && skillGap === undefined ? true : null,
            scope + comparisonDetail(live, entry.member, provider)
          )
        );
      }
      const host = desiredHostNames.get(capability.name);
      if (provider === "codex" && capability.surface === "mcp" && host !== undefined) {
        addIssue(
          providerIssue(
            "RuntimeCapabilityShadowed",
            `User-scope MCP server ${capability.name} takes precedence over the declaration in ${live.selector} when the plugin is enabled.`,
            host.ownerPluginId
          )
        );
      }
    }
  }

  if (provider === "codex") {
    const catalogGaps = inventory.codexLocalCatalogGaps ?? [];
    if (catalogGaps.length > 0) {
      addIssue(
        providerIssue(
          "RuntimeCapabilityUnobserved",
          `Codex local catalog source observation is incomplete in this home. ${catalogGaps.map(({ marketplaceIdentity, reason }) => `${marketplaceIdentity}: ${reason}`).join(". ")}.`
        ),
        true
      );
    }
    for (const overlap of inventory.localMarketplaceCatalogCacheOverlaps ?? []) {
      const { selector, cacheRoot, sourceRoot } = overlap;
      const name = selector.slice(0, selector.indexOf("@"));
      const member = selectedMembers.get(name);
      if (member === undefined || selectedSelectors.has(selector)) continue;
      const selectedSelector = `${member.pluginId}@${identity}`;
      addIssue({
        ...providerIssue(
          "CatalogSourceRemovalRisk",
          `Catalog source ${sourceRoot} remains under ${cacheRoot} for ${selector}. Native installed inventory has no matching row. Selected registration: ${selectedSelector}.`,
          member.pluginId
        ),
        catalogSourceRemovalRisk: {
          selector,
          selectedSelector,
          observedRegistration: "CatalogSourceRetained",
          cacheRoot,
          sourceRoot,
        },
      });
    }
    const stale = new Set(retiredHostNames);
    const activeHosts = new Map(
      inventory.mcpServers
        .filter((entry) => entry.enabled !== false && !stale.has(entry.name))
        .map((entry) => [entry.name, entry])
    );
    for (const entry of desired.values()) {
      if (entry.capability.surface !== "mcp") continue;
      const { name } = entry.capability;
      const live = activeHosts.get(name);
      if (live === undefined && !desiredHostNames.has(name)) continue;
      addIssue(
        conflictIssue(
          entry,
          { kind: "host-mcp" },
          desiredHostNames.has(name) || live?.enabled === true ? true : null,
          "The user-scope MCP server takes precedence over the selected plugin declaration."
        )
      );
    }
  }

  for (const { issue, count } of hookRows.values()) {
    const conflict = issue.runtimeConflict;
    if (count === 1 || conflict?.hookComparison === undefined) {
      addIssue(issue);
      continue;
    }
    addIssue({
      ...issue,
      runtimeConflict: {
        ...conflict,
        hookComparison: { ...conflict.hookComparison, comparisonCount: count },
      },
    });
  }

  const visibilityIssue =
    unknownRuntimes.length === 0
      ? undefined
      : providerIssue(
          "RuntimeCapabilityUnobserved",
          `Installed runtime evidence is incomplete in the observed provider home for ${unknownRuntimes.length} registrations. ${[...runtimeGapReasons].join(". ")}.`
        );
  const visibility =
    visibilityIssue === undefined
      ? undefined
      : {
          kind: "runtime-visibility" as const,
          subject: provider,
          detail: visibilityIssue.detail,
          selectors: unknownRuntimes.slice(0, MAX_RUNTIME_UNOBSERVED_SELECTORS),
          additionalCount: Math.max(0, unknownRuntimes.length - MAX_RUNTIME_UNOBSERVED_SELECTORS),
        };
  if (visibilityIssue !== undefined) addIssue(visibilityIssue, true);

  if (provider === "claude" && inventory.runtimeCapabilitiesScope === "provider-home") {
    addIssue(
      providerIssue(
        "RuntimeCapabilityUnobserved",
        "Claude runtime visibility is limited to the provider-home view. Project-level settings can change effective enablement."
      ),
      true
    );
  }

  return { issues: [...blockers, ...summaries, ...observations], visibility, omitted };
}
