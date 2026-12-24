import { spawn } from "node:child_process";
import { lstat, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { constants, tmpdir } from "node:os";
import path from "node:path";

const confirmationDirectory = "HABITAT_WORKSPACE_CHECK_DIR";

export function isWorkspaceCheck(): boolean {
  return Boolean(process.env[confirmationDirectory]);
}

export async function confirmWorkspaceCheck(owners: number): Promise<void> {
  const directory = process.env[confirmationDirectory];
  if (directory) {
    await writeFile(path.join(directory, "success"), String(owners), { flag: "wx", mode: 0o600 });
  }
}

async function runNx(args: readonly string[], directory?: string): Promise<number> {
  const env = { ...process.env };
  delete env[confirmationDirectory];
  if (directory) {
    env[confirmationDirectory] = directory;
    // Keep repair guidance inline in hooks and other non-interactive runs.
    if (!process.stdout.isTTY) env.NX_DEFAULT_OUTPUT_STYLE ??= "static-failures-only";
  }

  const child = spawn(path.resolve("node_modules/.bin/nx"), ["run-many", "-t", ...args], {
    stdio: "inherit",
    env,
  });
  let interrupted: number | undefined;
  function interrupt() {
    interrupted = 130;
    child.kill("SIGINT");
  }
  function terminate() {
    interrupted = 143;
    child.kill("SIGTERM");
  }
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", terminate);
  try {
    return await new Promise<number>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code, signal) => {
        resolve(interrupted ?? code ?? (signal ? 128 + constants.signals[signal] : 1));
      });
    });
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", terminate);
  }
}

export async function runWorkspaceCheck(
  argv: readonly string[] = process.argv.slice(2)
): Promise<number> {
  const ci = argv[0] === "--ci";
  const args = ci ? argv.slice(1) : argv;
  const command = [ci ? "build,check,test" : "check", ...args];
  if (args.length === 1 && (args[0] === "--graph=stdout" || args[0] === "--help")) {
    return runNx(command);
  }

  const directory = await mkdtemp(path.join(tmpdir(), "habitat-check-"));
  try {
    const code = await runNx(command, directory);
    if (code !== 0) return code;

    // Nx can collapse successful task logs. Report coverage once, after every task succeeds.
    const file = path.join(directory, "success");
    const confirmation = await lstat(file).catch(() => undefined);
    const count = confirmation?.isFile() ? await readFile(file, "utf8") : "";
    if (!/^(0|[1-9]\d*)$/u.test(count)) {
      console.error(
        "Habitat did not receive workspace verification. Restore the uncached check target in scripts/habitat/project.json and run bun run check again."
      );
      return 1;
    }
    console.log(
      `Habitat verified the check graph for ${count} reviewed owner${count === "1" ? "" : "s"}.`
    );
    return 0;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
