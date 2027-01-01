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
  | {
      readonly kind: "admitted";
      readonly value: AdmittedStructureApplication;
      readonly text: string;
    };

/** Discovery, placement and rule evaluation share each admission within a request. */
export function structureReader(
  fileSystem: FileSystem.FileSystem,
  packText: ReadonlyMap<string, string>
) {
  const texts = new Map<string, string | null>();
  const observed = new Map<HabitatStructureApplication, StructurePreparation>();
  return Effect.fnUntraced(function* (application: HabitatStructureApplication) {
    const known = observed.get(application);
    if (known) return known;
    const { absolutePath, relativePath, provenance } = application.runner.structure;
    let text =
      provenance.kind === "policy-pack"
        ? (packText.get(relativePath) ?? null)
        : texts.get(absolutePath);
    if (text === undefined) {
      const read = yield* Effect.result(fileSystem.readFileString(absolutePath));
      text = read._tag === "Success" ? read.success : null;
      texts.set(absolutePath, text);
    }
    const remember = (result: StructurePreparation) => {
      observed.set(application, result);
      return result;
    };
    const failure = (reason: "StructureReadFailed" | "StructureInvalid", detail: string) =>
      remember({ kind: "failed", report: failedStructureApplication(application, reason, detail) });
    if (text === null) {
      return failure("StructureReadFailed", `Unable to read structure asset "${relativePath}".`);
    }
    const parsed = yield* Effect.result(Effect.try(() => parse(text)));
    if (parsed._tag === "Failure") {
      return failure("StructureInvalid", `Invalid Habitat structure TOML in "${relativePath}".`);
    }
    const admission = admitStructureDocument(parsed.success, application);
    return admission.ok
      ? remember({ kind: "admitted", value: admission.admitted, text })
      : failure("StructureInvalid", admission.detail);
  });
}
