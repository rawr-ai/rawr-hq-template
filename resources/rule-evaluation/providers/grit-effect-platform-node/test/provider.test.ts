import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import type {
  RuleEvaluationFailure,
  RuleEvaluationSubject,
} from "@habitat-ai/resource-rule-evaluation";
import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  type Layer,
  Path,
  PlatformError,
} from "effect";
import { ChildProcessSpawner } from "effect/process";

import { makeGritRuleEvaluationResource, makeNodeGritRuleEvaluationResource } from "../index";

const require = createRequire(import.meta.url);
const gritEntrypoint = require.resolve("@getgrit/cli/run-grit.js");
const fixtureRoots: string[] = [];

afterEach(async () => {
  for (const root of fixtureRoots.splice(0)) {
    const basename = path.basename(root);
    if (
      path.dirname(root) !== tmpdir() ||
      path.join(tmpdir(), basename) !== root ||
      !basename.startsWith("rule-evaluation-test-")
    ) {
      throw new Error(`Refusing to remove unexpected test fixture: ${root}`);
    }
    await rm(root, { recursive: true, force: true });
  }
});

describe("grit-effect-platform-node rule evaluation", () => {
  test.skipIf(process.platform === "win32")(
    "scopes real Grit filenames to the entire workspace suffix and finds the last selected file",
    async () => {
      const fixture = await makeFixture();
      const workspaceRoot = path.join(fixture, "long checkout ".repeat(10));
      const directory = path.join(workspaceRoot, "src", "nested");
      await mkdir(directory, { recursive: true });
      const files = Array.from({ length: 147 }, (_, index) =>
        path.join(directory, "clean-" + index + ".ts")
      );
      const last = path.join(directory, 'z雪 "quoted"\\literal.ts');
      await Promise.all(files.map((file) => writeFile(file, "allowed();\n")));
      await writeFile(last, "forbidden();\n");
      await writeFile(path.join(directory, "unselected.ts"), "forbidden();\n");
      const catalogs = await observeCatalogs();
      const program = [
        "language js(typescript)",
        '`forbidden()` where { $filename <: r"^w/src/nested/.*\\.ts$" }',
      ].join("\n");
      const result = await Effect.runPromise(
        catalogs.observe(
          makeGritRuleEvaluationResource(gritProviderConfig()).evaluate({
            workspaceRoot,
            subjects: [...files, last].map(fileSubject),
            programs: [
              { id: "all", program: "language js(typescript)\n`forbidden()`" },
              { id: "scoped", program },
            ],
          })
        )
      );
      expect(result.results.map(({ findings }) => findings.map(({ path }) => path))).toEqual([
        [last],
        [last],
      ]);
      await expectCatalogsRemoved(catalogs.roots, 2);
      expect(await readFile(last, "utf8")).toBe("forbidden();\n");
    },
    60_000
  );

  test.skipIf(process.platform === "win32")(
    "distinguishes absolute and scoped Grit filename anchors while preserving suffix matches",
    async () => {
      const workspaceRoot = await makeFixture();
      const directory = path.join(workspaceRoot, "selected");
      await mkdir(directory);
      const subject = path.join(directory, "untracked.ts");
      await writeFile(subject, "forbidden();\n");
      await writeFile(path.join(workspaceRoot, ".gitignore"), "selected/untracked.ts\n");
      const programs = [
        { id: "absolute", pattern: "^/.*" },
        { id: "scoped", pattern: "^w/.*" },
        { id: "suffix", pattern: "^(?:.*/)?selected/untracked\\.ts$" },
      ].map(({ id, pattern }) => ({
        id,
        program: 'language js(typescript)\n`forbidden()` where { $filename <: r"' + pattern + '" }',
      }));
      const resource = makeNodeGritRuleEvaluationResource(gritProviderConfig());
      const request = { programs, subjects: [fileSubject(subject)] };
      const absolute = await Effect.runPromise(resource.evaluate(request));
      const scoped = await Effect.runPromise(resource.evaluate({ ...request, workspaceRoot }));
      expect(absolute.results.map(({ findings }) => findings.map(({ path }) => path))).toEqual([
        [subject],
        [],
        [subject],
      ]);
      expect(scoped.results.map(({ findings }) => findings.map(({ path }) => path))).toEqual([
        [],
        [subject],
        [subject],
      ]);
    },
    60_000
  );

  test.skipIf(process.platform === "win32")(
    "keeps mixed Grit directories and files absolute and refuses scoped directories before launch",
    async () => {
      const workspaceRoot = await makeFixture();
      const directory = path.join(workspaceRoot, "selected");
      const link = path.join(workspaceRoot, "alias");
      await mkdir(directory);
      await symlink(directory, link);
      const child = path.join(directory, "untracked.ts");
      const file = path.join(workspaceRoot, "explicit.ts");
      const other = path.join(workspaceRoot, "unselected.ts");
      for (const subject of [child, file, other]) await writeFile(subject, "forbidden();\n");
      const program = "language js(typescript)\n`forbidden()`";
      const result = await Effect.runPromise(
        makeNodeGritRuleEvaluationResource(gritProviderConfig()).evaluate(
          evaluationRequest("mixed", program, [file, directorySubject(directory)])
        )
      );
      expect(result.results[0]?.findings.map(({ path }) => path)).toEqual([file, child]);

      const { capture, resource } = await captureGritArguments(workspaceRoot);
      const catalogs = await observeCatalogs();
      for (const subjects of [
        [directorySubject(workspaceRoot)],
        [directorySubject(directory)],
        [file, directorySubject(directory)],
        [link],
      ]) {
        const rejected = await evaluationFailure(
          catalogs.observe(
            resource.evaluate({
              ...evaluationRequest("directory", program, subjects),
              workspaceRoot,
            })
          )
        );
        expect(rejected.reason).toBe("InvalidInput");
      }
      expect(catalogs.roots).toEqual([]);
      expect(await readdir(workspaceRoot)).not.toContain(path.basename(capture));
    },
    60_000
  );

  test.skipIf(process.platform === "win32")(
    "refuses lexical and physical escapes before launching Grit",
    async () => {
      const workspaceRoot = await makeFixture();
      const outside = await makeFixture();
      const { script, capture, resource } = await captureGritArguments(outside);
      const link = path.join(workspaceRoot, "link");
      await symlink(outside, link);
      for (const subject of [
        script,
        path.join(link, path.basename(script)),
        workspaceRoot + "/../other.ts",
      ]) {
        const rejected = await evaluationFailure(
          resource
            .evaluate({
              ...evaluationRequest("escape", "rule", [subject]),
              workspaceRoot,
            })
            .pipe(Effect.provide(NodeServices.layer))
        );
        expect(rejected.reason).toBe("InvalidInput");
      }
      expect(await readdir(outside)).not.toContain(path.basename(capture));
    }
  );

  test.skipIf(process.platform === "win32")(
    "refuses a clean report when Grit could not read a selected file as UTF-8",
    async () => {
      const workspaceRoot = await makeFixture();
      const clean = path.join(workspaceRoot, "clean.ts");
      const missing = path.join(workspaceRoot, "unreadable.ts");
      await writeFile(clean, "allowed();\n");
      await writeFile(missing, new Uint8Array([0xff, 0xfe]));
      const resource = makeNodeGritRuleEvaluationResource(gritProviderConfig());
      const request = evaluationRequest("coverage", "language js(typescript)\n`forbidden()`", [
        clean,
        missing,
      ]);
      const absolute = await evaluationFailure(resource.evaluate(request));
      expect(absolute.reason).toBe("InvalidOutput");
      expect(absolute.detail).toContain(missing);
      const scoped = await evaluationFailure(resource.evaluate({ ...request, workspaceRoot }));
      expect(scoped.reason).toBe("InvalidOutput");
      expect(scoped.detail).toContain("w/unreadable.ts");
    },
    60_000
  );

  test.skipIf(process.platform === "win32")(
    "requires an explicit child even when Grit walks its parent and a same-named bystander",
    async () => {
      const root = await makeFixture();
      const parent = path.join(root, "src");
      const other = path.join(root, "other");
      await mkdir(parent);
      await mkdir(other);
      const selected = path.join(parent, "target.ts");
      const bystander = path.join(other, "target.ts");
      await writeFile(bystander, "forbidden();\n");
      await writeFile(path.join(parent, "clean.ts"), "allowed();\n");
      await writeFile(path.join(other, "extra.ts"), "allowed();\n");
      await writeFile(selected, new Uint8Array([0xff, 0xfe]));
      const resource = makeNodeGritRuleEvaluationResource(gritProviderConfig());
      const walks = [directorySubject(parent), directorySubject(other)];
      const program = "language js(typescript)\n`forbidden()`";
      const walked = await Effect.runPromise(
        resource.evaluate(evaluationRequest("walk", program, walks))
      );
      expect(walked.results[0]?.findings.map(({ path }) => path)).toEqual([bystander]);
      const request = evaluationRequest("mixed", program, [...walks, selected]);
      const failure = await evaluationFailure(resource.evaluate(request));
      expect(failure.reason).toBe("InvalidOutput");
      expect(failure.detail).toContain(selected);

      await writeFile(selected, "allowed();\n");
      expect((await Effect.runPromise(resource.evaluate(request))).results[0]?.findings).toEqual(
        walked.results[0]?.findings
      );
    },
    60_000
  );

  test("requires fresh file coverage from each program", async () => {
    const root = await makeFixture();
    const subject = path.join(root, "selected.ts");
    await writeFile(subject, "allowed();\n");
    const script = path.join(root, "second-skips.mjs");
    await writeFile(
      script,
      `import { existsSync, writeFileSync } from "node:fs";
const marker = process.argv[2];
const paths = existsSync(marker) ? [] : process.argv.slice(process.argv.indexOf("--grit-dir") + 2);
writeFileSync(marker, "started");
console.error(JSON.stringify({ paths, results: [] }));
`
    );
    const catalogs = await observeCatalogs();
    const failure = await evaluationFailure(
      catalogs.observe(
        makeGritRuleEvaluationResource({
          command: process.execPath,
          args: [script, path.join(root, "marker")],
          timeoutMs: 5_000,
        }).evaluate({
          programs: [
            { id: "first", program: "first()" },
            { id: "second", program: "second()" },
          ],
          subjects: [fileSubject(subject)],
        })
      )
    );
    expect(failure.reason).toBe("InvalidOutput");
    expect(failure.detail).toContain("selected.ts");
    await expectCatalogsRemoved(catalogs.roots, 2);
  });

  test.skipIf(process.platform === "win32")(
    "rejects out-of-selection, ambiguous and escaped findings",
    async () => {
      const workspaceRoot = await makeFixture();
      const subject = path.join(workspaceRoot, "selected.ts");
      await writeFile(subject, "allowed();\n");
      const request = evaluationRequest("unselected", "rule", [subject]);
      for (const [selected, scope] of [
        [subject, {}],
        ["w/selected.ts", { workspaceRoot }],
      ] as const) {
        const unexpected = await writeReportExecutable(workspaceRoot, "unexpected-grit", {
          paths: [selected, selected + "x"],
          results: [],
        });
        const failure = await evaluationFailure(
          makeNodeGritRuleEvaluationResource({
            command: unexpected,
            args: [],
            timeoutMs: 1_000,
          }).evaluate({ ...request, ...scope })
        );
        expect(failure.reason).toBe("InvalidOutput");
        expect(failure.detail).toContain("outside the selected files");
      }
      for (const [selected, name, scope] of [
        [subject, subject + "x", {}],
        ["w/selected.ts", "w/selected.ts/child", { workspaceRoot }],
        ["w/selected.ts", "w/selected.tsx", { workspaceRoot }],
        ["w/selected.ts", "w/../outside", { workspaceRoot }],
        ["w/selected.ts", "w/./selected.ts", { workspaceRoot }],
        ["w/selected.ts", subject, { workspaceRoot }],
      ] as const) {
        const executable = await writeReportExecutable(workspaceRoot, "bad-grit", {
          paths: [selected],
          results: [
            {
              check_id: "#habitat_rule_evaluation_0/js",
              local_name: "habitat_rule_evaluation_0",
              path: name,
              start: { line: 1, col: 1, offset: 0 },
              end: { line: 1, col: 2, offset: 1 },
              extra: { message: null, severity: "error" },
            },
          ],
        });
        const rejected = await evaluationFailure(
          makeNodeGritRuleEvaluationResource({
            command: executable,
            args: [],
            timeoutMs: 1_000,
          }).evaluate({ ...request, ...scope })
        );
        expect(rejected.reason).toBe("InvalidOutput");
        expect(rejected.detail).toContain("finding outside the selected files");
      }
    }
  );

  test.skipIf(process.platform === "win32")(
    "fails setup and removes the catalog if the workspace link cannot be made",
    async () => {
      const workspaceRoot = await makeFixture();
      const { script, resource } = await captureGritArguments(workspaceRoot);
      const catalogs = await observeCatalogs();
      const rejected = await evaluationFailure(
        catalogs.observe(
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            return yield* resource
              .evaluate({
                ...evaluationRequest("link", "rule", [script]),
                workspaceRoot,
              })
              .pipe(
                Effect.provideService(FileSystem.FileSystem, {
                  ...fs,
                  symlink: (target, link) => fs.symlink(target, path.dirname(link)),
                })
              );
          })
        )
      );
      expect(rejected.reason).toBe("SetupFailed");
      expect(rejected.detail).toContain("Failed to link Grit workspace");
      expect(await readdir(workspaceRoot)).toEqual([path.basename(script)]);
      await expectCatalogsRemoved(catalogs.roots, 1);
    }
  );

  test("returns clean and finding results from the real Grit executable", async () => {
    const fixture = await makeFixture();
    const subject = path.join(fixture, "subject.ts");
    const resource = makeNodeGritRuleEvaluationResource(gritProviderConfig());
    const program = "language js(typescript)\n`forbidden()`";

    await writeFile(subject, "allowed();\n");
    expect(
      await Effect.runPromise(resource.evaluate(evaluationRequest("forbidden", program, [subject])))
    ).toEqual({ results: [{ programId: "forbidden", findings: [] }] });

    await writeFile(subject, "forbidden();\n");
    const result = await Effect.runPromise(
      resource.evaluate(evaluationRequest("forbidden", program, [subject]))
    );
    expect(result).toEqual({
      results: [
        {
          programId: "forbidden",
          findings: [
            {
              path: subject.split(path.sep).join("/"),
              start: { line: 1, column: 1, offset: 0 },
              end: { line: 1, column: 12, offset: 11 },
              message: null,
            },
          ],
        },
      ],
    });
  }, 60_000);

  test("keeps real Grit findings local when the temporary catalog is inside a Git checkout", async () => {
    const checkout = await makeFixture();
    const git = path.join(checkout, ".git");
    await mkdir(path.join(git, "objects"), { recursive: true });
    await mkdir(path.join(git, "refs"));
    await writeFile(path.join(git, "HEAD"), "ref: refs/heads/main\n");
    await writeFile(
      path.join(git, "config"),
      '[remote "origin"]\nurl = https://github.com/example/project.git\n'
    );

    const subject = path.join(await makeFixture(), "subject.ts");
    await writeFile(subject, "forbidden();\n");
    const catalogs = await observeCatalogs();
    const resource = makeGritRuleEvaluationResource(gritProviderConfig());
    const result = await Effect.runPromise(
      catalogs.observe(
        resource.evaluate(
          evaluationRequest("local", "language js(typescript)\n`forbidden()`", [subject])
        ),
        checkout
      )
    );
    expect(result.results).toMatchObject([
      { programId: "local", findings: [{ path: subject.split(path.sep).join("/") }] },
    ]);
    await expectCatalogsRemoved(catalogs.roots, 1);
  }, 60_000);

  test("enforces filename-scoped findings with the real Grit executable", async () => {
    const fixture = await makeFixture();
    const service = path.join(fixture, "src/service");
    const other = path.join(fixture, "other");
    const forbidden = path.join(service, "forbidden.ts");
    const allowed = path.join(service, "allowed.ts");
    const outside = path.join(other, "outside.ts");
    await mkdir(service, { recursive: true });
    await mkdir(other);
    await writeFile(forbidden, "forbidden();\r\n");
    await writeFile(allowed, "allowed();\r\n");
    await writeFile(outside, "forbidden();\r\n");
    const program = [
      "language js(typescript)",
      "predicate service_source() {",
      String.raw`  $filename <: r"^(?:.*/)?src/service/.*\.ts$"`,
      "}",
      "or {",
      "  `forbidden()` where { service_source() }",
      "}",
    ].join("\n");

    const evaluate = (subjects: readonly (string | RuleEvaluationSubject)[]) =>
      makeNodeGritRuleEvaluationResource(gritProviderConfig()).evaluate(
        evaluationRequest("filename-scope", program, subjects)
      );
    const result = await Effect.runPromise(evaluate([outside, allowed, forbidden]));
    expect(
      result.results.map(({ findings }) => findings.map((finding) => path.normalize(finding.path)))
    ).toEqual([[forbidden]]);
    if (path.sep === "\\") {
      const rejected = await evaluationFailure(evaluate([directorySubject(fixture)]));
      expect(rejected.reason).toBe("ExecutionFailed");
      expect(rejected.detail).toContain("cannot evaluate on Windows");
    } else {
      expect(await Effect.runPromise(evaluate([directorySubject(fixture)]))).toEqual(result);
    }
  }, 60_000);

  test("renders Windows subjects for Grit in caller order without rewriting POSIX names", async () => {
    const fixture = await makeFixture();
    const { script, capture, resource } = await captureGritArguments(fixture);
    const program = "language js(typescript)\n`forbidden()`";
    const windows = [
      String.raw`D:\folder with spaces\src\service\a.ts`,
      String.raw`\\server\share\src/service\b.ts`,
      "C:/workspace/src/service/c.ts",
    ];
    await Effect.runPromise(
      withSubjectPathDialect(
        resource.evaluate(evaluationRequest("win32", program, windows)),
        path.win32,
        (fs) => fs.stat(script)
      )
    );
    expect(JSON.parse(await readFile(capture, "utf8"))).toEqual([
      "D:/folder with spaces/src/service/a.ts",
      "//server/share/src/service/b.ts",
      "C:/workspace/src/service/c.ts",
    ]);

    const literal = String.raw`/work/src/service/literal\name.ts`;
    const posix = [literal, "/work/src/service/next.ts", literal];
    await Effect.runPromise(
      withSubjectPathDialect(
        resource.evaluate(evaluationRequest("posix", program, posix)),
        path.posix
      )
    );
    expect(JSON.parse(await readFile(capture, "utf8"))).toEqual(posix);
    const win = "C:\\work\\literal.ts";
    await Effect.runPromise(
      withSubjectPathDialect(
        resource.evaluate({
          ...evaluationRequest("scoped-win32", program, [win]),
          workspaceRoot: "C:\\work",
        }),
        path.win32,
        (fs, original) => fs.stat(original === win ? script : original)
      )
    );
    expect(JSON.parse(await readFile(capture, "utf8"))).toEqual(["C:/work/literal.ts"]);
  });

  test("rejects Windows directory and mixed subjects before launching Grit, including directory links", async () => {
    const fixture = await makeFixture();
    const { script, capture, resource } = await captureGritArguments(fixture);
    const directory = path.join(fixture, "looks-like-a-file.ts");
    const link = path.join(fixture, "link.ts");
    await mkdir(directory);
    await symlink(directory, link, "junction");
    const file = String.raw`C:\work\extensionless`;
    const dir = String.raw`C:\work\looks-like-a-file.ts`;
    const linkedDir = String.raw`C:\work\link.ts`;
    const hostSubjects = new Map([
      [file, script],
      [dir, directory],
      [linkedDir, link],
    ]);
    for (const subjects of [[directorySubject(dir)], [file, directorySubject(dir)], [linkedDir]]) {
      const rejected = await evaluationFailure(
        withSubjectPathDialect(
          resource.evaluate(
            evaluationRequest("directory", "language js(typescript)\n`forbidden()`", subjects)
          ),
          path.win32,
          (fs, subject) => fs.stat(hostSubjects.get(subject) ?? subject)
        )
      );
      expect(rejected.reason).toBe("ExecutionFailed");
      expect(rejected.detail).toContain("cannot evaluate on Windows");
      expect(rejected.detail).toContain("POSIX");
    }
    expect(await readdir(fixture)).not.toContain(path.basename(capture));
  });

  test("reports Windows stat failures and unsupported file types without claiming a directory", async () => {
    const fixture = await makeFixture();
    const { script, capture, resource } = await captureGritArguments(fixture);
    const subject = String.raw`C:\work\subject.ts`;
    const evaluate = () =>
      resource.evaluate(
        evaluationRequest("invalid-type", "language js(typescript)\n`forbidden()`", [subject])
      );
    const missing = await evaluationFailure(
      withSubjectPathDialect(evaluate(), path.win32, (fs) => fs.stat(path.join(fixture, "missing")))
    );
    expect(missing.reason).toBe("ExecutionFailed");
    expect(missing.detail).toContain("Failed to inspect");
    expect(missing.detail).toContain(subject);
    expect(missing.detail).not.toContain("cannot evaluate on Windows");

    const special = await evaluationFailure(
      withSubjectPathDialect(evaluate(), path.win32, (fs) =>
        fs.stat(script).pipe(Effect.map((info) => ({ ...info, type: "Socket" as const })))
      )
    );
    expect(special.reason).toBe("ExecutionFailed");
    expect(special.detail).toContain("Socket");
    expect(special.detail).not.toContain("cannot evaluate on Windows");
    expect(await readdir(fixture)).not.toContain(path.basename(capture));
  });

  test("rejects only Windows file arguments already over the UTF-16 command line limit", async () => {
    const fixture = await makeFixture();
    const { script, resource } = await captureGritArguments(fixture);
    let spawnCalls = 0;
    const spawner = ChildProcessSpawner.make(() => {
      spawnCalls++;
      return Effect.fail(PlatformError.badArgument({ module: "test", method: "spawn" }));
    });
    const run = (subjects: readonly string[], dialect: typeof path.win32) =>
      evaluationFailure(
        withSubjectPathDialect(
          resource
            .evaluate(evaluationRequest("argv-limit", "language js(typescript)\n`a()`", subjects))
            .pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner)),
          dialect,
          (fs) => fs.stat(script)
        )
      );

    // 128 paths of 255 UTF-16 units plus 127 separators and the NUL = 32768.
    const overLimit = Array.from(
      { length: 128 },
      (_, i) => `C:/${i}-`.padEnd(250, "x") + "\u{10000}.ts"
    );
    const rejected = await run(overLimit, path.win32);
    expect(rejected.reason).toBe("ExecutionFailed");
    expect(rejected.detail).toContain("Windows command line limit of 32767 UTF-16 code units");
    expect(rejected.detail).toContain("selected files: 128; minimum required: 32768");
    expect(rejected.detail).toContain("POSIX");
    expect(spawnCalls).toBe(0);

    // The command and quoting add overhead; exactly 32767 subject units must reach the spawner.
    const atLimit = overLimit.map((p, i) => (i === 0 ? p.slice(0, -1) : p));
    expect((await run(atLimit, path.win32)).detail).toContain("test.spawn");
    expect(
      (
        await run(
          overLimit.map((p) => p.replace("C:/", "/p/")),
          path.posix
        )
      ).detail
    ).toContain("test.spawn");
    expect(spawnCalls).toBe(2);
  });

  test("rejects Windows namespace and incomplete subjects before launching Grit", async () => {
    const fixture = await makeFixture();
    const resource = makeGritRuleEvaluationResource({
      command: path.join(fixture, "must-not-start"),
      args: [],
      timeoutMs: 1_000,
    });
    const invalid = [
      String.raw`\\?\C:\workspace\subject.ts`,
      String.raw`\\?\UNC\server\share\subject.ts`,
      String.raw`\\.\C:\workspace\subject.ts`,
      "//./PhysicalDrive0",
      String.raw`\??\C:\workspace\subject.ts`,
      String.raw`\workspace\subject.ts`,
      "//server/",
    ];
    for (const subject of invalid) {
      const rejected = await evaluationFailure(
        withSubjectPathDialect(
          resource.evaluate(
            evaluationRequest("invalid", "language js(typescript)\n`forbidden()`", [subject])
          ),
          path.win32
        )
      );
      expect(rejected.reason).toBe("InvalidInput");
    }
  });

  test("evaluates multiple programs sequentially and attributes each finding", async () => {
    const fixture = await makeFixture();
    const subject = path.join(fixture, "subject.ts");
    await writeFile(subject, "first_forbidden();\nsecond_forbidden();\n");

    const result = await Effect.runPromise(
      makeNodeGritRuleEvaluationResource(gritProviderConfig()).evaluate({
        programs: [
          {
            id: "first-rule",
            program: "language js(typescript)\n`first_forbidden()`",
          },
          {
            id: "second-rule",
            program: "language js(typescript)\n`second_forbidden()`",
          },
          {
            id: "clean-rule",
            program: "language js(typescript)\n`not_present()`",
          },
        ],
        subjects: [fileSubject(subject)],
      })
    );

    expect(result.results.map(({ programId }) => programId)).toEqual([
      "first-rule",
      "second-rule",
      "clean-rule",
    ]);
    expect(result.results.map(({ findings }) => findings.map(({ start }) => start.line))).toEqual([
      [1],
      [2],
      [],
    ]);
    expect(
      result.results
        .flatMap(({ findings }) => findings)
        .every(({ path: findingPath }) => path.normalize(findingPath) === subject)
    ).toBe(true);
  }, 60_000);

  test("gives each sequential program an independent deadline", async () => {
    const fixture = await makeFixture();
    const subject = path.join(fixture, "subject.ts");
    const invocationPath = path.join(fixture, "deadline-invocations");
    await writeFile(subject, "allowed();\n");
    const executable = await writeExecutable(
      fixture,
      "deadline-grit",
      `#!/bin/sh\nwhile [ "$1" != "--grit-dir" ]; do shift; done\nshift\npattern_count=$(grep -c '"name":' "$1/grit.yaml")\nprintf x >> '${invocationPath}'\nif [ "$pattern_count" -eq 1 ]; then sleep 1; else sleep 2; fi\nprintf '%s\\n' '${JSON.stringify({ paths: [subject], results: [] })}' >&2\n`
    );

    await expect(
      Effect.runPromise(
        makeNodeGritRuleEvaluationResource({
          command: executable,
          args: [],
          timeoutMs: 1_500,
        }).evaluate({
          programs: [
            { id: "deadline-a", program: "language js(typescript)\n`first()`" },
            { id: "deadline-b", program: "language js(typescript)\n`second()`" },
          ],
          subjects: [fileSubject(subject)],
        })
      )
    ).resolves.toEqual({
      results: [
        { programId: "deadline-a", findings: [] },
        { programId: "deadline-b", findings: [] },
      ],
    });
    expect(await readFile(invocationPath, "utf8")).toBe("xx");
  });

  test("maps exact wire positions and messages in deterministic order", async () => {
    const fixture = await makeFixture();
    const subject = path.join(fixture, "subject.ts");
    await writeFile(subject, "allowed();\n");
    const executable = await writeReportExecutable(fixture, "valid-report-grit", {
      paths: [subject],
      results: [
        {
          check_id: "#habitat_rule_evaluation_0/js",
          local_name: "habitat_rule_evaluation_0",
          path: subject,
          start: { line: 2, col: 3, offset: 14 },
          end: { line: 2, col: 9, offset: 20 },
          extra: { message: "later finding", severity: "error" },
        },
        {
          check_id: "#habitat_rule_evaluation_0/js",
          local_name: "habitat_rule_evaluation_0",
          path: subject,
          start: { line: 1, col: 2, offset: 1 },
          end: { line: 1, col: 7, offset: 6 },
          extra: { message: "earlier finding", severity: "error" },
        },
      ],
    });

    expect(
      await Effect.runPromise(
        makeNodeGritRuleEvaluationResource({
          command: executable,
          args: [],
          timeoutMs: 1_000,
        }).evaluate(
          evaluationRequest("ordered", "language js(typescript)\n`forbidden()`", [subject])
        )
      )
    ).toEqual({
      results: [
        {
          programId: "ordered",
          findings: [
            {
              path: subject,
              start: { line: 1, column: 2, offset: 1 },
              end: { line: 1, column: 7, offset: 6 },
              message: "earlier finding",
            },
            {
              path: subject,
              start: { line: 2, column: 3, offset: 14 },
              end: { line: 2, column: 9, offset: 20 },
              message: "later finding",
            },
          ],
        },
      ],
    });
  });

  test.each([
    ["habitat_rule_evaluation", "#another_pattern/js"],
    ["habitat_rule_evaluation_0", "github.com/foreign/repo#habitat_rule_evaluation_0/js"],
  ])("rejects Grit identity %s with check_id %s", async (local_name, check_id) => {
    const fixture = await makeFixture();
    const subject = path.join(fixture, "subject.ts");
    await writeFile(subject, "allowed();\n");
    const executable = await writeReportExecutable(fixture, "wrong-identity-grit", {
      paths: [subject],
      results: [
        {
          check_id,
          local_name,
          path: subject,
          start: { line: 1, col: 1, offset: 0 },
          end: { line: 1, col: 2, offset: 1 },
          extra: { message: null, severity: "error" },
        },
      ],
    });

    const rejected = await evaluationFailure(
      makeNodeGritRuleEvaluationResource({
        command: executable,
        args: [],
        timeoutMs: 1_000,
      }).evaluate(evaluationRequest("wrong", "language js(typescript)\n`forbidden()`", [subject]))
    );
    expect(rejected).toMatchObject({
      _tag: "RuleEvaluationFailure",
      reason: "InvalidOutput",
    });
  });

  test("accepts one JSON report framed by ordinary Grit diagnostics", async () => {
    const fixture = await makeFixture();
    const subject = path.join(fixture, "subject.ts");
    await writeFile(subject, "allowed();\n");
    const executable = await writeStderrExecutable(fixture, "diagnostic-report-grit", [
      "Failed to submit analytics event",
      JSON.stringify({ paths: [subject], results: [] }),
      "Failed to flush analytics worker",
    ]);

    await expect(
      Effect.runPromise(
        makeNodeGritRuleEvaluationResource({
          command: executable,
          args: [],
          timeoutMs: 1_000,
        }).evaluate(
          evaluationRequest("diagnostics", "language js(typescript)\n`forbidden()`", [subject])
        )
      )
    ).resolves.toEqual({ results: [{ programId: "diagnostics", findings: [] }] });
  });

  test("rejects zero, multiple, or structurally invalid JSON reports", async () => {
    const fixture = await makeFixture();
    const subject = path.join(fixture, "subject.ts");
    await writeFile(subject, "allowed();\n");
    const report = JSON.stringify({ paths: [subject], results: [] });
    const unexpectedJson = JSON.stringify({ message: "not a Grit report" });
    const cases = [
      ["diagnostic-only-grit", ["Failed to submit analytics event"]],
      ["multiple-report-grit", [report, report]],
      ["wrong-json-grit", [unexpectedJson]],
      ["wrong-json-before-report-grit", [unexpectedJson, report]],
      ["wrong-json-after-report-grit", [report, unexpectedJson]],
    ] as const;

    for (const [name, lines] of cases) {
      const executable = await writeStderrExecutable(fixture, name, lines);
      const rejected = await evaluationFailure(
        makeNodeGritRuleEvaluationResource({
          command: executable,
          args: [],
          timeoutMs: 1_000,
        }).evaluate(evaluationRequest(name, "language js(typescript)\n`forbidden()`", [subject]))
      );
      expect(rejected).toMatchObject({
        _tag: "RuleEvaluationFailure",
        reason: "InvalidOutput",
      });
    }
  });

  test("checks the selected executable before starting a pinned evaluator", async () => {
    const root = await makeFixture();
    const command = path.join(root, "grit");
    const marker = path.join(root, "started");
    const subject = path.join(root, "subject.ts");
    const source = `#!/bin/sh\necho a >> "${marker}"\necho '${JSON.stringify({ paths: [subject], results: [] })}' >&2\n`;
    const request = evaluationRequest("pinned", "language js(typescript)\n`forbidden()`", [
      subject,
    ]);
    const config = {
      command,
      args: [],
      timeoutMs: 5_000,
      binary: {
        expected: {
          bytes: Buffer.byteLength(source),
          sha256: createHash("sha256").update(source).digest("hex"),
        },
        repair: "Provision the pinned binary.",
      },
    };
    const evaluator = makeNodeGritRuleEvaluationResource(config);
    const rejected = {
      reason: "SetupFailed",
      detail: expect.stringContaining(config.binary.repair),
    };
    expect(await evaluationFailure(evaluator.evaluate(request))).toMatchObject(rejected);
    await writeExecutable(root, "grit", source);
    await Effect.runPromise(evaluator.evaluate(request));
    await writeExecutable(root, "grit", source.replace("echo a", "echo b"));
    expect(await evaluationFailure(evaluator.evaluate(request))).toMatchObject(rejected);
    expect(await readFile(marker, "utf8")).toBe("a\n");

    const unsupported = makeNodeGritRuleEvaluationResource({
      ...config,
      binary: { ...config.binary, expected: null },
    });
    expect(await evaluationFailure(unsupported.evaluate(request))).toMatchObject(rejected);
    expect(await readFile(marker, "utf8")).toBe("a\n");
  });

  test("maps launch, nonzero exit, and malformed output failures", async () => {
    const fixture = await makeFixture();
    const subject = path.join(fixture, "subject.ts");
    await writeFile(subject, "allowed();\n");

    const unavailable = await evaluationFailure(
      makeNodeGritRuleEvaluationResource({
        command: path.join(fixture, "missing-grit"),
        args: [],
        timeoutMs: 1_000,
      }).evaluate(
        evaluationRequest("unavailable", "language js(typescript)\n`forbidden()`", [subject])
      )
    );
    expect(unavailable).toMatchObject({
      _tag: "RuleEvaluationFailure",
      reason: "ExecutionFailed",
    });

    const nonzeroExecutable = await writeExecutable(
      fixture,
      "nonzero-grit",
      "#!/bin/sh\nprintf 'native failure\\n' >&2\nexit 23\n"
    );
    const nonzero = await evaluationFailure(
      makeNodeGritRuleEvaluationResource({
        command: nonzeroExecutable,
        args: [],
        timeoutMs: 1_000,
      }).evaluate(evaluationRequest("nonzero", "language js(typescript)\n`forbidden()`", [subject]))
    );
    expect(nonzero).toEqual({
      _tag: "RuleEvaluationFailure",
      reason: "ExecutionFailed",
      detail: "Grit exited with code 23: native failure",
    });

    const malformedExecutable = await writeExecutable(
      fixture,
      "malformed-grit",
      "#!/bin/sh\nprintf 'not-json\\n' >&2\n"
    );
    const malformed = await evaluationFailure(
      makeNodeGritRuleEvaluationResource({
        command: malformedExecutable,
        args: [],
        timeoutMs: 1_000,
      }).evaluate(
        evaluationRequest("malformed", "language js(typescript)\n`forbidden()`", [subject])
      )
    );
    expect(malformed).toMatchObject({
      _tag: "RuleEvaluationFailure",
      reason: "InvalidOutput",
    });
  });

  test("rejects relative subject paths at the provider boundary", async () => {
    const fixture = await makeFixture();
    const rejected = await evaluationFailure(
      makeNodeGritRuleEvaluationResource({
        command: path.join(fixture, "missing-grit"),
        args: [],
        timeoutMs: 1_000,
      }).evaluate(
        evaluationRequest("relative", "language js(typescript)\n`forbidden()`", ["subject.ts"])
      )
    );
    expect(rejected).toMatchObject({
      _tag: "RuleEvaluationFailure",
      reason: "InvalidInput",
    });
  });

  test("rejects duplicate invocation-local program identities", async () => {
    const fixture = await makeFixture();
    const subject = path.join(fixture, "subject.ts");
    await writeFile(subject, "allowed();\n");
    const rejected = await evaluationFailure(
      makeNodeGritRuleEvaluationResource({
        command: path.join(fixture, "missing-grit"),
        args: [],
        timeoutMs: 1_000,
      }).evaluate({
        programs: [
          { id: "duplicate", program: "language js(typescript)\n`first()`" },
          { id: "duplicate", program: "language js(typescript)\n`second()`" },
        ],
        subjects: [fileSubject(subject)],
      })
    );
    expect(rejected).toMatchObject({
      _tag: "RuleEvaluationFailure",
      reason: "InvalidInput",
      detail: expect.stringContaining("unique"),
    });
  });

  test("runs one two-thread native process at a time", async () => {
    const fixture = await makeFixture();
    const subject = path.join(fixture, "subject.ts");
    const invocationPath = path.join(fixture, "invocations");
    const lockPath = path.join(fixture, "active-grit");
    await writeFile(subject, "allowed();\n");
    const executable = await writeExecutable(
      fixture,
      "rayon-grit",
      `#!/bin/sh\nif ! mkdir '${lockPath}' 2>/dev/null; then\n  printf 'concurrent grit process\\n' >&2\n  exit 43\nfi\ntrap 'rmdir "${lockPath}"' EXIT\nprintf x >> '${invocationPath}'\nif [ "$RAYON_NUM_THREADS" != "2" ]; then\n  printf 'wrong rayon pool: %s\\n' "$RAYON_NUM_THREADS" >&2\n  exit 42\nfi\nif [ "$GRIT_DOWNLOADS_DISABLED" != "true" ]; then\n  printf 'runtime downloads are not disabled\\n' >&2\n  exit 41\nfi\nsleep 0.05\nprintf '%s\\n' '${JSON.stringify({ paths: [subject], results: [] })}' >&2\n`
    );

    await expect(
      Effect.runPromise(
        makeNodeGritRuleEvaluationResource({
          command: executable,
          args: [],
          timeoutMs: 1_000,
        }).evaluate({
          programs: [
            { id: "rayon-a", program: "language js(typescript)\n`first()`" },
            { id: "rayon-b", program: "language js(typescript)\n`second()`" },
          ],
          subjects: [fileSubject(subject)],
        })
      )
    ).resolves.toEqual({
      results: [
        { programId: "rayon-a", findings: [] },
        { programId: "rayon-b", findings: [] },
      ],
    });
    expect(await readFile(invocationPath, "utf8")).toBe("xx");
  });

  test("cleans its scoped catalog after failure and timeout", async () => {
    const fixture = await makeFixture();
    const subject = path.join(fixture, "subject.ts");
    await writeFile(subject, "allowed();\n");
    const malformedCatalogs = await observeCatalogs();

    const malformedExecutable = await writeExecutable(
      fixture,
      "malformed-grit",
      "#!/bin/sh\nprintf 'not-json\\n' >&2\n"
    );
    const malformed = await evaluationFailure(
      malformedCatalogs.observe(
        makeGritRuleEvaluationResource({
          command: malformedExecutable,
          args: [],
          timeoutMs: 1_000,
        }).evaluate(
          evaluationRequest("malformed", "language js(typescript)\n`forbidden()`", [subject])
        )
      )
    );
    expect(malformed.reason).toBe("InvalidOutput");
    expect(malformed.detail).toContain("no valid stderr JSON report");
    await expectCatalogsRemoved(malformedCatalogs.roots, 1);

    const slowExecutable = await writeExecutable(fixture, "slow-grit", "#!/bin/sh\nsleep 10\n");
    const timeoutCatalogs = await observeCatalogs();
    const timedOut = await evaluationFailure(
      timeoutCatalogs.observe(
        makeGritRuleEvaluationResource({
          command: slowExecutable,
          args: [],
          timeoutMs: 50,
        }).evaluate({
          programs: [
            { id: "timeout-a", program: "language js(typescript)\n`first()`" },
            { id: "timeout-b", program: "language js(typescript)\n`second()`" },
          ],
          workspaceRoot: fixture,
          subjects: [fileSubject(subject)],
        })
      )
    );
    expect(timedOut.reason).toBe("TimedOut");
    expect(timedOut.detail).toContain("50ms timeout");
    await expectCatalogsRemoved(timeoutCatalogs.roots, 1);
    expect(await readFile(subject, "utf8")).toBe("allowed();\n");
  });

  test("retains bounded output independently for each program", async () => {
    const fixture = await makeFixture();
    const subject = path.join(fixture, "subject.ts");
    await writeFile(subject, "allowed();\n");
    const executable = await writeExecutable(
      fixture,
      "scaled-output-grit",
      `#!/usr/bin/env node\nconst subject = ${JSON.stringify(subject)};\nconst message = "x".repeat(200 * 1024);\nprocess.stderr.write(JSON.stringify({ paths: [subject], results: [{ check_id: "#habitat_rule_evaluation_0/js", local_name: "habitat_rule_evaluation_0", path: subject, start: { line: 1, col: 1, offset: 0 }, end: { line: 1, col: 2, offset: 1 }, extra: { message, severity: "error" } }] }));\n`
    );

    const result = await Effect.runPromise(
      makeNodeGritRuleEvaluationResource({
        command: executable,
        args: [],
        timeoutMs: 5_000,
      }).evaluate({
        programs: [
          { id: "large", program: "language js(typescript)\n`large()`" },
          { id: "clean", program: "language js(typescript)\n`clean()`" },
        ],
        subjects: [fileSubject(subject)],
      })
    );

    expect(result.results[0]?.findings[0]?.message?.length).toBe(200 * 1024);
    expect(result.results[1]?.findings[0]?.message?.length).toBe(200 * 1024);
  });

  test("admits a valid report whose encoded subject inventory exceeds fixed headroom", async () => {
    const fixture = await makeFixture();
    const subjectPaths = Array.from({ length: 1_815 }, (_, index) =>
      path.join(
        fixture,
        "subjects",
        `subject-${String(index).padStart(4, "0")}-${"x".repeat(96)}.ts`
      )
    );
    const report = JSON.stringify({ paths: subjectPaths, results: [] });
    expect(new TextEncoder().encode(report).byteLength).toBeGreaterThan(256 * 1_024);
    const executable = await writeExecutable(
      fixture,
      "large-valid-report-grit",
      `#!/usr/bin/env node
const gritDirectory = process.argv.indexOf("--grit-dir");
const subjects = process.argv.slice(gritDirectory + 2);
process.stderr.write(JSON.stringify({ paths: subjects, results: [] }));
`
    );

    await expect(
      Effect.runPromise(
        makeNodeGritRuleEvaluationResource({
          command: executable,
          args: [],
          timeoutMs: 5_000,
        }).evaluate(
          evaluationRequest(
            "large-valid-report",
            "language js(typescript)\n`forbidden()`",
            subjectPaths
          )
        )
      )
    ).resolves.toEqual({ results: [{ programId: "large-valid-report", findings: [] }] });
  });

  test("bounds native output and cleans its scoped catalog after overflow", async () => {
    const fixture = await makeFixture();
    const subject = path.join(fixture, "subject.ts");
    await writeFile(subject, "allowed();\n");
    for (const channel of ["stderr", "stdout"] as const) {
      const catalogs = await observeCatalogs();
      const executable = await writeExecutable(
        fixture,
        `overflow-${channel}-grit`,
        `#!/usr/bin/env node\nprocess.${channel}.write('x'.repeat(512 * 1024));\n`
      );

      const overflow = await evaluationFailure(
        catalogs.observe(
          makeGritRuleEvaluationResource({
            command: executable,
            args: [],
            timeoutMs: 5_000,
          }).evaluate(
            evaluationRequest(`overflow-${channel}`, "language js(typescript)\n`forbidden()`", [
              subject,
            ])
          )
        )
      );
      expect(overflow).toMatchObject({
        _tag: "RuleEvaluationFailure",
        reason: "InvalidOutput",
      });
      expect(overflow.detail).toContain(`Grit ${channel} exceeded`);
      expect(overflow.detail).toContain("output limit");
      await expectCatalogsRemoved(catalogs.roots, 1);
    }
  });

  test("cleans its scoped catalog when evaluation is interrupted", async () => {
    const fixture = await makeFixture();
    const subject = path.join(fixture, "subject.ts");
    await writeFile(subject, "allowed();\n");
    const pidPath = path.join(fixture, "grit.pid");
    const slowExecutable = await writeExecutable(
      fixture,
      "slow-grit",
      `#!/usr/bin/env node\nrequire("node:fs").writeFileSync(${JSON.stringify(pidPath)}, String(process.pid));\nprocess.on("SIGTERM", () => process.exit(0));\nsetInterval(() => {}, 30_000);\n`
    );
    const resource = makeGritRuleEvaluationResource({
      command: slowExecutable,
      args: [],
      timeoutMs: 30_000,
    });
    const allocationRequested = await Effect.runPromise(Deferred.make<void>());
    const allowAllocation = await Effect.runPromise(Deferred.make<void>());
    const catalogs = await observeCatalogs(
      Deferred.succeed(allocationRequested, undefined).pipe(
        Effect.andThen(Deferred.await(allowAllocation))
      )
    );
    const foreignRoots = new Set<string>();
    const fiber = Effect.runFork(
      catalogs.observe(
        resource.evaluate({
          ...evaluationRequest("interrupted", "language js(typescript)\n`forbidden()`", [subject]),
          workspaceRoot: fixture,
        })
      )
    );

    try {
      await Effect.runPromise(
        Deferred.await(allocationRequested).pipe(Effect.timeout("5 seconds"))
      );
      const disappearing = await mkdtemp(path.join(tmpdir(), "habitat-rule-evaluation-foreign-"));
      foreignRoots.add(disappearing);
      expect(await Effect.runPromise(Deferred.isDone(catalogs.ready))).toBe(false);
      const surviving = await mkdtemp(path.join(tmpdir(), "habitat-rule-evaluation-foreign-"));
      foreignRoots.add(surviving);
      const marker = path.join(surviving, "foreign-marker");
      await writeFile(marker, "foreign evaluation");
      expect(await Effect.runPromise(Deferred.isDone(catalogs.ready))).toBe(false);

      await Effect.runPromise(Deferred.succeed(allowAllocation, undefined));
      const root = await Effect.runPromise(
        Deferred.await(catalogs.ready).pipe(Effect.timeout("5 seconds"))
      );
      const pid = await waitForPid(pidPath);
      expect(catalogs.roots).toEqual([root]);
      expect((await lstat(root)).isDirectory()).toBe(true);
      if (process.platform !== "win32") {
        expect(await readFile(path.join(root, "w", "subject.ts"), "utf8")).toBe("allowed();\n");
      }

      await rm(disappearing, { recursive: true, force: true });
      foreignRoots.delete(disappearing);
      await expect(expectCatalogsRemoved(catalogs.roots, 1)).rejects.toThrow(
        `Temporary Grit catalog remained: ${root}`
      );

      await Effect.runPromise(Fiber.interrupt(fiber));
      const exit = await Effect.runPromise(Fiber.await(fiber));
      expect(Exit.isFailure(exit)).toBe(true);
      if (!Exit.isFailure(exit)) throw new Error("Expected evaluation interruption");
      expect(exit.cause.reasons.some(Cause.isInterruptReason)).toBe(true);
      await waitForProcessExit(pid);
      await expectCatalogsRemoved(catalogs.roots, 1);
      expect(await readFile(subject, "utf8")).toBe("allowed();\n");
      expect(await readFile(marker, "utf8")).toBe("foreign evaluation");
    } finally {
      try {
        await Effect.runPromise(Fiber.interrupt(fiber));
      } finally {
        await Promise.all(
          Array.from(foreignRoots, (root) => rm(root, { recursive: true, force: true }))
        );
      }
    }
  }, 20_000);
});

async function makeFixture(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "rule-evaluation-test-"));
  fixtureRoots.push(root);
  return root;
}

function gritProviderConfig() {
  return {
    command: process.platform === "win32" ? "node" : gritEntrypoint,
    args: process.platform === "win32" ? [gritEntrypoint] : [],
    timeoutMs: 30_000,
  } as const;
}

async function writeExecutable(root: string, name: string, source: string): Promise<string> {
  const executable = path.join(root, name);
  await writeFile(executable, source);
  await chmod(executable, 0o755);
  return executable;
}

async function writeReportExecutable(root: string, name: string, report: unknown): Promise<string> {
  return writeStderrExecutable(root, name, [JSON.stringify(report)]);
}

async function writeStderrExecutable(
  root: string,
  name: string,
  lines: readonly string[]
): Promise<string> {
  return writeExecutable(
    root,
    name,
    `#!/bin/sh\ncat >&2 <<'GRIT_OUTPUT'\n${lines.join("\n")}\nGRIT_OUTPUT\n`
  );
}

function fileSubject(absolutePath: string): RuleEvaluationSubject {
  return { absolutePath, kind: "file" };
}

function directorySubject(absolutePath: string): RuleEvaluationSubject {
  return { absolutePath, kind: "directory" };
}

function evaluationRequest(
  id: string,
  program: string,
  subjects: readonly (string | RuleEvaluationSubject)[]
) {
  return {
    programs: [{ id, program }],
    subjects: subjects.map((subject) =>
      typeof subject === "string" ? fileSubject(subject) : subject
    ),
  };
}

async function captureGritArguments(fixture: string) {
  const capture = path.join(fixture, "argv.json");
  const script = path.join(fixture, "capture.mjs");
  await writeFile(
    script,
    `import { writeFileSync } from "node:fs";
const args = process.argv.slice(3);
const paths = args.slice(args.indexOf("--grit-dir") + 2);
writeFileSync(process.argv[2], JSON.stringify(paths));
console.error(JSON.stringify({ paths: [...new Set(paths)], results: [] }));
`
  );
  const resource = makeGritRuleEvaluationResource({
    command: process.execPath,
    args: [script, capture],
    timeoutMs: 5_000,
  });
  return { script, capture, resource };
}

function withSubjectPathDialect<A, E>(
  evaluation: Effect.Effect<A, E, Layer.Success<typeof NodeServices.layer>>,
  dialect: Pick<Path.Path, "isAbsolute" | "sep" | "relative">,
  stat?: (fs: FileSystem.FileSystem, subject: string) => ReturnType<FileSystem.FileSystem["stat"]>
) {
  return Effect.gen(function* () {
    const nativePath = yield* Path.Path;
    const fs = yield* FileSystem.FileSystem;
    // Simulate Windows subjects while the scoped catalog uses the host filesystem and paths.
    return yield* evaluation.pipe(
      Effect.provideService(Path.Path, {
        ...nativePath,
        isAbsolute: dialect.isAbsolute,
        relative: dialect.relative,
        sep: dialect.sep,
      }),
      Effect.provideService(FileSystem.FileSystem, stat ? { ...fs, stat: (p) => stat(fs, p) } : fs)
    );
  }).pipe(Effect.provide(NodeServices.layer));
}

async function evaluationFailure<A>(
  effect: Effect.Effect<A, RuleEvaluationFailure>
): Promise<RuleEvaluationFailure> {
  const result = await Effect.runPromise(Effect.result(effect));
  if (result._tag === "Success") {
    throw new Error("Expected rule evaluation to fail");
  }
  return result.failure;
}

async function observeCatalogs(beforeAllocation: Effect.Effect<void> = Effect.void) {
  const roots: string[] = [];
  const ready = await Effect.runPromise(Deferred.make<string>());

  function observe<A, E>(
    evaluation: Effect.Effect<A, E, Layer.Success<typeof NodeServices.layer>>,
    directory?: string
  ) {
    return Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      return yield* evaluation.pipe(
        Effect.provideService(FileSystem.FileSystem, {
          ...fs,
          makeTempDirectoryScoped: (options) =>
            beforeAllocation.pipe(
              Effect.andThen(fs.makeTempDirectoryScoped({ ...options, directory })),
              Effect.tap((root) =>
                Effect.sync(() => {
                  roots.push(root);
                }).pipe(Effect.andThen(Deferred.succeed(ready, root)))
              )
            ),
        })
      );
    }).pipe(Effect.provide(NodeServices.layer));
  }

  return { roots, ready, observe };
}

async function expectCatalogsRemoved(roots: readonly string[], expected: number): Promise<void> {
  expect(roots).toHaveLength(expected);
  for (const root of roots) {
    try {
      await lstat(root);
    } catch (cause) {
      if (isErrnoException(cause) && cause.code === "ENOENT") continue;
      throw cause;
    }
    throw new Error(`Temporary Grit catalog remained: ${root}`);
  }
}

async function waitForPid(pidPath: string): Promise<number> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    try {
      const pid = Number(await readFile(pidPath, "utf8"));
      if (Number.isSafeInteger(pid) && pid > 0) return pid;
    } catch {
      // The native fixture has not started yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Rule-evaluation provider did not start its native process");
}

function processIsReachable(pid: number): boolean {
  return signalTargetIsReachable(pid);
}

async function waitForProcessExit(pid: number): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (processIsReachable(pid)) {
    if (Date.now() >= deadline) {
      throw new Error(`Native process ${pid} remained reachable after interruption`);
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function signalTargetIsReachable(target: number): boolean {
  try {
    process.kill(target, 0);
    return true;
  } catch (cause) {
    if (isErrnoException(cause) && cause.code === "ESRCH") return false;
    throw cause;
  }
}

function isErrnoException(cause: unknown): cause is NodeJS.ErrnoException {
  return typeof cause === "object" && cause !== null && "code" in cause;
}
