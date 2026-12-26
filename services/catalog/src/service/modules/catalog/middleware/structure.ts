import { Effect, type FileSystem } from "effect";
import { parse } from "smol-toml";
import { failedStructureApplication } from "../model/policy/check.js";
import {
  type AdmittedStructureApplication,
  admitStructureDocument,
  type HabitatStructureApplication,
} from "../model/policy/structure.js";

export type StructurePreparation =
  | { readonly kind: "failed"; readonly report: ReturnType<typeof failedStructureApplication> }
  | { readonly kind: "admitted"; readonly value: AdmittedStructureApplication };

/** Full placement and rule evaluation consume the same admitted scope in this request. */
export function structureReader(fileSystem: FileSystem.FileSystem) {
  const observed = new Map<HabitatStructureApplication, StructurePreparation>();
  return Effect.fnUntraced(function* (application: HabitatStructureApplication) {
    const known = observed.get(application);
    if (known) return known;
    const { absolutePath, relativePath } = application.runner.structure;
    const text = yield* Effect.result(fileSystem.readFileString(absolutePath));
    const remember = (result: StructurePreparation) => {
      observed.set(application, result);
      return result;
    };
    const failure = (reason: "StructureReadFailed" | "StructureInvalid", detail: string) =>
      remember({ kind: "failed", report: failedStructureApplication(application, reason, detail) });
    if (text._tag === "Failure") {
      return failure("StructureReadFailed", `Unable to read structure asset "${relativePath}".`);
    }
    const parsed = yield* Effect.result(Effect.try(() => parse(text.success)));
    if (parsed._tag === "Failure") {
      return failure("StructureInvalid", `Invalid Habitat structure TOML in "${relativePath}".`);
    }
    const admission = admitStructureDocument(parsed.success, application);
    return admission.ok
      ? remember({ kind: "admitted", value: admission.admitted })
      : failure("StructureInvalid", admission.detail);
  });
}
