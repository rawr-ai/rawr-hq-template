import assert from "node:assert/strict";
import { createElysiaHarness } from "../../elysia/index";
import { config, input } from "./elysia-mount";

async function exercise() {
  let port = 0;
  const mount = (label: string) =>
    createElysiaHarness({
      ...config(port),
      onListening(url) {
        if (port === 0) port = Number(url.port);
        assert.equal(Number(url.port), port);
      },
    }).mount(
      input({
        kind: "server/internal",
        routeBase: "/internal",
        routes: async () => [],
        matches: async () => false,
        handle: async () => ({ matched: true, response: new Response(label) }),
      })
    );
  const read = async () => {
    const result = await fetch(`http://127.0.0.1:${port}/internal`, {
      headers: { Connection: "close" },
    });
    assert.equal(result.status, 200);
    return result.text();
  };

  process.on("beforeExit", () => {});
  const original = process.rawListeners("beforeExit");
  for (const label of ["first", "next"]) {
    const owner = await mount(label);
    try {
      assert.equal(await read(), label);
      await assert.rejects(mount("contender"), { code: "EADDRINUSE" });
      assert.equal(await read(), label);
    } finally {
      await owner.stop();
    }
    assert.deepEqual(process.rawListeners("beforeExit"), original);
  }
}

// Bun's hot watcher stays alive after the HTTP listener has stopped.
try {
  await exercise();
  console.log("released");
  process.exit(0);
} catch (error) {
  console.error(error);
  process.exit(1);
}
