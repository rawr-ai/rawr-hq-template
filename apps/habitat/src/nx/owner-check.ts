import type { checkOwnerForWorkspace } from "../application.js";
import type { ResolvedCatalog } from "./projection.js";
import { policyFile } from "./required-policy.js";

type Outcome = Awaited<ReturnType<typeof checkOwnerForWorkspace>>;
type Report = Extract<Outcome, { _tag: "Completed" }>["applications"][number];
type Identity = Pick<Report, "instanceId" | "ruleId" | "runner" | "lane">;
export type OwnerOptions = { applications: Identity[]; allowNoMatch: string[] };

/** Derive expectations from selected definitions, independently of which rules produced reports. */
export function ownerOptions(
  catalog: ResolvedCatalog,
  owner: string,
  allowNoMatch: string[]
): OwnerOptions {
  const applications: Identity[] = [];
  for (const instance of catalog.instances) {
    if (instance.ownerProject !== owner) continue;
    const selected = catalog.blueprints.find(
      ({ definition }) =>
        definition.id === instance.blueprint && definition.version === instance.blueprintVersion
    );
    if (!selected)
      throw new Error(
        `${owner}: restore the selected ${instance.blueprint}@${instance.blueprintVersion} definition.`
      );
    for (const rule of selected.definition.rules) {
      applications.push({
        instanceId: instance.id,
        ruleId: rule.id,
        runner: rule.runner.name,
        lane: rule.lane,
      });
    }
  }
  for (const rule of catalog.compatibility.rules) {
    if (rule.ownerProject === owner)
      applications.push({
        instanceId: null,
        ruleId: rule.ruleId,
        runner: rule.runner.name,
        lane: rule.lane,
      });
  }
  return { applications, allowNoMatch };
}

/** No successful cache entry unless every selected rule ran once for this owner. */
export function checkOutcome(owner: string, options: OwnerOptions, outcome: Outcome): string[] {
  if (outcome._tag !== "Completed" || !outcome.ok) {
    // Nx summary shows only the task tail. Keep one actionable line after the full JSON report.
    if (outcome._tag === "Completed") {
      const [first, ...rest] = outcome.applications.filter(
        ({ status }) => status === "fail" || status === "error"
      );
      if (first) {
        const finding = first.findings[0];
        const where = finding
          ? ` at ${JSON.stringify(finding.path)}`
          : first.disposition.kind === "failed"
            ? ` (${first.disposition.reason})`
            : "";
        const more = rest.length ? ` (+${rest.length} more)` : "";
        return [`${owner}: ${first.ruleId} failed${where}${more}. See the full task log.`];
      }
    }
    return [`${owner}: resolve the reported Habitat check failure and rerun check:policy.`];
  }
  if (!options.applications.length) return [`${owner}: restore the selected Habitat rules.`];
  const pending = [...options.applications];
  const errors: string[] = [];
  for (const report of outcome.applications) {
    const { ruleId, instanceId, runner, lane, disposition, status, findings } = report;
    const index = pending.findIndex(
      (a) =>
        a.ruleId === ruleId && a.instanceId === instanceId && a.runner === runner && a.lane === lane
    );
    if (index < 0 || report.ownerProject !== owner || report.locked !== (instanceId === null)) {
      errors.push(
        `${owner}: unexpected or duplicate result for ${ruleId}. Restore the selected rule and its runner.`
      );
      continue;
    }
    pending.splice(index, 1);
    const permitted =
      disposition.kind === "not-applicable" &&
      disposition.reason === "no-matched-acquisition-roots" &&
      instanceId === null &&
      runner === "grit" &&
      options.allowNoMatch.includes(ruleId);
    if (disposition.kind !== "evaluated" && !permitted) {
      errors.push(
        `${owner}: ${ruleId} did not run. Restore its acquisition roots or review the optional compatibility selection in ${policyFile}.`
      );
    }
    if (
      !(
        (status === "pass" && !findings.length) ||
        (status === "advisory-findings" &&
          lane === "advisory" &&
          findings.length &&
          findings.every((finding) => finding.severity === "advisory") &&
          disposition.kind === "evaluated")
      )
    ) {
      errors.push(`${owner}: inspect the ${ruleId} findings and rerun check:policy.`);
    }
  }
  for (const { ruleId } of pending)
    errors.push(
      `${owner}: missing result for ${ruleId}. Restore the selected rule and its runner.`
    );
  return errors;
}
