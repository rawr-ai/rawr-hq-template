import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { prepareWeb, run } from "./web-setup.js";

// An explicit Mac target. Only the hidden AppKit trial may be opened. All launches
// share one identity, and the user sees neither a status item nor a browser.
assert(process.platform === "darwin" && process.arch === "arm64");
const id = "dev.habitat.trial.n1dwvkju.hostcheck";
const name = "Habitat Launcher Check.app";
const menuPreferences = join(homedir(), "Library/Preferences", id + ".plist");
const hadPreferences = existsSync(menuPreferences);
const macTemp = realpathSync(
  execFileSync("/usr/bin/getconf", ["DARWIN_USER_TEMP_DIR"], { encoding: "utf8" }).trim()
);
assert.match(macTemp, /^\/private\/var\/folders\/[^/]+\/[^/]+\/T$/);
const local = mkdtempSync(join(macTemp, "habitat-menu-"));
const trial = join(local, "trial");
const bundle = join(local, name);
const build = mkdtempSync(join(tmpdir(), "habitat-menu-build-"));
const host = resolve(import.meta.dirname, "../../../runtime/harnesses/test/macos/Trial.swift");
type Slot = "A" | "B";
const read = (name: string) => {
  const file = join(trial, name);
  return existsSync(file) ? readFileSync(file, "utf8").trim() : "";
};
function put(name: string, value: string) {
  const file = join(trial, name);
  writeFileSync(file + ".next", value);
  renameSync(file + ".next", file);
}
function command(exe: string, ...args: string[]) {
  return execFileSync(exe, args, {
    cwd: local,
    encoding: "utf8",
    timeout: 10000,
    maxBuffer: 8 * 1024 * 1024,
    env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", TMPDIR: macTemp, HOME: process.env.HOME },
  });
}
function children() {
  return command("/bin/ps", "-Aww", "-o", "pid=,comm=")
    .split("\n")
    .flatMap((row) => {
      const match = /^\s*(\d+)\s+(.+)$/.exec(row);
      if (!match) return [];
      const path = match[2].replace(/^\/var\//, "/private/var/");
      const prefix = join(bundle, "Contents/MacOS") + "/";
      return path === prefix + "Hosted" || path === prefix + "Launcher" ? [Number(match[1])] : [];
    });
}
async function until(check: () => boolean, what: string, delay = 30) {
  const end = Date.now() + 18000;
  while (!check()) {
    assert(
      Date.now() < end,
      JSON.stringify({ what, A: read("A.events"), B: read("B.events"), runtime: read("runtime") })
    );
    await wait(delay);
  }
}
const events = (slot: Slot) => read(slot + ".events").split("\n");
const event = (slot: Slot, message: string) =>
  until(() => events(slot).includes(message), slot + " " + message);
const runtime = () => read("runtime").split("\n");
const progress = (marker: string) => until(() => runtime().includes(marker), marker);
let sequence = 0;
function action(
  slot: Slot,
  name: "open" | "quit" | "retry" | "change" | "arm" | "confirm" | "consume"
) {
  put(slot + ".action", ++sequence + " " + name);
}
async function launch(slot: Slot) {
  put(slot + ".events", "");
  rmSync(join(trial, slot + ".action"), { force: true });
  command("/usr/bin/open", "-g", "-j", "-n", bundle, "--args", "--trial-slot", slot);
  await event(slot, "shell");
}
async function start(mode: string) {
  put("mode", mode);
  put("runtime", "");
  await launch("A");
}
const openFile = join(trial, "habitat-menu." + id, "open");
async function quit(slot: Slot) {
  action(slot, "quit");
  await event(slot, "terminated");
}
async function drained() {
  await until(() => children().length === 0, "native exit", 100);
  assert(!existsSync(openFile));
  assert.equal(runtime().at(-1), "released");
  assert.equal(
    runtime().filter((x) => x === "released").length,
    runtime().filter((x) => x === "acquired").length
  );
}
async function owned() {
  await event("A", "owned");
  assert(
    events("A").indexOf("mount") < events("A").indexOf("owned") && events("A").includes("mount")
  );
  assert(existsSync(openFile));
  const origin = read("address");
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  const page = await fetch(origin, { headers: { accept: "text/html" } });
  assert.equal(await page.text(), "<title>Local board</title>");
  return origin;
}

async function park(origin: string) {
  rmSync(join(trial, "finish"), { force: true });
  const response = await fetch(origin + "/rpc/park", { method: "POST" });
  assert.equal(response.status, 200);
  return response.text();
}
async function productControls() {
  // The product may choose to reveal its own controls rather than open a page.
  await start("shared");
  const origin = await owned();
  action("A", "consume");
  await event("A", "consume-ready");
  command("/usr/bin/open", "-g", bundle);
  await event("A", "consumed");
  assert(!events("A").includes("checking"));
  action("A", "arm");
  await event("A", "armed");

  // Keep real accepted work alive. No write may run until the owner releases.
  const accepted = park(origin);
  await progress("entered");
  put("hold-change", "yes");
  action("A", "change");
  await event("A", "draining");
  assert(!events("A").includes("changing"));
  put("finish", "yes");
  assert.match(await accepted, /complete/);
  await event("A", "changing");
  assert.deepEqual(runtime().slice(-2), ["finished", "released"]);
  await launch("B");
  await event("B", "reason-busy");
  await quit("B");
  assert.equal(runtime().filter((e) => e === "acquired").length, 1);

  // Restart fails after the change. A stale modal confirmation cannot become
  // a repair and an explicit retry must not perform the change again.
  put("mode", "fail");
  rmSync(join(trial, "hold-change"));
  await event("A", "applied");
  await event("A", "recoverable");
  action("A", "confirm");
  await event("A", "refused-change");
  put("mode", "shared");
  action("A", "retry");
  await until(() => events("A").filter((e) => e === "owned").length === 2, "restart");
  assert.equal(events("A").filter((e) => e === "applied").length, 1);
  await quit("A");
  await drained();

  // Quit during drain cancels a change that has not yet taken the reservation.
  await start("shared");
  const held = park(await owned());
  await progress("entered");
  action("A", "change");
  await event("A", "draining");
  action("A", "quit");
  await event("A", "quitting");
  put("finish", "yes");
  assert.match(await held, /complete/);
  await event("A", "terminated");
  assert(!events("A").includes("changing"));
  assert.deepEqual(runtime().slice(-2), ["finished", "released"]);
  await drained();

  // A startup refusal followed by an abnormal exit is not a repair permit.
  await start("fail-exit");
  await event("A", "reason-startup");
  await event("A", "reason-unavailable");
  action("A", "change");
  await event("A", "refused-change");
  assert(!events("A").includes("recoverable"));
  await quit("A");
  await drained();

  // A fresh repair after reserved startup failure may apply once. A simultaneous
  // Quit waits for an accepted change and suppresses the requested restart.
  await start("fail");
  await event("A", "recoverable");
  put("hold-change", "yes");
  put("mode", "shared");
  action("A", "change");
  await event("A", "changing");
  action("A", "quit");
  await event("A", "quitting");
  assert(!events("A").includes("terminated"));
  rmSync(join(trial, "hold-change"));
  await event("A", "terminated");
  assert(events("A").includes("applied"));
  assert(!events("A").includes("owned"));
  assert.equal(runtime().filter((e) => e === "acquired").length, 1);
  await drained();
}

async function exercise() {
  await start("malformed");
  await event("A", "reason-unavailable");
  await quit("A");
  assert(!read("A.events").includes("private"));
  assert.equal(read("runtime"), "");

  await start("shared");
  const origin = await owned();
  assert.deepEqual(runtime(), ["acquired", "listening", "rpc", "checked"]);
  const owner = Number(read("pid"));
  assert(children().includes(owner));
  command("/usr/bin/open", "-g", bundle);
  await event("A", "reopen");
  await event("A", "opened " + origin);
  const beforeRefusal = runtime();
  // Same ID, release and bytes, but an incompatible deployment choice.
  for (const mode of [
    "other-instance",
    "other-driver",
    "other-port",
    "other-base",
    "other-provider",
  ]) {
    put("mode", mode);
    await launch("B");
    await event("B", "reason-incompatible");
    assert(!events("B").includes("recoverable"));
    await quit("B");
  }
  // Two distinct descriptors with the same ID cannot share one listener,
  // even when their binding IDs and deployment fingerprints are identical.
  put("mode", "conflict");
  await launch("B");
  await event("B", "reason-unavailable");
  assert(!events("B").includes("recoverable"));
  await quit("B");
  assert(children().includes(owner));
  assert.deepEqual(runtime(), beforeRefusal);
  put("mode", "shared");
  await launch("B");
  await event("B", "borrowed");
  action("B", "open");
  await event("B", "opened " + origin);
  action("B", "change");
  await event("B", "refused-change");
  assert(!events("B").includes("applied"));
  await quit("B");
  assert(children().includes(owner));
  assert.equal(runtime().filter((event) => event === "acquired").length, 1);

  // Verify the current page, even if an earlier check succeeded on this port.
  put("mode", "deny");
  action("A", "open");
  await event("A", "reason-stale");
  await event("A", "retry-ready");
  assert.equal(events("A").filter((e) => e.startsWith("opened ")).length, 1);
  put("mode", "shared");
  action("A", "retry");
  await event("A", "refreshed");
  assert.equal(Number(read("pid")), owner);

  await launch("B");
  await event("B", "borrowed");
  const parked = park(origin);
  await progress("entered");
  action("A", "quit");
  await until(() => !existsSync(openFile), "withdraw before drain");
  assert(!runtime().includes("released"));
  put("finish", "yes");
  assert.match(await parked, /complete/);
  await event("A", "terminated");
  assert.deepEqual(runtime().slice(-2), ["finished", "released"]);
  action("B", "open");
  await event("B", "reason-stale");
  assert(!events("B").some((e) => e.startsWith("opened ")));
  await quit("B");
  await drained();
  await assert.rejects(fetch(origin, { keepalive: false }));

  await start("fail");
  await event("A", "recoverable");
  assert(!existsSync(openFile));
  assert(!events("A").includes("owned"));
  assert.equal(runtime().at(-1), "released");
  put("mode", "web");
  action("A", "retry");
  const web = await owned();
  assert.equal((await fetch(web + "/rpc/read", { method: "POST" })).status, 404);
  await quit("A");
  await drained();

  await start("hold");
  await progress("held");
  assert(events("A").includes("mount"));
  assert(!existsSync(openFile));
  action("A", "open");
  await event("A", "disabled");
  await launch("B");
  await event("B", "reason-busy");
  await quit("B");
  await quit("A");
  await drained();
  assert.deepEqual(runtime().slice(-2), ["cancelled", "released"]);
  assert(!events("A").includes("owned"));

  await start("shared");
  await owned();
  put("mode", "hold");
  action("A", "open");
  await progress("held");
  await quit("A");
  await drained();
  assert(!events("A").some((e) => e.startsWith("opened ")));
  assert.deepEqual(runtime().slice(-2), ["cancelled", "released"]);

  // Withdrawal must invalidate a queued success before the web listener drains,
  // even if it is the first native host in stop order.
  await start("shared");
  const accepted = park(await owned());
  await progress("entered");
  put("mode", "late");
  action("A", "open");
  await progress("sent");
  const pid = Number(read("pid"));
  assert(children().includes(pid));
  process.kill(pid, "SIGTERM");
  await event("A", "withdrawn");
  assert(!existsSync(openFile));
  assert(!runtime().includes("finished"));
  assert(children().includes(pid));
  process.kill(pid, "SIGTERM");
  put("exit", "yes");
  put("finish", "yes");
  assert.match(await accepted, /complete/);
  await event("A", "released");
  await quit("A");
  await drained();
  assert(!events("A").some((e) => e.startsWith("opened ")));
  assert.deepEqual(runtime().slice(-2), ["finished", "released"]);
}

try {
  await prepareWeb(build, "mac-menu");
  mkdirSync(join(build, "browser"));
  mkdirSync(trial, { mode: 0o700 });
  writeFileSync(join(build, "browser/index.html"), "<title>Board</title>");
  // Build and verify the guide's stock launcher. Only the hidden trial moves
  // to the internal volume and runs. The stock app is never opened.
  const example = join(build, "source/example");
  mkdirSync(join(example, "browser"));
  writeFileSync(join(example, "browser/index.html"), "<title>Board</title>");
  await run("bun", ["package.ts"], example);
  assert(existsSync(join(example, "Board.app/Contents/MacOS/Launcher")));
  await run("bun", ["source/package.ts", id, host], build);
  const stage = join(local, "stage.app");
  command("/usr/bin/ditto", join(build, name), stage);
  renameSync(stage, bundle);
  command("/usr/bin/codesign", "--verify", "--deep", "--strict", bundle);
  // The checkout, installer and original browser build cannot help the moved app.
  rmSync(build, { recursive: true });
  await exercise();
  await productControls();
  console.log(
    JSON.stringify({
      result: "PASS",
      proof: "packed Mac menu, shared and web-only, recovery, current address and native drain",
    })
  );
} finally {
  if (children().length) {
    for (const slot of ["A", "B"] as const) action(slot, "quit");
    await until(() => children().length === 0, "cleanup", 150);
  }
  if (existsSync(bundle))
    command(
      "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister",
      "-u",
      bundle
    );
  if (!hadPreferences && existsSync(menuPreferences)) {
    command("/usr/bin/defaults", "delete", id);
    // Some macOS versions leave an empty domain on disk after defaults delete.
    if (existsSync(menuPreferences)) {
      const remaining = command("/usr/bin/plutil", "-convert", "json", "-o", "-", menuPreferences);
      assert.deepEqual(JSON.parse(remaining), {});
      rmSync(menuPreferences, { force: true });
    }
  }
  rmSync(local, { recursive: true, force: true });
  rmSync(build, { recursive: true, force: true });
}
