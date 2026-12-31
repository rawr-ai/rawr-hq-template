import type { SourceInventoryResult } from "@habitat-ai/resource-source-inventory";
import picomatch from "picomatch";
import { Validator } from "typebox/schema";
import type { HabitatCatalog } from "../dto/catalog.js";
import type { StructureCheckFinding } from "../dto/check.js";
import {
  type CompatibilityStructureDocument,
  CompatibilityStructureDocumentSchema,
  type LocalStructureScope,
  type StructureDocument,
  StructureDocumentSchema,
} from "../dto/structure.js";
import { excludedTarget, isSourceModule } from "./repository-paths.js";

const STRUCTURE_PICOMATCH_OPTIONS: Readonly<picomatch.PicomatchOptions> = Object.freeze({
  contains: false,
  dot: true,
  strictBrackets: true,
});

type RuleApplication =
  HabitatCatalog["applications"][number] | HabitatCatalog["compatibility"]["rules"][number];

/** Resolved application executable by the native Habitat structure policy. */
export type HabitatStructureApplication = RuleApplication & {
  readonly runner: Extract<RuleApplication["runner"], { name: "habitat" }>;
};

/** Narrows one resolved application to the native structure runner. */
export function isHabitatStructureApplication(
  application: RuleApplication
): application is HabitatStructureApplication {
  return application.runner.name === "habitat";
}

/** Live or inventory-derived kind understood by native structure evaluation. */
export type StructureRootKind = "directory" | "file" | "other";

type BoundStructureScope = {
  readonly name: string;
  readonly relativePath: string;
  readonly kind: "directory" | "file";
  readonly mode: "open" | "closed";
  readonly allowEmpty: boolean;
  readonly required?: readonly string[];
  readonly allowed?: readonly string[];
  readonly forbidden?: readonly string[];
  readonly bindingPath: string;
};

/** Exact candidates still requiring evidence from the parent project and live inventory. */
export type PrivateScope = {
  readonly root: string;
  readonly mode: "open" | "closed";
  readonly members: readonly string[];
};

/** Structure- and policy-admitted application with inapplicable unbound scopes removed. */
export type AdmittedStructureApplication = {
  readonly application: HabitatStructureApplication;
  readonly scopes: readonly BoundStructureScope[];
  readonly repositorySources?: readonly string[];
  readonly privateScopes?: readonly PrivateScope[];
};

/** Inventory-derived source universe shared by every application in one invocation. */
export type StructureUniverse = {
  readonly paths: readonly string[];
  readonly trackedNonFilePaths: ReadonlySet<string>;
  readonly directChildren: ReadonlyMap<string, readonly string[]>;
};

type PlannedRoot = {
  readonly path: string;
};

type PlannedScope = {
  readonly scope: BoundStructureScope;
  readonly reportPath: string;
  readonly roots: readonly PlannedRoot[];
};

/** Pure inventory interpretation awaiting live matched-root and direct-child observations. */
export type StructureEvaluationPlan = {
  readonly application: HabitatStructureApplication;
  readonly scopes: readonly PlannedScope[];
  readonly rootObservationPaths: readonly string[];
  readonly universe: StructureUniverse;
};

/** Stable path-only native Habitat diagnostic derived from the public report contract. */
export type StructureDiagnostic = Pick<StructureCheckFinding, "code" | "path" | "message">;

const structureValidator = new Validator({}, StructureDocumentSchema);
const compatibilityStructureValidator = new Validator({}, CompatibilityStructureDocumentSchema);

/** Admits structural and runtime structure policy, then resolves root-role applicability. */
export function admitStructureDocument(
  value: unknown,
  application: HabitatStructureApplication
):
  | { readonly ok: true; readonly admitted: AdmittedStructureApplication }
  | { readonly ok: false; readonly detail: string } {
  if (isCompatibilityStructureApplication(application)) {
    if (!compatibilityStructureValidator.Check(value)) {
      const [, errors] = compatibilityStructureValidator.Errors(value);
      return {
        ok: false,
        detail:
          errors
            .slice(0, 20)
            .map((error) => error.message)
            .join("; ") || "Structure document does not satisfy the local structure schema.",
      };
    }
    const semanticIssue = compatibilityStructureSemanticIssue(value);
    if (semanticIssue !== undefined) return { ok: false, detail: semanticIssue };
    const repositorySources: string[] = [];
    const privateScopes: PrivateScope[] = [];
    if (value.schemaVersion === 3) {
      const packet = application.manifestPath;
      if (
        !/^\.habitat\/overlays\/[^/]+\/rules\/[^/]+\/rule\.json$/u.test(packet) ||
        application.runner.structure.relativePath !==
          packet.replace(/rule\.json$/u, "structure.toml")
      ) {
        return {
          ok: false,
          detail: "Use a qualified local overlay and its adjacent structure.toml for source roles.",
        };
      }
      for (const scope of value.scopes) {
        if (scope.sourceRole === "private") {
          const candidate = privateScope(scope);
          if (typeof candidate === "string") return { ok: false, detail: candidate };
          privateScopes.push(candidate);
          continue;
        }
        if (scope.members !== undefined) {
          return {
            ok: false,
            detail: `Remove members from scope "${scope.name}". Only open private directories can list members.`,
          };
        }
        if (scope.sourceRole !== "repository") continue;
        const required = scope.required ?? [];
        const members =
          scope.kind === "file"
            ? [scope.root]
            : required.map((file) => appendPath(scope.root, file)).filter(isSourceModule);
        if (
          scope.mode !== "closed" ||
          scope.allowEmpty ||
          !literal(scope.root) ||
          !required.every(literal) ||
          !members.length ||
          members.some((name) => !isSourceModule(name) || name.startsWith("src/"))
        ) {
          return {
            ok: false,
            detail: `Scope "${scope.name}" needs a closed, literal file or exact required source files outside root src/. Globs cannot grant source roles.`,
          };
        }
        repositorySources.push(...members);
      }
    }
    return {
      ok: true,
      admitted: {
        application,
        repositorySources,
        privateScopes,
        scopes: value.scopes.map((scope) => ({
          name: scope.name,
          relativePath: scope.root,
          kind: scope.kind,
          mode: scope.mode,
          allowEmpty: scope.allowEmpty ?? false,
          ...(scope.required === undefined ? {} : { required: scope.required }),
          ...(scope.allowed === undefined ? {} : { allowed: scope.allowed }),
          ...(scope.forbidden === undefined ? {} : { forbidden: scope.forbidden }),
          bindingPath: ".",
        })),
      },
    };
  }

  if (!structureValidator.Check(value)) {
    const [, errors] = structureValidator.Errors(value);
    return {
      ok: false,
      detail:
        errors
          .slice(0, 20)
          .map((error) => error.message)
          .join("; ") || "Structure document does not satisfy schema version 2.",
    };
  }
  const semanticIssue = structureSemanticIssue(value);
  if (semanticIssue !== undefined) return { ok: false, detail: semanticIssue };

  const bindings = new Map(
    application.runner.rootBindings.map(
      (binding): readonly [string, (typeof application.runner.rootBindings)[number]] => [
        binding.rootRole,
        binding,
      ]
    )
  );
  const unknownRole = value.scopes.find((scope) => !bindings.has(scope.rootRole));
  if (unknownRole !== undefined) {
    return {
      ok: false,
      detail: `Structure scope "${unknownRole.name}" names unknown root role "${unknownRole.rootRole}".`,
    };
  }

  const scopes: BoundStructureScope[] = [];
  for (const scope of value.scopes) {
    const binding = bindings.get(scope.rootRole);
    if (binding?.path === undefined) continue;
    if (appendPath(binding.path, scope.relativePath).length > 4_096) {
      return {
        ok: false,
        detail: `Structure scope "${scope.name}" resolves beyond the maximum repository path length.`,
      };
    }
    scopes.push({
      name: scope.name,
      relativePath: scope.relativePath,
      kind: scope.kind,
      mode: scope.mode,
      allowEmpty: scope.allowEmpty ?? false,
      ...(scope.required === undefined ? {} : { required: scope.required }),
      ...(scope.allowed === undefined ? {} : { allowed: scope.allowed }),
      ...(scope.forbidden === undefined ? {} : { forbidden: scope.forbidden }),
      bindingPath: binding.path,
    });
  }
  return { ok: true, admitted: { application, scopes } };
}

function privateScope(scope: LocalStructureScope): PrivateScope | string {
  const { name, root, mode } = scope;
  if (
    scope.kind !== "directory" ||
    !root.endsWith("/src") ||
    root.startsWith("src/") ||
    !literal(root)
  ) {
    return `Scope "${name}" needs a literal <project>/src directory. Replace "${root}" with the application's source root.`;
  }
  const project = root.slice(0, -"/src".length);
  if (mode === "closed") {
    const required = scope.required ?? [];
    const members = required.map((file) => appendPath(root, file));
    if (
      scope.members !== undefined ||
      scope.allowEmpty ||
      scope.allowed?.length ||
      scope.forbidden?.length ||
      !required.length ||
      !required.every(literal) ||
      members.some((file) => !isSourceModule(file) || file.length > 4_096)
    ) {
      return `Scope "${name}" needs a closed <project>/src directory with only exact required source files.`;
    }
    return { root: project, mode, members };
  }

  if (
    !scope.members ||
    scope.allowEmpty ||
    scope.required !== undefined ||
    scope.allowed !== undefined ||
    scope.forbidden !== undefined
  ) {
    return `Scope "${name}" at ${root} needs a nonempty list of unique source paths in members. Remove other selectors and keep the root required.`;
  }
  const members: string[] = [];
  for (const member of scope.members) {
    const file = appendPath(root, member);
    // Route names such as (public)/[id].tsx are literal paths, never glob patterns.
    if (
      !isSafeRootRelativePath(member) ||
      /^[A-Za-z]:|[*?]/u.test(member) ||
      !isSourceModule(member) ||
      excludedTarget(file) ||
      file.length > 4_096
    ) {
      return `Scope "${name}" has an invalid member "${member}". Use a literal source path relative to ${root} outside excluded directories.`;
    }
    members.push(file);
  }
  return { root: project, mode, members };
}

type StructurePatternScope = {
  readonly name: string;
  readonly required?: readonly string[];
  readonly allowed?: readonly string[];
  readonly forbidden?: readonly string[];
};

function structureSemanticIssue(document: StructureDocument): string | undefined {
  return scopeSemanticIssue(
    document.scopes,
    (scope) => scope.relativePath,
    "Expected unique structure scope names"
  );
}

function compatibilityStructureSemanticIssue(
  document: CompatibilityStructureDocument
): string | undefined {
  return scopeSemanticIssue(
    document.scopes,
    (scope) => scope.root,
    "Expected unique compatibility structure scope names"
  );
}

function scopeSemanticIssue<Scope extends StructurePatternScope>(
  scopes: readonly Scope[],
  rootPattern: (scope: Scope) => string,
  duplicateMessage: string
): string | undefined {
  const patternIssues: string[] = [];
  for (const scope of scopes) {
    if (!isSafeRootRelativePattern(rootPattern(scope))) {
      patternIssues.push("Expected a safe, valid root-relative path or glob");
    }
    for (const patterns of [scope.required, scope.allowed, scope.forbidden]) {
      for (const pattern of patterns ?? []) {
        if (!isSafeDirectChildPattern(pattern)) {
          patternIssues.push("Expected a safe, valid direct-child glob");
        }
      }
    }
  }
  if (patternIssues.length > 0) return patternIssues.slice(0, 20).join("; ");

  return new Set(scopes.map((scope) => scope.name)).size === scopes.length
    ? undefined
    : duplicateMessage;
}

function isSafeRootRelativePattern(value: string): boolean {
  return isValidGlob(value) && (value === "." || isSafeRootRelativePath(value));
}

function isSafeRootRelativePath(value: string): boolean {
  return (
    !value.startsWith("/") &&
    !value.endsWith("/") &&
    !value.includes("\\") &&
    !/^[A-Za-z]:\//u.test(value) &&
    !/[\u0000-\u001f\u007f]/u.test(value) &&
    value.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..")
  );
}

function isSafeDirectChildPattern(value: string): boolean {
  return (
    isValidGlob(value) &&
    value !== "." &&
    value !== ".." &&
    !value.includes("/") &&
    !value.includes("\\") &&
    !/[\u0000-\u001f\u007f]/u.test(value)
  );
}

function isValidGlob(value: string): boolean {
  try {
    picomatch(value, STRUCTURE_PICOMATCH_OPTIONS);
    return true;
  } catch {
    return false;
  }
}

function literal(value: string): boolean {
  const pattern = picomatch.scan(value, { scanToEnd: true });
  return !pattern.isGlob && !pattern.negated;
}

// Picomatch's scan can miss syntax such as a wildcard nested inside braces.
function plainInput(value: string): boolean {
  return !value.startsWith("!") && !/[*?[\]{}()|"]/u.test(value);
}

function literalChildren(root: string, patterns: readonly string[] = []): string[] {
  return patterns
    .filter(plainInput)
    .map((child) => appendPath(root, child))
    .filter((path) => path.length <= 4_096 && isSafeRootRelativePath(path));
}

/** Project admitted local scopes independently of current filesystem matches. */
export function literalInputPaths(admitted: AdmittedStructureApplication): string[] {
  if (!isCompatibilityStructureApplication(admitted.application)) return [];
  const paths = new Set<string>();
  for (const scope of admitted.scopes) {
    if (scope.kind !== "directory") continue;
    const root = scope.relativePath;
    if (scope.mode === "closed") {
      if (literal(root)) paths.add(root);
      continue;
    }
    if (!plainInput(root)) continue;
    const required = literalChildren(root, scope.required);
    const forbidden = literalChildren(root, scope.forbidden);
    if (!required.length && !forbidden.length) continue;
    // Another name can create an optional root or be the last child of a
    // required root without a literal requirement. The workspace always exists.
    if (root !== "." && (scope.allowEmpty || !required.length)) {
      paths.add(root);
      continue;
    }
    for (const path of required) paths.add(path);
    for (const path of forbidden) paths.add(path);
  }
  return [...paths].sort(compareText);
}

function isCompatibilityStructureApplication(
  application: HabitatStructureApplication
): application is Extract<HabitatStructureApplication, { readonly baseline: unknown }> {
  return "baseline" in application;
}

/** Git can report a tracked link and a descendant of its live replacement together. */
export function trackedNonFileAncestor(path: string, trackedNonFilePaths: ReadonlySet<string>) {
  return ancestors(path).find((ancestor) => trackedNonFilePaths.has(ancestor));
}

/** Derives ancestors and direct children while pruning tracked non-file descendants. */
export function makeStructureUniverse(inventory: SourceInventoryResult): StructureUniverse {
  const trackedNonFilePaths = new Set(inventory.trackedNonFilePaths);
  const visiblePaths = inventory.paths.filter(
    (candidate) => trackedNonFileAncestor(candidate, trackedNonFilePaths) === undefined
  );
  const allPaths = new Set<string>([""]);
  for (const visiblePath of visiblePaths) {
    allPaths.add(visiblePath);
    for (const ancestor of ancestors(visiblePath)) allPaths.add(ancestor);
  }

  const directChildren = new Map<string, string[]>();
  for (const candidate of allPaths) {
    if (candidate === "") continue;
    const parent = parentPath(candidate);
    const children = directChildren.get(parent) ?? [];
    children.push(baseName(candidate));
    directChildren.set(parent, children);
  }
  for (const children of directChildren.values()) children.sort(compareText);

  return {
    paths: [...allPaths].sort(compareText),
    trackedNonFilePaths,
    directChildren,
  };
}

/** Plans inventory-visible root matching without treating retained Git entries as live facts. */
export function planStructureEvaluation(
  admitted: AdmittedStructureApplication,
  universe: StructureUniverse
): StructureEvaluationPlan {
  const rootObservationPaths = new Set<string>();
  const scopes = admitted.scopes.map((scope): PlannedScope => {
    const reportPath = appendPath(scope.bindingPath, scope.relativePath);
    const matches =
      scope.relativePath === "."
        ? (candidate: string) => candidate === ""
        : picomatch(scope.relativePath, STRUCTURE_PICOMATCH_OPTIONS);
    const roots = universe.paths
      .filter((candidate) => {
        const relativePath = relativeToBoundRoot(candidate, scope.bindingPath);
        return relativePath !== undefined && matches(relativePath);
      })
      .map((candidate): PlannedRoot => {
        rootObservationPaths.add(candidate);
        return { path: candidate };
      });
    return { scope, reportPath, roots };
  });
  return {
    application: admitted.application,
    scopes,
    rootObservationPaths: [...rootObservationPaths].sort(compareText),
    universe,
  };
}

/** Selects inventory-admitted direct children only for roots observed as live directories. */
export function structureChildObservationPaths(
  plan: StructureEvaluationPlan,
  observedKinds: ReadonlyMap<string, StructureRootKind | "missing">
): readonly string[] {
  const paths = new Set<string>();
  for (const planned of plan.scopes) {
    if (planned.scope.kind !== "directory") continue;
    for (const root of planned.roots) {
      if (plannedStructureKind(plan, root.path, observedKinds) !== "directory") continue;
      for (const child of plan.universe.directChildren.get(root.path) ?? []) {
        paths.add(appendPath(root.path, child));
      }
    }
  }
  return [...paths].sort(compareText);
}

/** Applies native structure semantics to a prepared source universe and observed root kinds. */
export function evaluateStructurePlan(
  plan: StructureEvaluationPlan,
  observedKinds: ReadonlyMap<string, StructureRootKind | "missing">
): readonly StructureDiagnostic[] {
  const diagnostics: StructureDiagnostic[] = [];
  for (const planned of plan.scopes) {
    const roots = planned.roots.flatMap((root) => {
      const observedKind = plannedStructureKind(plan, root.path, observedKinds);
      return observedKind === "missing" ? [] : [{ path: root.path, kind: observedKind }];
    });
    if (!planned.scope.allowEmpty && roots.length === 0) {
      diagnostics.push({
        code: "root-missing",
        path: displayPath(planned.reportPath),
        message: `Structure scope "${planned.scope.name}" matched no ${planned.scope.kind} roots for ${displayPath(planned.reportPath)}.`,
      });
      continue;
    }

    for (const root of roots) {
      if (root.kind === planned.scope.kind) continue;
      diagnostics.push({
        code: "wrong-root-kind",
        path: displayPath(root.path),
        message: `Structure scope "${planned.scope.name}" expected ${planned.scope.kind} root, but ${displayPath(root.path)} is ${root.kind}.`,
      });
    }

    if (planned.scope.kind !== "directory") continue;
    for (const root of roots) {
      if (root.kind !== "directory") continue;
      const visibleChildren = (plan.universe.directChildren.get(root.path) ?? []).filter(
        (child) => observedStructureKind(appendPath(root.path, child), observedKinds) !== "missing"
      );
      diagnostics.push(...evaluateDirectoryChildren(planned.scope, root.path, visibleChildren));
    }
  }
  return diagnostics;
}

function observedStructureKind(
  path: string,
  observedKinds: ReadonlyMap<string, StructureRootKind | "missing">
): StructureRootKind | "missing" {
  const kind = observedKinds.get(path);
  if (kind === undefined) {
    throw new Error(`Missing observation for planned structure path "${path}".`);
  }
  return kind;
}

function plannedStructureKind(
  plan: StructureEvaluationPlan,
  path: string,
  observedKinds: ReadonlyMap<string, StructureRootKind | "missing">
): StructureRootKind | "missing" {
  const kind = observedStructureKind(path, observedKinds);
  return kind !== "missing" && plan.universe.trackedNonFilePaths.has(path) ? "other" : kind;
}

function evaluateDirectoryChildren(
  scope: BoundStructureScope,
  rootPath: string,
  children: readonly string[]
): readonly StructureDiagnostic[] {
  const diagnostics: StructureDiagnostic[] = [];
  const required = scope.required ?? [];
  const allowed = scope.allowed ?? [];
  const forbidden = scope.forbidden ?? [];
  const requiredMatchers = makeMatchers(required);
  const allowedMatchers = makeMatchers([...required, ...allowed]);
  const forbiddenMatchers = makeMatchers(forbidden);

  for (const pattern of required) {
    if (children.some((child) => requiredMatchers.get(pattern)?.(child) === true)) continue;
    diagnostics.push({
      code: "missing-required-child",
      path: displayPath(rootPath),
      message: `Structure scope "${scope.name}" requires direct child ${pattern} under ${displayPath(rootPath)}.`,
    });
  }

  for (const child of children) {
    const forbiddenPattern = firstMatchingPattern(child, forbiddenMatchers);
    if (forbiddenPattern !== undefined) {
      diagnostics.push({
        code: "forbidden-child",
        path: displayPath(appendPath(rootPath, child)),
        message: `Structure scope "${scope.name}" forbids direct child ${child} under ${displayPath(rootPath)} via ${forbiddenPattern}.`,
      });
      continue;
    }
    if (scope.mode === "closed" && firstMatchingPattern(child, allowedMatchers) === undefined) {
      diagnostics.push({
        code: "unexpected-child",
        path: displayPath(appendPath(rootPath, child)),
        message: `Structure scope "${scope.name}" is closed and does not allow direct child ${child} under ${displayPath(rootPath)}.`,
      });
    }
  }
  return diagnostics;
}

function makeMatchers(patterns: readonly string[]) {
  return new Map(
    patterns.map((pattern): readonly [string, (candidate: string) => boolean] => [
      pattern,
      picomatch(pattern, STRUCTURE_PICOMATCH_OPTIONS),
    ])
  );
}

function firstMatchingPattern(
  name: string,
  matchers: ReadonlyMap<string, (candidate: string) => boolean>
): string | undefined {
  for (const [pattern, matches] of matchers) {
    if (matches(name)) return pattern;
  }
  return undefined;
}

function appendPath(parent: string, child: string): string {
  const normalizedParent = parent === "." ? "" : parent;
  if (child === ".") return normalizedParent;
  return normalizedParent === "" ? child : `${normalizedParent}/${child}`;
}

function relativeToBoundRoot(candidate: string, bindingPath: string): string | undefined {
  const normalizedBinding = bindingPath === "." ? "" : bindingPath;
  if (normalizedBinding === "") return candidate;
  if (candidate === normalizedBinding) return "";
  const prefix = `${normalizedBinding}/`;
  return candidate.startsWith(prefix) ? candidate.slice(prefix.length) : undefined;
}

function ancestors(candidate: string): readonly string[] {
  const parts = candidate.split("/");
  const out: string[] = [];
  for (let index = 1; index < parts.length; index += 1) {
    out.push(parts.slice(0, index).join("/"));
  }
  return out;
}

function parentPath(candidate: string): string {
  const separator = candidate.lastIndexOf("/");
  return separator < 0 ? "" : candidate.slice(0, separator);
}

function baseName(candidate: string): string {
  const separator = candidate.lastIndexOf("/");
  return separator < 0 ? candidate : candidate.slice(separator + 1);
}

function displayPath(candidate: string): string {
  return candidate === "" ? "." : candidate;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
