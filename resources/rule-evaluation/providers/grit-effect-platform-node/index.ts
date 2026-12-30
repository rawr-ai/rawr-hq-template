import { createHash } from "node:crypto";
import { NodeServices } from "@effect/platform-node";
import type {
  RuleEvaluationFailure,
  RuleEvaluationFinding,
  RuleEvaluationProgram,
  RuleEvaluationRequest,
  RuleEvaluationResource,
  RuleEvaluationResult,
  RuleEvaluationSubject,
} from "@habitat-ai/resource-rule-evaluation";
import {
  MAX_RULE_EVALUATION_FAILURE_DETAIL,
  RuleEvaluationRequestSchema,
  SCOPED_SUBJECT_ROOT,
  scopedSubjectPath,
} from "@habitat-ai/resource-rule-evaluation";
import { Effect, FileSystem, Path, type PlatformError, type Scope, Stream } from "effect";
import { ChildProcess } from "effect/process";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import { ReadonlyObject, type Static, Type } from "typebox";
import Schema from "typebox/schema";
import { Value } from "typebox/value";

type ProviderRequirements = FileSystem.FileSystem | Path.Path | ChildProcessSpawner;

const TEMP_CATALOG_PREFIX = "habitat-rule-evaluation-";
const GRIT_PATTERN_PREFIX = "habitat_rule_evaluation_";
const MAX_GRIT_STDOUT_BYTES = 256 * 1_024;
const GRIT_REPORT_HEADROOM_BYTES = 256 * 1_024;
const MAX_GRIT_STDERR_BYTES = 16 * 1_024 * 1_024;
const WINDOWS_COMMAND_LINE_LIMIT = 32_767;
const WINDOWS_DISK_SUBJECT_PATH = /^(?:[A-Za-z]:\/|\/\/(?![.?]\/)[^/]+\/[^/]+(?:\/|$))/u;

/** Structural schema for Grit provider construction. */
export const GritRuleEvaluationProviderConfigSchema = ReadonlyObject(
  Type.Object({
    command: Type.String({
      minLength: 1,
      description: "Program invoked for Grit rule evaluation",
    }),
    args: Type.Array(Type.String(), {
      description: "Arguments placed before the provider-owned Grit check arguments",
    }),
    binary: Type.Optional(
      Type.Object(
        {
          expected: Type.Union([
            Type.Object(
              {
                bytes: Type.Integer({ minimum: 1 }),
                sha256: Type.String({ pattern: "^[0-9a-f]{64}$" }),
              },
              { additionalProperties: false }
            ),
            Type.Null({ description: "No supported executable available for this installation" }),
          ]),
          repair: Type.String({ minLength: 1 }),
        },
        { additionalProperties: false, description: "Caller-selected native executable pin" }
      )
    ),
    timeoutMs: Type.Integer({
      minimum: 1,
      description: "Maximum duration of one native Grit check",
    }),
  }),
  { additionalProperties: false }
);

/** Configuration for one Grit-backed rule-evaluation provider. */
export type GritRuleEvaluationProviderConfig = Static<
  typeof GritRuleEvaluationProviderConfigSchema
>;

const GritPositionSchema = Type.Object(
  {
    line: Type.Integer({ minimum: 1, description: "One-based Grit source line" }),
    col: Type.Integer({ minimum: 1, description: "One-based Grit source column" }),
    offset: Type.Integer({ minimum: 0, description: "Grit-native source offset" }),
  },
  { additionalProperties: false, description: "Grit-reported source position" }
);

const GritResultSchema = Type.Object(
  {
    check_id: Type.String({
      minLength: 1,
      description: "Grit check identity with evaluator suffix",
    }),
    local_name: Type.String({
      minLength: 1,
      description: "Local Grit catalog pattern name",
    }),
    path: Type.String({ minLength: 1, description: "Grit-reported subject path" }),
    start: GritPositionSchema,
    end: GritPositionSchema,
    extra: Type.Object(
      {
        message: Type.Union([Type.String(), Type.Null()], {
          description: "Optional Grit diagnostic message",
        }),
        severity: Type.Literal("error", {
          description: "Mechanical severity emitted by the scoped catalog",
        }),
      },
      { additionalProperties: false, description: "Additional Grit finding data" }
    ),
  },
  { additionalProperties: false }
);

const GritReportSchema = Type.Object(
  {
    paths: Type.Array(Type.String({ minLength: 1 }), {
      description: "Subject paths included in the Grit report",
    }),
    results: Type.Array(GritResultSchema, {
      description: "Findings included in the Grit report",
    }),
  },
  { additionalProperties: false }
);

type GritReport = Static<typeof GritReportSchema>;

interface ScopedGritCatalog {
  readonly root: string;
  readonly gritDirectory: string;
  readonly userConfigDirectory: string;
  readonly cacheDirectory: string;
}

interface MaterializedProgram {
  readonly id: string;
  readonly patternName: string;
  readonly program: string;
}

interface ProcessObservation {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

const requestValidator = Schema.Compile(RuleEvaluationRequestSchema);
const configValidator = Schema.Compile(GritRuleEvaluationProviderConfigSchema);

/**
 * Creates a Grit-backed evaluator over Effect Platform filesystem, path, and
 * child-process services.
 */
export function makeGritRuleEvaluationResource(
  config: GritRuleEvaluationProviderConfig
): RuleEvaluationResource<ProviderRequirements> {
  const evaluate = Effect.fn("ruleEvaluation.grit.evaluate")(function* (
    input: RuleEvaluationRequest
  ) {
    if (!configValidator.Check(config)) {
      return yield* fail(
        "InvalidInput",
        "Grit provider configuration does not match its structural contract"
      );
    }
    if (!requestValidator.Check(input)) {
      return yield* fail(
        "InvalidInput",
        "Rule-evaluation request requires resolved programs and non-empty subject paths"
      );
    }

    const path = yield* Path.Path;
    if (input.subjects.some(({ absolutePath }) => !path.isAbsolute(absolutePath))) {
      return yield* fail(
        "InvalidInput",
        "Rule-evaluation subject paths must be caller-resolved absolute paths"
      );
    }
    const [firstProgram, ...remainingPrograms] = input.programs;
    if (firstProgram === undefined) {
      return yield* fail("InvalidInput", "Rule-evaluation request requires at least one program");
    }
    if (new Set(input.programs.map(({ id }) => id)).size !== input.programs.length) {
      return yield* fail("InvalidInput", "Rule-evaluation program identities must be unique");
    }
    if (config.binary !== undefined) {
      yield* verifyBinary(config.command, config.binary).pipe(
        Effect.timeoutOrElse({
          duration: config.timeoutMs,
          orElse: () => fail("TimedOut", "Grit executable verification timed out."),
        })
      );
    }
    const subjects = yield* prepareSubjects(input);
    const programs = [
      materializeProgram(firstProgram, 0),
      ...remainingPrograms.map((program) => materializeProgram(program, 0)),
    ] as const;
    const evaluations = yield* Effect.forEach(
      programs,
      (program) =>
        Effect.scoped(
          withScopedGritCatalog([program], subjects.workspaceRoot, (catalog) =>
            runGritCheck(config, catalog, subjects.args)
          ).pipe(Effect.flatMap((report) => resultFromGritReport(report, [program], subjects)))
        ),
      { concurrency: 1 }
    );
    return Object.freeze({
      results: Object.freeze(evaluations.flatMap(({ results }) => results)),
    });
  });

  return Object.freeze({ evaluate });
}

/** Creates a ready Node realization of the Grit rule-evaluation provider. */
export function makeNodeGritRuleEvaluationResource(
  config: GritRuleEvaluationProviderConfig
): RuleEvaluationResource<never> {
  const resource = makeGritRuleEvaluationResource(config);
  return Object.freeze({
    evaluate: (input: RuleEvaluationRequest) =>
      resource.evaluate(input).pipe(Effect.provide(NodeServices.layer)),
  });
}

const verifyBinary = Effect.fn(function* (
  command: string,
  binary: NonNullable<GritRuleEvaluationProviderConfig["binary"]>
) {
  const { expected, repair } = binary;
  if (expected === null) return yield* fail("SetupFailed", repair);
  const path = yield* Path.Path;
  if (!path.isAbsolute(command)) {
    return yield* fail("InvalidInput", "Pinned Grit commands require an absolute path.");
  }
  const fs = yield* FileSystem.FileSystem;
  const info = yield* fs
    .stat(command)
    .pipe(mapPlatform("SetupFailed", `Grit executable unavailable. ${repair}`));
  if (info.type !== "File" || (path.sep !== "\\" && (info.mode & 0o111) === 0)) {
    return yield* fail("SetupFailed", `Grit requires an executable file. ${repair}`);
  }
  if (info.size !== BigInt(expected.bytes)) {
    return yield* fail("SetupFailed", `Grit executable size mismatch. ${repair}`);
  }
  const digest = yield* Stream.runFold(
    fs.stream(command, { chunkSize: 1_048_576, bytesToRead: expected.bytes + 1 }),
    () => createHash("sha256"),
    (hash, chunk) => hash.update(chunk)
  ).pipe(mapPlatform("SetupFailed", `Could not read Grit executable. ${repair}`));
  if (digest.digest("hex") !== expected.sha256) {
    return yield* fail("SetupFailed", `Grit executable SHA-256 mismatch. ${repair}`);
  }
});

const prepareSubjects = Effect.fn(function* (input: RuleEvaluationRequest) {
  const path = yield* Path.Path;
  const { workspaceRoot, subjects } = input;
  const windows = path.sep === "\\";
  // Grit matches $filename against argv. Only the coverage keys may collapse duplicates.
  const files = new Map<string, string>();
  const args: string[] = [];
  let hasDirectories = false;
  for (const { absolutePath, kind } of subjects) {
    if (workspaceRoot === undefined) {
      const arg = windows ? absolutePath.replaceAll("\\", "/") : absolutePath;
      if (kind === "file") files.set(arg, arg);
      else hasDirectories = true;
      args.push(arg);
      continue;
    }
    if (kind === "directory") {
      return yield* fail("InvalidInput", "Scoped Grit evaluation requires explicit regular files");
    }
    const arg = scopedSubjectPath(workspaceRoot, absolutePath, path);
    if (arg === undefined || (files.has(arg) && files.get(arg) !== absolutePath)) {
      return yield* fail(
        "InvalidInput",
        "Scoped Grit subjects must name unambiguous files inside the absolute workspace"
      );
    }
    files.set(arg, absolutePath);
    args.push(arg);
  }
  if (windows) yield* validateWindowsFiles(subjects, args);
  if (windows || workspaceRoot === undefined) {
    return { workspaceRoot: undefined, args, files, hasDirectories };
  }

  const fs = yield* FileSystem.FileSystem;
  const realRoot = yield* fs
    .realPath(workspaceRoot)
    .pipe(mapPlatform("SetupFailed", "Failed to resolve Grit workspace"));
  for (const subject of files.values()) {
    const real = yield* fs
      .realPath(subject)
      .pipe(mapPlatform("InvalidInput", "Failed to resolve Grit subject"));
    if (scopedSubjectPath(realRoot, real, path) === undefined) {
      return yield* fail("InvalidInput", "Grit subject resolves outside the workspace");
    }
    // Walking a directory under the catalog link can change native ignore matching.
    const info = yield* fs
      .stat(real)
      .pipe(mapPlatform("InvalidInput", "Failed to inspect scoped Grit subject"));
    if (info.type !== "File") {
      return yield* fail("InvalidInput", "Scoped Grit evaluation requires explicit regular files");
    }
  }
  return { workspaceRoot, args, files, hasDirectories };
});

const validateWindowsFiles = Effect.fn(function* (
  subjects: readonly RuleEvaluationSubject[],
  args: readonly string[]
) {
  // Grit exposes argv spelling to $filename. Device and extended paths cannot be respelled.
  if (args.some((arg) => !WINDOWS_DISK_SUBJECT_PATH.test(arg))) {
    return yield* fail(
      "InvalidInput",
      "Windows Grit subjects must use drive-absolute or UNC paths outside device namespaces"
    );
  }
  const fs = yield* FileSystem.FileSystem;
  for (const { absolutePath: subjectPath, kind } of subjects) {
    // stat follows links and junctions: Grit would enumerate a directory target itself.
    const info = yield* fs
      .stat(subjectPath)
      .pipe(
        mapPlatform("ExecutionFailed", `Failed to inspect Windows Grit subject '${subjectPath}'`)
      );
    if (kind === "directory" || info.type === "Directory") {
      return yield* fail(
        "ExecutionFailed",
        `Grit cannot evaluate on Windows when a subject is a directory. Run this check on a POSIX host (macOS or Linux). Directory: '${subjectPath}'`
      );
    }
    if (info.type !== "File") {
      return yield* fail(
        "ExecutionFailed",
        `Unsupported Windows Grit subject type '${info.type}'; expected a regular file: '${subjectPath}'`
      );
    }
  }
  // Lower bound in UTF-16 code units: one separator per gap and one terminating NUL.
  const subjectUnits = args.reduce((total, arg) => total + arg.length + 1, 0);
  if (subjectUnits > WINDOWS_COMMAND_LINE_LIMIT) {
    return yield* fail(
      "ExecutionFailed",
      `Grit file arguments exceed the Windows command line limit of ${WINDOWS_COMMAND_LINE_LIMIT} UTF-16 code units (selected files: ${args.length}; minimum required: ${subjectUnits}). Run this check on a POSIX host (macOS or Linux).`
    );
  }
});

function withScopedGritCatalog<A>(
  programs: readonly [MaterializedProgram, ...MaterializedProgram[]],
  workspaceRoot: string | undefined,
  use: (
    catalog: ScopedGritCatalog
  ) => Effect.Effect<A, RuleEvaluationFailure, ChildProcessSpawner | Scope.Scope>
): Effect.Effect<
  A,
  RuleEvaluationFailure,
  FileSystem.FileSystem | Path.Path | ChildProcessSpawner | Scope.Scope
> {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs
      .makeTempDirectoryScoped({ prefix: TEMP_CATALOG_PREFIX })
      .pipe(mapPlatform("SetupFailed", "Failed to allocate temporary Grit catalog"));
    const catalog = Object.freeze({
      root,
      gritDirectory: path.join(root, ".grit"),
      userConfigDirectory: path.join(root, "user-config"),
      cacheDirectory: path.join(root, "cache"),
    });
    // Stop Grit from prefixing check_id with a parent Git remote when the temp root is in a checkout.
    yield* fs
      .makeDirectory(path.join(root, ".git"))
      .pipe(mapPlatform("SetupFailed", "Failed to isolate Grit catalog from parent repositories"));
    yield* fs
      .makeDirectory(catalog.gritDirectory)
      .pipe(mapPlatform("SetupFailed", "Failed to create Grit catalog directory"));
    yield* fs
      .makeDirectory(catalog.userConfigDirectory)
      .pipe(mapPlatform("SetupFailed", "Failed to create Grit user-config directory"));
    yield* fs
      .makeDirectory(catalog.cacheDirectory)
      .pipe(mapPlatform("SetupFailed", "Failed to create Grit cache directory"));
    yield* fs
      .writeFileString(path.join(catalog.gritDirectory, "grit.yaml"), renderGritCatalog(programs))
      .pipe(mapPlatform("SetupFailed", "Failed to write temporary Grit catalog"));
    if (workspaceRoot !== undefined) {
      // The scoped catalog owns the link. Recursive removal unlinks it without following it.
      yield* fs
        .symlink(workspaceRoot, path.join(root, SCOPED_SUBJECT_ROOT))
        .pipe(
          Effect.uninterruptible,
          mapPlatform("SetupFailed", "Failed to link Grit workspace into temporary catalog")
        );
    }
    return yield* use(catalog);
  });
}

function runGritCheck(
  config: GritRuleEvaluationProviderConfig,
  catalog: ScopedGritCatalog,
  subjectPaths: readonly string[]
): Effect.Effect<GritReport, RuleEvaluationFailure, ChildProcessSpawner | Scope.Scope> {
  const stderrLimit = gritStderrLimit(subjectPaths);
  const observe = Effect.gen(function* () {
    const command = ChildProcess.make(
      config.command,
      [
        ...config.args,
        "--json",
        "check",
        "--no-cache",
        "--grit-dir",
        catalog.gritDirectory,
        ...subjectPaths,
      ],
      {
        cwd: catalog.root,
        env: {
          CLICOLOR: "0",
          FORCE_COLOR: "0",
          GRIT_CACHE_DIR: catalog.cacheDirectory,
          GRIT_DOWNLOADS_DISABLED: "true",
          GRIT_MAX_FILE_SIZE_BYTES: "0",
          GRIT_USER_CONFIG: catalog.userConfigDirectory,
          GRIT_TELEMETRY_DISABLED: "true",
          NO_COLOR: "1",
          RAYON_NUM_THREADS: "2",
        },
        extendEnv: true,
        stdin: "ignore",
        killSignal: "SIGTERM",
        forceKillAfter: "2 seconds",
      }
    );
    const process = yield* command.pipe(mapPlatform("ExecutionFailed", "Failed to start Grit"));
    const output = yield* Effect.all(
      {
        stdout: collectBoundedOutput(process.stdout, "stdout", MAX_GRIT_STDOUT_BYTES),
        stderr: collectBoundedOutput(process.stderr, "stderr", stderrLimit),
        exitCode: process.exitCode.pipe(
          Effect.map(Number),
          mapPlatform("ExecutionFailed", "Failed to observe Grit exit")
        ),
      },
      { concurrency: "unbounded" }
    );
    return Object.freeze(output) satisfies ProcessObservation;
  }).pipe(
    Effect.timeoutOrElse({
      duration: config.timeoutMs,
      orElse: () => fail("TimedOut", `Grit evaluation exceeded its ${config.timeoutMs}ms timeout`),
    })
  );

  return observe.pipe(
    Effect.flatMap((observation) => {
      if (observation.exitCode !== 0) {
        const detail = observation.stderr.trim() || observation.stdout.trim();
        return fail(
          "ExecutionFailed",
          detail.length === 0
            ? `Grit exited with code ${observation.exitCode}`
            : `Grit exited with code ${observation.exitCode}: ${detail}`
        );
      }
      if (observation.stdout.trim().length > 0) {
        return fail(
          "InvalidOutput",
          "Grit check emitted unexpected stdout alongside its stderr JSON report"
        );
      }
      return decodeGritReport(observation.stderr);
    })
  );
}

function decodeGritReport(stderr: string): Effect.Effect<GritReport, RuleEvaluationFailure> {
  const lines = stderr
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) {
    return fail("InvalidOutput", "Grit check emitted no stderr JSON report");
  }

  const reports: GritReport[] = [];
  for (const line of lines) {
    let decoded: unknown;
    try {
      decoded = JSON.parse(line);
    } catch {
      continue;
    }
    try {
      reports.push(Value.Parse(GritReportSchema, decoded));
    } catch (error) {
      return fail(
        "InvalidOutput",
        `Grit check emitted unexpected structured output: ${errorMessage(error)}`
      );
    }
  }

  const [report, ...additionalReports] = reports;
  if (report === undefined) {
    return fail("InvalidOutput", "Grit check emitted no valid stderr JSON report");
  }
  if (additionalReports.length > 0) {
    return fail("InvalidOutput", "Grit check emitted multiple stderr JSON reports");
  }
  return Effect.succeed(report);
}

function resultFromGritReport(
  report: GritReport,
  programs: readonly [MaterializedProgram, ...MaterializedProgram[]],
  subjects: {
    readonly files: ReadonlyMap<string, string>;
    readonly hasDirectories: boolean;
  }
): Effect.Effect<RuleEvaluationResult, RuleEvaluationFailure> {
  const { files, hasDirectories } = subjects;
  // A successful walk can omit an explicit file, even one under the walked directory.
  const missing = new Set(files.keys());
  for (const name of report.paths) {
    if (missing.size === 0) break;
    missing.delete(name);
  }
  const [skipped] = missing;
  if (skipped !== undefined) {
    return fail(
      "InvalidOutput",
      `Grit did not load selected file '${skipped}'. Check that it is readable UTF-8.`
    );
  }
  if (!hasDirectories && report.paths.some((name) => !files.has(name))) {
    return fail("InvalidOutput", "Grit reported a path outside the selected files");
  }
  const programsByPattern = new Map(programs.map((program) => [program.patternName, program]));
  const findingsByProgram = new Map(programs.map(({ id }) => [id, [] as RuleEvaluationFinding[]]));
  for (const result of report.results) {
    const program = programsByPattern.get(result.local_name);
    if (program === undefined || !result.check_id.startsWith(`#${result.local_name}/`)) {
      return fail(
        "InvalidOutput",
        `Grit check reported unexpected pattern identity '${result.local_name}'`
      );
    }
    const subject = files.get(result.path) ?? (hasDirectories ? result.path : undefined);
    if (subject === undefined) {
      return fail("InvalidOutput", "Grit reported a finding outside the selected files");
    }
    findingsByProgram.get(program.id)?.push(
      Object.freeze({
        path: subject,
        start: Object.freeze({
          line: result.start.line,
          column: result.start.col,
          offset: result.start.offset,
        }),
        end: Object.freeze({
          line: result.end.line,
          column: result.end.col,
          offset: result.end.offset,
        }),
        message: result.extra.message,
      })
    );
  }
  return Effect.succeed(
    Object.freeze({
      results: Object.freeze(
        programs.map(({ id }) =>
          Object.freeze({
            programId: id,
            findings: Object.freeze((findingsByProgram.get(id) ?? []).sort(compareFindings)),
          })
        )
      ),
    })
  );
}

function materializeProgram(program: RuleEvaluationProgram, index: number): MaterializedProgram {
  return Object.freeze({
    id: program.id,
    patternName: `${GRIT_PATTERN_PREFIX}${index}`,
    program: program.program,
  });
}

function renderGritCatalog(
  programs: readonly [MaterializedProgram, ...MaterializedProgram[]]
): string {
  return `${JSON.stringify(
    {
      version: "0.0.2",
      patterns: programs.map(({ id, patternName, program }) =>
        Object.freeze({
          name: patternName,
          title: id,
          level: "error",
          body: program,
        })
      ),
    },
    undefined,
    2
  )}\n`;
}

function collectBoundedOutput(
  stream: Stream.Stream<Uint8Array, PlatformError.PlatformError>,
  channel: "stdout" | "stderr",
  outputLimit: number
): Effect.Effect<string, RuleEvaluationFailure> {
  type OutputState = Readonly<{ buffer: Uint8Array; bytes: number }>;
  return Stream.runFoldEffect(
    stream.pipe(
      Stream.mapError((error) =>
        failure("ExecutionFailed", `Failed to drain Grit ${channel}: ${error.message}`)
      )
    ),
    () => Object.freeze({ buffer: new Uint8Array(outputLimit), bytes: 0 }),
    (state, chunk): Effect.Effect<OutputState, RuleEvaluationFailure> => {
      if (chunk.byteLength === 0) return Effect.succeed(state);
      const bytes = state.bytes + chunk.byteLength;
      return bytes > outputLimit
        ? fail("InvalidOutput", `Grit ${channel} exceeded its ${outputLimit}-byte output limit`)
        : Effect.sync(() => {
            state.buffer.set(chunk, state.bytes);
            return Object.freeze({ buffer: state.buffer, bytes });
          });
    }
  ).pipe(
    Effect.flatMap((state) =>
      Effect.try({
        try: () =>
          new TextDecoder("utf-8", { fatal: true }).decode(state.buffer.subarray(0, state.bytes)),
        catch: (error) =>
          failure("InvalidOutput", `Grit ${channel} was not valid UTF-8: ${errorMessage(error)}`),
      })
    )
  );
}

function gritStderrLimit(subjectPaths: readonly string[]): number {
  const encodedSubjectPaths = Buffer.byteLength(JSON.stringify(subjectPaths), "utf8");
  return Math.min(MAX_GRIT_STDERR_BYTES, encodedSubjectPaths + GRIT_REPORT_HEADROOM_BYTES);
}

function mapPlatform(reason: RuleEvaluationFailure["reason"], context: string) {
  return <A, R>(
    effect: Effect.Effect<A, PlatformError.PlatformError, R>
  ): Effect.Effect<A, RuleEvaluationFailure, R> =>
    effect.pipe(Effect.mapError((error) => failure(reason, `${context}: ${error.message}`)));
}

function fail(
  reason: RuleEvaluationFailure["reason"],
  detail: string
): Effect.Effect<never, RuleEvaluationFailure> {
  return Effect.fail(failure(reason, detail));
}

function failure(reason: RuleEvaluationFailure["reason"], detail: string): RuleEvaluationFailure {
  const normalized = detail.trim() || "Rule evaluation failed";
  const bounded =
    normalized.length <= MAX_RULE_EVALUATION_FAILURE_DETAIL
      ? normalized
      : `${normalized.slice(0, MAX_RULE_EVALUATION_FAILURE_DETAIL - 3)}...`;
  return Object.freeze({
    _tag: "RuleEvaluationFailure",
    reason,
    detail: bounded,
  });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function compareFindings(left: RuleEvaluationFinding, right: RuleEvaluationFinding): number {
  return (
    compareText(left.path, right.path) ||
    left.start.line - right.start.line ||
    left.start.column - right.start.column ||
    left.start.offset - right.start.offset ||
    left.end.line - right.end.line ||
    left.end.column - right.end.column ||
    left.end.offset - right.end.offset ||
    compareText(left.message ?? "", right.message ?? "")
  );
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
