import type { Effect, Path } from "effect";
import { ReadonlyObject, type Static, Type } from "typebox";
import Schema from "typebox/schema";

/** Maximum detail retained by one rule-evaluation failure. */
export const MAX_RULE_EVALUATION_FAILURE_DETAIL = 4_096;

/** The workspace name visible to scoped programs on POSIX hosts. */
export const SCOPED_SUBJECT_ROOT = "w";

/** Render a contained file's exact argument for pricing and evaluation. The provider checks its type. */
export function scopedSubjectPath(
  workspaceRoot: string,
  subjectPath: string,
  path: Pick<Path.Path, "relative" | "isAbsolute" | "sep">
): string | undefined {
  const windows = path.sep === "\\";
  for (const name of [workspaceRoot, subjectPath]) {
    if (
      !path.isAbsolute(name) ||
      name.includes("\0") ||
      name.split(windows ? /[\\/]/ : "/").includes("..")
    ) {
      return undefined;
    }
  }
  const relative = path.relative(workspaceRoot, subjectPath);
  if (
    relative === "" ||
    relative === ".." ||
    relative.startsWith(".." + path.sep) ||
    path.isAbsolute(relative)
  ) {
    return undefined;
  }
  return windows ? subjectPath.replaceAll("\\", "/") : SCOPED_SUBJECT_ROOT + "/" + relative;
}

/** Structural schema for one caller-identified, already-resolved program. */
export const RuleEvaluationProgramSchema = ReadonlyObject(
  Type.Object({
    id: Type.String({
      minLength: 1,
      maxLength: 1_024,
      description: "Invocation-local program identity used to attribute findings",
    }),
    program: Type.String({
      minLength: 1,
      description: "Already-resolved evaluator program",
    }),
  }),
  { additionalProperties: false }
);

/** Structural schema for one source position reported by an evaluator. */
export const RuleEvaluationPositionSchema = ReadonlyObject(
  Type.Object({
    line: Type.Integer({
      minimum: 1,
      description: "One-based source line",
    }),
    column: Type.Integer({
      minimum: 1,
      description: "One-based source column",
    }),
    offset: Type.Integer({
      minimum: 0,
      description: "Zero-based evaluator-native source offset",
    }),
  }),
  { additionalProperties: false }
);

/** Structural schema for one provider-neutral evaluation finding. */
export const RuleEvaluationFindingSchema = ReadonlyObject(
  Type.Object({
    path: Type.String({
      minLength: 1,
      description: "Absolute subject path in the caller's workspace",
    }),
    start: RuleEvaluationPositionSchema,
    end: RuleEvaluationPositionSchema,
    message: Type.Union([Type.String(), Type.Null()], {
      description: "Evaluator-authored diagnostic message when one was produced",
    }),
  }),
  { additionalProperties: false }
);

/** Each program must load explicit files. The evaluator discovers directory children. */
export const RuleEvaluationSubjectSchema = ReadonlyObject(
  Type.Object({
    absolutePath: Type.String({
      minLength: 1,
      description: "Caller-resolved absolute subject path",
    }),
    kind: Type.Union([Type.Literal("file"), Type.Literal("directory")]),
  }),
  { additionalProperties: false }
);

/** Structural schema for one exact-subject evaluation batch. */
export const RuleEvaluationRequestSchema = ReadonlyObject(
  Type.Object({
    workspaceRoot: Type.Optional(
      Type.String({
        minLength: 1,
        description: "Absolute workspace for a batch of explicit files only. Omit for directories.",
      })
    ),
    programs: ReadonlyObject(Type.Array(RuleEvaluationProgramSchema), {
      minItems: 1,
      description: "Non-empty ordered programs evaluated against the same subjects",
    }),
    subjects: ReadonlyObject(Type.Array(RuleEvaluationSubjectSchema), {
      minItems: 1,
      description: "Non-empty ordered subjects selected by the caller",
    }),
  }),
  { additionalProperties: false }
);

/** Structural schema for one program's attributed evaluation result. */
export const RuleEvaluationProgramResultSchema = ReadonlyObject(
  Type.Object({
    programId: Type.String({
      minLength: 1,
      maxLength: 1_024,
      description: "Invocation-local identity of the evaluated program",
    }),
    findings: ReadonlyObject(Type.Array(RuleEvaluationFindingSchema), {
      description: "Findings reported by the evaluator in provider-defined stable order",
    }),
  }),
  { additionalProperties: false }
);

/** Structural schema for one completed exact-subject evaluation batch. */
export const RuleEvaluationResultSchema = ReadonlyObject(
  Type.Object({
    results: ReadonlyObject(Type.Array(RuleEvaluationProgramResultSchema), {
      minItems: 1,
      description: "Per-program results in request order",
    }),
  }),
  { additionalProperties: false }
);

/** Provider-neutral mechanical failure reasons for one evaluation attempt. */
export const RuleEvaluationFailureReasonSchema = Type.Union(
  [
    Type.Literal("InvalidInput"),
    Type.Literal("SetupFailed"),
    Type.Literal("ExecutionFailed"),
    Type.Literal("TimedOut"),
    Type.Literal("InvalidOutput"),
  ],
  {
    description: "Mechanical reason an evaluation could not produce a valid result",
  }
);

/** Structural schema for one bounded typed evaluation failure. */
export const RuleEvaluationFailureSchema = ReadonlyObject(
  Type.Object({
    _tag: Type.Literal("RuleEvaluationFailure"),
    reason: RuleEvaluationFailureReasonSchema,
    detail: Type.String({
      minLength: 1,
      maxLength: MAX_RULE_EVALUATION_FAILURE_DETAIL,
      description: "Bounded operational failure detail",
    }),
  }),
  { additionalProperties: false }
);

/** One evaluator-reported source position. */
export type RuleEvaluationPosition = Static<typeof RuleEvaluationPositionSchema>;

/** One provider-neutral finding. */
export type RuleEvaluationFinding = Static<typeof RuleEvaluationFindingSchema>;

/** One caller-identified, already-resolved evaluator program. */
export type RuleEvaluationProgram = Static<typeof RuleEvaluationProgramSchema>;

/** One caller-selected file or directory. */
export type RuleEvaluationSubject = Static<typeof RuleEvaluationSubjectSchema>;

/** One exact-subject evaluation batch. */
export type RuleEvaluationRequest = Static<typeof RuleEvaluationRequestSchema>;

/** One completed program result within an evaluation batch. */
export type RuleEvaluationProgramResult = Static<typeof RuleEvaluationProgramResultSchema>;

/** One completed exact-subject evaluation batch. */
export type RuleEvaluationResult = Static<typeof RuleEvaluationResultSchema>;

/** One provider-neutral mechanical failure reason. */
export type RuleEvaluationFailureReason = Static<typeof RuleEvaluationFailureReasonSchema>;

/** One typed mechanical evaluation failure. */
export type RuleEvaluationFailure = Static<typeof RuleEvaluationFailureSchema>;

const ruleEvaluationFailureValidator = Schema.Compile(RuleEvaluationFailureSchema);

/** Checks an unknown value against the complete rule-evaluation failure contract. */
export function isRuleEvaluationFailure(input: unknown): input is RuleEvaluationFailure {
  return ruleEvaluationFailureValidator.Check(input);
}

/** Provider-neutral capability for evaluating resolved programs over one exact subject set. */
export interface RuleEvaluationResource<R = never> {
  readonly evaluate: (
    input: RuleEvaluationRequest
  ) => Effect.Effect<RuleEvaluationResult, RuleEvaluationFailure, R>;
}
