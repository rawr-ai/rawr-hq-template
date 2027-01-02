import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMenuDriver } from "../desktop/index";
import {
  browserOrigin,
  fingerprint,
  reserve,
  resolveDestination,
  verifyDestination,
} from "../desktop/publication";

function deferred() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

function fixture() {
  const events: string[] = [];
  const cancellation = new AbortController();
  const stage = deferred();
  const release = deferred();
  const driver = createMenuDriver({
    signal: cancellation.signal,
    async attach() {
      events.push("attach");
      await stage.wait;
    },
    async detach() {
      events.push("detach");
      await release.wait;
      events.push("detached");
    },
  });
  const input: Parameters<typeof driver.mount>[0] = {
    launchIdentity: {
      app: "notes",
      process: "editor",
      entrypoint: "installed",
      deployment: "local",
      source: "test",
    },
    roles: ["web", "desktop"],
    mountReadyPayloads: [
      {
        kind: "runtime.mount-ready-surface",
        surfacePlanId: "menu",
        pluginOwnerId: "desktop.menubar.open",
        role: "desktop",
        surface: "desktop/menubar",
        capability: "open",
        harnessId: driver.id,
        serviceBindings: [],
        payload: { kind: "desktop/menubar", action: "open" },
        payloadSchemas: [],
        findings: [],
        observations: [],
      },
    ],
    processAccess: {
      appId: "notes",
      processId: "editor",
      entrypointId: "installed",
      profileId: "local",
      roles: ["web", "desktop"],
      resource() {
        throw new Error("Unexpected lookup");
      },
      optionalResource() {
        throw new Error("Unexpected lookup");
      },
    },
    requiredResources: { ready: true, resources: [] },
    reports: { report() {} },
  };
  return { driver, input, events, cancellation, stage, release };
}

test("missing readiness and missing model refuse before native work", async () => {
  const { driver, input, events } = fixture();
  await expect(
    driver.mount({ ...input, requiredResources: { ready: false, resources: [] } })
  ).rejects.toThrow();
  await expect(driver.mount({ ...input, mountReadyPayloads: [] })).rejects.toThrow();
  await expect(
    driver.mount({
      ...input,
      mountReadyPayloads: [...input.mountReadyPayloads, ...input.mountReadyPayloads],
    })
  ).rejects.toThrow();
  expect(events).toEqual([]);
});

test("a cancelled mount waits for late native attachment and detachment", async () => {
  const { driver, input, events, cancellation, stage, release } = fixture();
  const mounting = driver.mount(input);
  cancellation.abort();
  stage.open();
  const settled = mounting.finally(() => events.push("settled"));
  await Bun.sleep(0);
  expect(events).toEqual(["attach", "detach"]);
  release.open();
  await expect(settled).rejects.toThrow("The Mac launcher could not attach the menu.");
  expect(events).toEqual(["attach", "detach", "detached", "settled"]);
});

test("health tracks the connection and native stop is shared", async () => {
  const { driver, input, events, cancellation, stage, release } = fixture();
  stage.open();
  const host = await driver.mount(input);
  expect(await host.readiness?.()).toMatchObject({
    launchIdentity: input.launchIdentity,
    status: "passing",
  });
  cancellation.abort("private application state");
  const report = await host.liveness?.();
  expect(report?.status).toBe("failing");
  expect(JSON.stringify(report)).not.toContain("private");
  const first = host.stop();
  expect(host.stop()).toBe(first);
  release.open();
  await first;
  expect(events).toEqual(["attach", "detach", "detached"]);
});

test("Open accepts only the expected loopback root, without redirects or a replaced document", async () => {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    id: null,
    fetch: () => new Response("wrong", { headers: { "Content-Type": "text/html" } }),
  });
  try {
    const current = {
      owner: randomUUID(),
      origin: server.url.origin,
      artifact: "app",
      document: fingerprint("right"),
    };
    const signal = new AbortController().signal;
    await expect(verifyDestination(current, signal)).rejects.toThrow("changed");
    await expect(
      verifyDestination({ ...current, origin: current.origin + "/extra" }, signal)
    ).rejects.toThrow();
    expect(() => browserOrigin(new URL("https://127.0.0.1:5151"))).toThrow();
    expect(() => browserOrigin(new URL("http://localhost:5151"))).toThrow();
    server.reload({ fetch: () => Response.redirect(server.url.href, 302) });
    await expect(verifyDestination(current, signal)).rejects.toThrow();
  } finally {
    await server.stop(true);
  }
});

test.skipIf(process.platform !== "darwin")(
  "only a live, compatible publication licenses a read-only Open",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "habitat-menu-check-"));
    const entry = join(dir, "open");
    const owner = reserve(dir)!;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      id: null,
      fetch: () => new Response("app", { headers: { "Content-Type": "text/html" } }),
    });
    const value = {
      owner: randomUUID(),
      origin: server.url.origin,
      artifact: "one",
      document: fingerprint("app"),
    };
    const target = { owner: value.owner, origin: value.origin };
    const signal = new AbortController().signal;
    const check = () => resolveDestination(dir, "one", signal, target);
    try {
      expect(reserve(dir)).toBeUndefined();
      expect(await check()).toBe("stale");
      owner.publish(value);
      expect(await check()).toEqual(target);
      expect(await resolveDestination(dir, "other", signal)).toBe("incompatible");
      expect(await resolveDestination(dir, "one", signal, { ...target, owner: randomUUID() })).toBe(
        "stale"
      );
      const bytes = await readFile(entry);
      const result = await resolveDestination(dir, "one", signal, target, async () =>
        owner.withdraw()
      );
      expect(result).toBe("stale");
      expect(() => owner.publish(value)).toThrow();
      await writeFile(entry, bytes);
      expect(await check()).toBe("stale");
      expect(reserve(dir)).toBeUndefined();
    } finally {
      owner.release();
      await server.stop(true);
      await rm(dir, { recursive: true });
    }
  }
);
