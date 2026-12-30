import { describe, expect, test } from "bun:test";
import path from "node:path";
import type { Static } from "typebox";
import Schema from "typebox/schema";

import {
  isRuleEvaluationFailure,
  type RuleEvaluationFailure,
  RuleEvaluationFailureSchema,
  type RuleEvaluationFinding,
  RuleEvaluationFindingSchema,
  type RuleEvaluationProgram,
  type RuleEvaluationProgramResult,
  RuleEvaluationProgramResultSchema,
  RuleEvaluationProgramSchema,
  type RuleEvaluationRequest,
  RuleEvaluationRequestSchema,
  type RuleEvaluationResult,
  RuleEvaluationResultSchema,
  type RuleEvaluationSubject,
  RuleEvaluationSubjectSchema,
  scopedSubjectPath,
} from "../contract";

type Equal<Left, Right> =
  (<Value>() => Value extends Left ? 1 : 2) extends <Value>() => Value extends Right ? 1 : 2
    ? true
    : false;
type Expect<Value extends true> = Value;

export type SubjectComesFromTypeBox = Expect<
  Equal<RuleEvaluationSubject, Static<typeof RuleEvaluationSubjectSchema>>
>;
export type RequestComesFromTypeBox = Expect<
  Equal<RuleEvaluationRequest, Static<typeof RuleEvaluationRequestSchema>>
>;
export type FindingComesFromTypeBox = Expect<
  Equal<RuleEvaluationFinding, Static<typeof RuleEvaluationFindingSchema>>
>;
export type ProgramComesFromTypeBox = Expect<
  Equal<RuleEvaluationProgram, Static<typeof RuleEvaluationProgramSchema>>
>;
export type ProgramResultComesFromTypeBox = Expect<
  Equal<RuleEvaluationProgramResult, Static<typeof RuleEvaluationProgramResultSchema>>
>;
export type ResultComesFromTypeBox = Expect<
  Equal<RuleEvaluationResult, Static<typeof RuleEvaluationResultSchema>>
>;
export type FailureComesFromTypeBox = Expect<
  Equal<RuleEvaluationFailure, Static<typeof RuleEvaluationFailureSchema>>
>;

const requestValidator = Schema.Compile(RuleEvaluationRequestSchema);
const resultValidator = Schema.Compile(RuleEvaluationResultSchema);

describe("rule-evaluation contract", () => {
  test("spells scoped subjects consistently and rejects escapes before pricing", () => {
    const request = {
      programs: [{ id: "p", program: "rule" }],
      subjects: [{ absolutePath: "/repo/file", kind: "file" }],
    };
    expect(requestValidator.Check({ ...request, workspaceRoot: "/repo" })).toBe(true);
    expect(requestValidator.Check({ ...request, workspaceRoot: "" })).toBe(false);
    expect(scopedSubjectPath("/repo", "/repo", path.posix)).toBeUndefined();
    const suffix = '..source/é "quoted"\\file.ts';
    expect(scopedSubjectPath("/repo", "/repo/" + suffix, path.posix)).toBe("w/" + suffix);
    for (const subject of ["relative", "/repo2/a", "/repo/../repo/a", "/repo/a\0b"]) {
      expect(scopedSubjectPath("/repo", subject, path.posix)).toBeUndefined();
    }
    expect(scopedSubjectPath(".", "/repo/a", path.posix)).toBeUndefined();
    expect(scopedSubjectPath("C:\\repo", "C:\\repo\\a.ts", path.win32)).toBe("C:/repo/a.ts");
    expect(scopedSubjectPath("C:\\repo", "D:\\repo\\a.ts", path.win32)).toBeUndefined();
  });

  test("requires a kind and path for each subject in an ordered batch", () => {
    const programs = [
      { id: "first", program: "language js\n`forbidden()`" },
      { id: "second", program: "language js\n`another_forbidden()`" },
    ];
    const file = { absolutePath: "/workspace/source.ts", kind: "file" } as const;
    const directory = { absolutePath: "/workspace/other", kind: "directory" } as const;
    const subjects = [file, directory] as const;
    const request: RuleEvaluationRequest = { programs, subjects };
    expect(requestValidator.Check(request)).toBe(true);
    expect(requestValidator.Check({ programs, subjects: [directory] })).toBe(true);

    for (const candidate of [
      { programs: [], subjects },
      { programs: [{ id: "", program: "rule" }], subjects },
      { programs: [{ id: "first", program: "" }], subjects },
      { programs, subjects: [] },
      { programs, subjects: [file.absolutePath] },
      { programs, subjectPaths: [file.absolutePath] },
      { programs, subjects: [{ absolutePath: file.absolutePath }] },
      { programs, subjects: [{ kind: "directory" }] },
      { programs, subjects: [{ ...file, absolutePath: "" }] },
      { programs, subjects: [directory, { ...file, kind: "glob" }] },
      { programs, subjects: [{ ...file, severity: "error" }] },
      { ...request, severity: "error" },
    ]) {
      expect(requestValidator.Check(candidate)).toBe(false);
    }
  });

  test("validates exact attributed clean and finding results", () => {
    expect(resultValidator.Check({ results: [{ programId: "first", findings: [] }] })).toBe(true);
    expect(
      resultValidator.Check({
        results: [
          {
            programId: "first",
            findings: [
              {
                path: "/workspace/source.ts",
                start: { line: 1, column: 1, offset: 0 },
                end: { line: 1, column: 12, offset: 11 },
                message: null,
              },
            ],
          },
        ],
      })
    ).toBe(true);
    expect(
      resultValidator.Check({
        results: [{ programId: "first", findings: [] }],
        lane: "enforced",
      })
    ).toBe(false);
  });

  test("recognizes only complete typed mechanical failures", () => {
    const failure: RuleEvaluationFailure = Object.freeze({
      _tag: "RuleEvaluationFailure",
      reason: "TimedOut",
      detail: "Evaluation exceeded 1000ms",
    });
    expect(isRuleEvaluationFailure(failure)).toBe(true);
    expect(isRuleEvaluationFailure({ ...failure, reason: "NotApplicable" })).toBe(false);
    expect(isRuleEvaluationFailure({ ...failure, reason: "CleanupFailed" })).toBe(false);
    expect(isRuleEvaluationFailure({ ...failure, detail: "" })).toBe(false);
    expect(isRuleEvaluationFailure({ ...failure, retryable: true })).toBe(false);
  });
});
