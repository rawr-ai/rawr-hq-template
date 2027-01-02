import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freePort } from "./async-native/dev-server.js";
import { prepareWeb, run } from "./web-setup.js";

const root = await realpath(await mkdtemp(join(tmpdir(), "habitat-web-native-")));
try {
  await prepareWeb(root, "web-native");
  const receipts = [];
  for (const variant of ["unsplit", "split-minified"]) {
    await run(
      "bun",
      [
        "build",
        "./source/entry.ts",
        "--target=bun",
        "--format=esm",
        "--packages=external",
        `--outdir=${variant}`,
        ...(variant === "split-minified" ? ["--splitting", "--minify"] : []),
      ],
      root
    );
  }
  await run(
    "bun",
    ["build", "./source/web-rpc.ts", "--target=bun", "--packages=external", "--outdir=shared"],
    root
  );
  const browser = join(root, "shared/browser");
  await mkdir(join(browser, "assets"), { recursive: true });
  await writeFile(join(browser, "index.html"), "<!doctype html><title>Board</title>");
  // Run the built entries without their sources.
  await rename(join(root, "source"), join(root, "unavailable-source"));
  for (const variant of ["unsplit", "split-minified"]) {
    const stdout = await run("bun", ["entry.js"], join(root, variant), {
      ...process.env,
      HABITAT_WEB_PORT: String(await freePort()),
    });
    const receipt = JSON.parse(stdout.trim().split("\n").at(-1)!);
    assert.equal(receipt.result, "PASS");
    receipts.push({ variant, ...receipt });
  }
  // Launch outside the deployment directory to catch cwd-relative lookups.
  const shared = await run("bun", ["shared/web-rpc.js"], root);
  const receipt = JSON.parse(shared.trim().split("\n").at(-1)!);
  assert.equal(receipt.result, "PASS");
  receipts.push(receipt);
  console.log(JSON.stringify({ result: "PASS", receipts }));
} finally {
  await rm(root, { recursive: true, force: true });
}
