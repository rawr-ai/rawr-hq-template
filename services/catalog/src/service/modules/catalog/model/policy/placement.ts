import type { SourceInventoryResult } from "@habitat-ai/resource-source-inventory";
import type { CatalogIssue, HabitatCatalog, PolicyPackBlueprintGroup } from "../dto/catalog.js";
import type { PrivateSourceEvidence } from "./private-sources.js";
import {
  excludedTarget,
  isSourceModule,
  isVendorModule,
  workspaceCheckPath,
} from "./repository-paths.js";

type Location = {
  readonly id: string;
  readonly segments: readonly string[];
  readonly parent?: { readonly id: string; readonly depth: number };
};

// Parents have already been admitted as primary groups. A mount is always one level deep.
function locations(groups: readonly PolicyPackBlueprintGroup[]): Location[] {
  const result: Location[] = [];
  for (const { id, placement } of groups) {
    if (placement === "tooling") continue;
    if (!placement.parent) {
      for (const root of placement.roots) result.push({ id, segments: root.split("/") });
      continue;
    }
    const parent = groups.find((group) => group.id === placement.parent);
    if (!parent || parent.placement === "tooling") continue;
    for (const base of parent.placement.roots) {
      const prefix = base.split("/");
      for (const root of placement.roots) {
        result.push({
          id,
          segments: [...prefix, ...root.split("/")],
          parent: { id: parent.id, depth: prefix.length },
        });
      }
    }
  }
  return result;
}

/** Refuse any two templates that could claim the same project. */
export function placementConflict(groups: readonly PolicyPackBlueprintGroup[]): string | undefined {
  const known: Location[] = [];
  for (const location of locations(groups)) {
    const { segments } = location;
    const other = known.find(
      (entry) =>
        entry.segments.length === segments.length &&
        entry.segments.every(
          (part, i) => part === "*" || segments[i] === "*" || part === segments[i]
        )
    );
    if (other) {
      return `Overlapping locations for ${other.id} (${other.segments.join("/")}) and ${location.id} (${segments.join("/")}).`;
    }
    known.push(location);
  }
  return undefined;
}

function matches(location: Location, parts: readonly string[]): boolean {
  return location.segments.every((part, i) => part === "*" || part === parts[i]);
}

/** Only an owner or a live manifest on this member's path can interrupt private ownership. */
function privateBoundary(
  members: readonly string[],
  root: string,
  owners: ReadonlyMap<string, { name: string }>,
  liveFiles: ReadonlySet<string>
) {
  for (const member of members) {
    let directory = member.slice(0, member.lastIndexOf("/"));
    while (directory.length > root.length) {
      const owner = owners.get(directory);
      if (owner) return { member, boundary: `${owner.name} at ${directory}` };
      const project = directory + "/project.json";
      if (liveFiles.has(project)) return { member, boundary: project };
      const pkg = directory + "/package.json";
      if (liveFiles.has(pkg)) return { member, boundary: pkg };
      directory = directory.slice(0, directory.lastIndexOf("/"));
    }
  }
}

/** Check both directions. A path demands a selection but can never supply one. */
export function projectPlacement(
  catalog: HabitatCatalog,
  inventory: SourceInventoryResult,
  liveFiles: ReadonlySet<string>,
  repositorySources: ReadonlySet<string>,
  privateSources: PrivateSourceEvidence
) {
  const allowed = locations(catalog.policyPack.blueprints);
  const mounted = allowed.filter((location) => location.parent);
  const primary = allowed
    .filter((location) => !location.parent)
    .sort((a, b) => b.segments.length - a.segments.length);
  const selected = new Map(
    catalog.instances.map((instance) => [
      instance.manifestPath.split("/").slice(0, -1).join("/") || ".",
      instance,
    ])
  );
  const packaged = new Set(
    catalog.blueprints
      .filter(({ provenance }) => provenance.kind === "policy-pack")
      .map(({ definition }) => `${definition.id}@${definition.version}`)
  );
  const issues = new Map<string, CatalogIssue>();
  const report = (path: string, message: string) => {
    issues.set(path, { code: "authority-project-placement", path, message });
  };
  const permittedRoots = (id: string) =>
    allowed
      .filter((entry) => entry.id === id)
      .map((entry) => entry.segments.join("/"))
      .join(" or ");
  const required = new Map<string, Location>();
  // A repository rule can identify a nested owner without any blueprint instance.
  const projectRoots = new Map(Object.entries(catalog.compatibility.ownerRoots));
  const owners = new Map<string, { name: string; productionKind?: string }>(
    [...projectRoots].map(([name, root]) => [root, { name }])
  );
  const namespaces = new Set<string>();
  const tooling = new Set<string>();
  const slotFor = (parts: string[]) =>
    allowed.find((entry) => entry.segments.length === parts.length && matches(entry, parts));
  for (const [root, instance] of selected) {
    projectRoots.set(instance.ownerProject, root);
    owners.set(root, { name: `${instance.blueprint}@${instance.blueprintVersion}` });
    const parts = root.split("/");
    const slot = slotFor(parts);
    if (!slot) {
      const identity = `${instance.blueprint}@${instance.blueprintVersion}`;
      if (
        root !== "." &&
        packaged.has(identity) &&
        catalog.policyPack.blueprints.some(
          (group) => group.id === instance.blueprint && group.placement === "tooling"
        )
      ) {
        tooling.add(root);
      }
      const roots = permittedRoots(instance.blueprint);
      if (roots)
        report(
          root,
          `Move ${instance.blueprint} to ${roots} and update its project root and habitat.toml.`
        );
      continue;
    }
    required.set(root, slot);
    if (!slot.parent) {
      // A service family can hold services, or the shorter path can itself be a service.
      const ancestor = parts.slice(0, -1).join("/");
      if (instance.blueprint === slot.id) namespaces.add(ancestor);
      if (selected.get(ancestor)?.blueprint === slot.id) {
        report(
          root,
          `${ancestor} already selects ${slot.id}. Move this project to a sibling or keep the parent as an unselected namespace.`
        );
      }
    }
  }

  const privateOwners = new Map<string, string>();
  for (const { root, name, members } of privateSources.candidates) {
    const parts = root.split("/");
    const conflict = members.find((member) => repositorySources.has(member));
    const prior = projectRoots.get(name);
    if (
      parts[0] === "src" ||
      excludedTarget(root + "/src") ||
      allowed.some((slot) => parts.length >= slot.segments.length && matches(slot, parts)) ||
      [...selected.keys()].some(
        (owner) => owner !== "." && (root === owner || root.startsWith(owner + "/"))
      )
    ) {
      report(
        root + "/src",
        "Move private source outside workspace src/, excluded trees and selected or reserved project locations."
      );
    } else if (conflict) {
      report(
        conflict,
        "Remove the conflicting repository role before declaring this private application source."
      );
    } else if (prior && prior !== root) {
      report(
        root + "/project.json",
        `Project ${name} already owns ${prior}. Give the private application a distinct Nx identity.`
      );
    } else {
      const nested = privateBoundary(members, root, owners, liveFiles);
      if (nested) {
        report(
          nested.member,
          `Private source crosses ${nested.boundary}. Move the member under ${root}/src outside that boundary and update structure.toml.`
        );
        continue;
      }
      projectRoots.set(name, root);
      for (const member of members) privateOwners.set(member, root);
    }
  }

  const unclaimed = new Map<string, { file: string; kind: string }>();
  // Git can retain deleted files. Discovery has already observed each live file.
  // A helper directly beside mounted directories does not occupy a directory.
  for (const path of inventory.paths) {
    if (!liveFiles.has(path)) continue;
    const parts = path.split("/");
    for (const slot of mounted) {
      if (parts.length <= slot.segments.length || !matches(slot, parts)) continue;
      const root = parts.slice(0, slot.segments.length).join("/");
      required.set(root, slot);
    }
    if (!isSourceModule(path)) continue;

    // A specific kind (packages/core/sdk) takes precedence over packages/*.
    // For alternative depths of one kind, either real anchor can own the file.
    const slots = primary.filter(
      (slot) => parts.length >= slot.segments.length && matches(slot, parts)
    );
    const expected = slots[0];
    if (!expected) {
      // Repository use never grants a production owner or fills a missing production slot.
      const reserved = parts[0] === "src";
      // A failed application already has a specific repair. Only privateOwners grants access.
      if (!reserved && (repositorySources.has(path) || privateSources.checked.has(path))) continue;
      if (!reserved && path !== workspaceCheckPath && tooling.size) {
        const owner = parts.slice(0, -1);
        while (owner.length && !selected.has(owner.join("/"))) owner.pop();
        if (tooling.has(owner.join("/"))) continue;
      }
      issues.set(path, {
        code: "authority-unowned-source",
        path,
        message:
          path === workspaceCheckPath
            ? "Restore the installed preset's check caller and its uncached habitat:check target. Move custom wrappers to a separate file."
            : reserved
              ? "Root src/ cannot own source. Move production code into a selected Habitat project and repository tools outside src/."
              : 'No Habitat project owns this source. Move it into a selected production project or name the exact repository file in a local structure overlay with sourceRole = "repository".',
      });
      continue;
    }
    const anchor = (slot: Location) => parts.slice(0, slot.segments.length).join("/");
    const candidates = slots.filter(({ id }) => id === expected.id);
    if (candidates.some((slot) => selected.has(anchor(slot)))) {
      if (repositorySources.has(path))
        report(
          path,
          `This source belongs to a selected ${expected.id} location. Remove its repository role or move the tool outside production.`
        );
      continue;
    }

    // A surviving project file can group repairs, but a namespace cannot own its children.
    const project = candidates.find((slot) => {
      const root = anchor(slot);
      return !namespaces.has(root) && liveFiles.has(`${root}/project.json`);
    });
    const root = anchor(project ?? expected);
    if (!unclaimed.has(root)) unclaimed.set(root, { file: path, kind: expected.id });
  }
  const requireSelection = (root: string, id: string, reason: string) => {
    const actual = selected.get(root);
    const identity = actual ? `${actual.blueprint}@${actual.blueprintVersion}` : undefined;
    if (actual?.blueprint === id && identity && packaged.has(identity)) {
      owners.set(root, { name: identity, productionKind: id });
      return;
    }
    const roots = actual && actual.blueprint !== id && permittedRoots(actual.blueprint);
    const repair = roots
      ? `Move ${actual.blueprint} to ${roots} and update its project root and manifest.`
      : `Restore the project and select a shipped ${id} version.`;
    report(
      root,
      `${reason} requires the ${id} blueprint from the SDK. Found ${identity ?? "no selection"} at ${root}/habitat.toml. ${repair}`
    );
  };
  for (const [root, { id, parent }] of required) {
    requireSelection(root, id, "This location");
    if (parent) {
      const base = root.split("/").slice(0, parent.depth).join("/");
      requireSelection(base, parent.id, `The ${id} at ${root}`);
    }
  }
  for (const [root, { file, kind }] of unclaimed) {
    if (issues.has(root)) continue;
    report(
      file,
      `This source needs a selected ${kind} at ${permittedRoots(kind)}. Restore the project's habitat.toml or move the file into a selected ${kind}.`
    );
  }
  // A missing selection or a Git exclusion must not hide a live registration.
  const manifests: { path: string; checkEntries: boolean }[] = [];
  for (const path of liveFiles) {
    if (path === "package.json") manifests.push({ path, checkEntries: true });
    else if (path.endsWith("/package.json")) {
      const root = path.slice(0, -"/package.json".length);
      const parts = root.split("/");
      const slot = slotFor(parts);
      const parent = selected.get(parts.slice(0, -1).join("/"));
      const reserved = slot !== undefined && parent?.blueprint !== slot.id;
      if (owners.has(root) || reserved) manifests.push({ path, checkEntries: reserved });
    }
  }
  return { issues: [...issues.values()], manifests, owners, privateOwners };
}

export type Placement = ReturnType<typeof projectPlacement>;

/** The closest project owns this file. An outer owner cannot lend its role. */
export function sourceOwnerFailure(
  target: string,
  projects: Placement,
  kind: "module" | "command" = "module"
): string | undefined {
  const privateRoot = projects.privateOwners.get(target);
  if (privateRoot) return `this source is private to ${privateRoot}`;
  if (kind === "command" && excludedTarget(target)) {
    return "generated or excluded output has no verified source owner";
  }
  if (isVendorModule(target)) return "vendor files have no production owner";
  const parts = target.split("/");
  for (let i = parts.length - 1; i > 0; i--) {
    const root = parts.slice(0, i).join("/");
    const owner = projects.owners.get(root);
    if (!owner) continue;
    if (kind === "command") {
      if (owner.productionKind !== "app") return `${owner.name} at ${root} is not an admitted app`;
      if (i + 1 < parts.length && (parts[i] === "src" || parts[i] === "bin")) return;
      return `the file is outside the launcher and host source of app ${root}`;
    }
    if (!owner.productionKind) return `${owner.name} at ${root} is not a production owner`;
    const relative = target.slice(root.length + 1);
    if (
      relative.startsWith("test/") ||
      relative === "tsdown.config.ts" ||
      relative === "vitest.config.ts"
    ) {
      return `this is support code for ${owner.name} at ${root}`;
    }
    return;
  }
  return kind === "command"
    ? "no selected app owns this file"
    : "no selected production project owns this file";
}
