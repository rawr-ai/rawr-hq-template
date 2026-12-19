import type {
  NativeProviderInventory,
  NativeProviderMarketplaceObservation,
  NativeProviderPluginObservation,
} from "@habitat-ai/resource-native-agent-provider";
import { compareCanonicalText } from "../../../../model/policy/canonical-text-ordering";
import {
  MAX_PROVIDER_FACTS,
  type ProviderIssue,
  type VerificationFact,
} from "../dto/provider-lifecycle";
import { boundProviderIssues } from "./operation-result";

const MAX_CLAUDE_REGISTRATIONS = 32;
const MAX_DISPLAYED_SOURCE_LENGTH = 2_048;

function marketplaceSourceDetail(
  source: NativeProviderMarketplaceObservation["source"] | undefined
): string {
  if (source === null || source === undefined) return "unobserved";
  if (source.kind === "git") {
    return `${source.repositoryUrl} (ref ${source.revision ?? "unobserved"})`;
  }
  return source.root.length <= MAX_DISPLAYED_SOURCE_LENGTH
    ? source.root
    : "local path exceeds the preview limit";
}

function registrationDetail(
  plugin: NativeProviderPluginObservation,
  source: NativeProviderMarketplaceObservation["source"] | undefined
): string {
  const enabled = plugin.enabled === null ? "unobserved" : plugin.enabled ? "yes" : "no";
  const runtime = plugin.runtime?.unobserved.length === 0 ? "observed" : "incomplete";
  return [
    "Claude registration.",
    `Scope: ${plugin.scope ?? "unobserved"}.`,
    "Installed: yes.",
    `Enabled: ${enabled}.`,
    `Version: ${plugin.version ?? "unobserved"}.`,
    `Observed marketplace source: ${marketplaceSourceDetail(source)}.`,
    `Runtime declaration evidence: ${runtime}.`,
  ].join(" ");
}

/** Adds native registrations to a public dry run using the existing verification fact wire shape. */
export function withClaudeRegistrationObservations<
  T extends Readonly<{ facts: readonly VerificationFact[]; issues: readonly ProviderIssue[] }>,
>(observation: T, inventory: NativeProviderInventory): T {
  if (inventory.provider !== "claude") return observation;

  const registrations = inventory.plugins
    .filter((plugin) => plugin.installed)
    .sort((left, right) => compareCanonicalText(left.selector, right.selector));
  if (registrations.length === 0) return observation;

  const installedDetails = new Map<string, string>();
  const additionalFacts: VerificationFact[] = [];
  const knownInstalled = new Set(
    observation.facts.filter((fact) => fact.kind === "plugin-installed").map((fact) => fact.subject)
  );
  for (const plugin of registrations.slice(0, MAX_CLAUDE_REGISTRATIONS)) {
    const sources = inventory.marketplaces.filter(
      (marketplace) => marketplace.identity === plugin.marketplaceIdentity
    );
    const detail = registrationDetail(plugin, sources.length === 1 ? sources[0]?.source : null);
    if (knownInstalled.has(plugin.selector)) {
      installedDetails.set(plugin.selector, detail);
    } else if (observation.facts.length + additionalFacts.length < MAX_PROVIDER_FACTS) {
      additionalFacts.push(
        Object.freeze({ kind: "plugin-installed", subject: plugin.selector, detail })
      );
    }
  }
  const omitted = registrations.length - installedDetails.size - additionalFacts.length;
  return Object.freeze({
    ...observation,
    facts: Object.freeze([
      ...observation.facts.map((fact) => {
        if (fact.kind !== "plugin-installed") return fact;
        // A registered selector cannot establish that the marketplace still matches.
        const detail =
          installedDetails.get(fact.subject) ?? "Claude reports this selector installed.";
        return Object.freeze({ ...fact, detail });
      }),
      ...additionalFacts,
    ]),
    issues: omitted === 0 ? observation.issues : boundProviderIssues(observation.issues, omitted),
  });
}
