import type { CodexSkillDiscoveryScope } from "@habitat-ai/resource-native-agent-provider";
import type { CodexSkillDiscovery, CodexSkillObservation } from "../dto/codex-skill-observation";
import type { ProviderSyncPreviewTarget } from "../dto/provider-lifecycle";
import type { SelectedContent } from "../dto/selected-content";
import { isCanonicalProviderHome } from "./disposable-root";

const MAX_OBSERVATION_AGE_MS = 5 * 60 * 1_000;

export interface CodexSkillPreviewScope {
  readonly requireReadOnlyInventory: boolean;
  readonly installedPluginIds: ReadonlySet<string>;
  readonly local: CodexSkillDiscoveryScope | undefined;
  readonly now: number;
  readonly observation: CodexSkillObservation | undefined;
}

type NativeSkill = CodexSkillObservation["result"]["data"][number]["skills"][number];
type Overlap = CodexSkillDiscovery["overlaps"][number];

function unavailable(reason: CodexSkillDiscovery["reason"]): CodexSkillDiscovery {
  return { status: "Unavailable", reason, overlaps: [] };
}

function projectSkill({ name, path, scope, pluginId, enabled }: NativeSkill): NativeSkill {
  return { name, path, scope, ...(pluginId === undefined ? {} : { pluginId }), enabled };
}

/** Project only the absolute path from a native skill error. Messages may contain private data. */
function nativeErrorPath(error: unknown): string[] {
  if (typeof error !== "object" || error === null || !("path" in error)) return [];
  const { path } = error;
  return typeof path === "string" && isCanonicalProviderHome(path) ? [path] : [];
}

/** Joins exact native names to all installed plugin IDs within one admitted discovery scope. */
export function codexSkillDiscovery(
  preview: ProviderSyncPreviewTarget,
  scope: CodexSkillPreviewScope,
  content: SelectedContent | undefined
): CodexSkillDiscovery {
  const { target, classification } = preview;
  const { local, observation } = scope;
  if (target.location !== undefined) return unavailable("RemoteTarget");
  if (observation === undefined || observation.codexHome !== target.home)
    return unavailable("ObservationMissing");
  if (local === undefined) return unavailable("HostScopeUnavailable");
  const { result, ...evidence } = observation;
  const insufficient = (reason: CodexSkillDiscovery["reason"]): CodexSkillDiscovery => ({
    status: "Insufficient",
    reason,
    evidence,
    overlaps: [],
  });
  if (
    observation.host !== local.host ||
    observation.userHome !== local.userHome ||
    !isCanonicalProviderHome(observation.userHome)
  )
    return insufficient("HomeOrHostMismatch");
  if (
    observation.observedAtMs > scope.now ||
    scope.now - observation.observedAtMs > MAX_OBSERVATION_AGE_MS
  )
    return insufficient("ObservationExpired");

  const discovered = result.data[0];
  if (
    discovered === undefined ||
    discovered.cwd !== observation.cwd ||
    !isCanonicalProviderHome(observation.cwd)
  )
    return insufficient("NativeDiscoveryIncomplete");

  if (content === undefined || (classification !== "Converged" && classification !== "Planned"))
    return insufficient("ManagedInstallationUnverified");

  const installed = scope.installedPluginIds;
  // Native assessment reserves verified disablement facts before optional payload evidence.
  const preservedDisabled = new Set(
    preview.facts.filter((fact) => fact.kind === "plugin-disabled").map((fact) => fact.subject)
  );
  const expected = new Map<string, readonly string[]>();
  const expectedNames = new Set<string>();
  for (const member of content.members) {
    const id = `${member.pluginId}@${content.marketplace.identity}`;
    if (!installed.has(id) || preservedDisabled.has(id)) continue;
    const skills = member.runtime?.codex.capabilities
      .filter((capability) => capability.surface === "skill")
      .map((capability) => capability.name);
    if (skills === undefined || skills.length === 0) continue;
    expected.set(id, skills);
    for (const name of skills) expectedNames.add(name);
  }

  const byName = new Map<string, NativeSkill[]>();
  const paths = new Set<string>();
  const duplicatePaths = new Set<string>();
  for (const raw of discovered.skills) {
    const skill = projectSkill(raw);
    const entries = byName.get(skill.name) ?? [];
    entries.push(skill);
    byName.set(skill.name, entries);
    if (paths.has(skill.path)) duplicatePaths.add(skill.path);
    paths.add(skill.path);
  }

  const pluginRoot = `${target.home}/plugins/`;
  const installedSkills = new Map<string, Set<string>>();
  const pluginEntries: NativeSkill[] = [];
  const unattributedEntries: NativeSkill[] = [];
  const overlaps: Overlap[] = [];
  for (const [qualifiedName, entries] of byName) {
    // Paths can identify a potential pair. Only native IDs establish either side of an overlap.
    const possiblePair =
      entries.some((skill) => skill.pluginId != null || skill.path.startsWith(pluginRoot)) &&
      entries.some((skill) => skill.pluginId == null && !skill.path.startsWith(pluginRoot));
    const observedInstallation = entries.some(
      (skill) => skill.pluginId != null && installed.has(skill.pluginId)
    );
    const managed: NativeSkill[] = [];
    const loose: NativeSkill[] = [];
    for (const skill of entries) {
      if (
        !isCanonicalProviderHome(skill.path) ||
        skill.pluginId === undefined ||
        (skill.pluginId === null
          ? skill.path.startsWith(pluginRoot)
          : !installed.has(skill.pluginId))
      ) {
        if (
          possiblePair ||
          observedInstallation ||
          expectedNames.has(qualifiedName) ||
          duplicatePaths.has(skill.path)
        ) {
          unattributedEntries.push(skill);
        }
        continue;
      }
      if (skill.pluginId === null) {
        loose.push(skill);
      } else {
        managed.push(skill);
        const names = installedSkills.get(skill.pluginId) ?? new Set<string>();
        names.add(qualifiedName);
        installedSkills.set(skill.pluginId, names);
      }
    }

    // A path with contradictory native ownership cannot supply either side of a pair.
    const distinctManaged = managed.filter((skill) => !duplicatePaths.has(skill.path));
    pluginEntries.push(...distinctManaged);
    const distinctLoose = loose.filter((skill) => !duplicatePaths.has(skill.path));
    if (distinctManaged.length > 0 && distinctLoose.length > 0)
      overlaps.push({
        qualifiedName,
        managed: distinctManaged,
        loose: distinctLoose,
        looseProvenance: "Unverified",
      });
  }

  const unobservedInstallations = [...expected]
    .filter(([id, names]) => names.some((name) => !installedSkills.get(id)?.has(name)))
    .map(([id]) => id);
  const errorPaths = [...new Set(discovered.errors.flatMap(nativeErrorPath))];
  const findings = {
    evidence,
    overlaps,
    pluginEntries,
    ...(duplicatePaths.size === 0 ? {} : { contradictoryPaths: [...duplicatePaths] }),
    ...(errorPaths.length === 0 ? {} : { errorPaths }),
    ...(unattributedEntries.length === 0 ? {} : { unattributedEntries }),
    ...(unobservedInstallations.length === 0 ? {} : { unobservedInstallations }),
  };
  if (discovered.errors.length > 0 || duplicatePaths.size > 0)
    return { ...findings, status: "Insufficient", reason: "NativeDiscoveryIncomplete" };
  if (unattributedEntries.length > 0)
    return { ...findings, status: "Insufficient", reason: "EntryIdentityUnobserved" };
  if (unobservedInstallations.length > 0)
    return { ...findings, status: "Insufficient", reason: "ManagedInstallationUnverified" };
  return { ...findings, status: overlaps.length === 0 ? "NoOverlap" : "Overlap" };
}
