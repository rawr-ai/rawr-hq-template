import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { classifyListeners } from "./fixtures/async-native/dev-server-listeners";

test("only listeners serving the selected endpoints establish readiness", () => {
  const ports = [43100, 43101, 43102, 43103];
  const expected = ports.map((port, i) => ({
    port,
    owned: true,
    address: i === 0 ? ("loopback" as const) : ("wildcard" as const),
  }));
  expect(
    classifyListeners(ports, [...expected, { port: ports[0], owned: false, address: "other" }])
      .complete
  ).toBe(true);
  for (const index of [1, 3]) {
    const partial = expected.filter((_, i) => i !== index);
    expect(classifyListeners(ports, partial).complete).toBe(false);
    for (const owned of [false, true]) {
      const shadow = { port: ports[index], address: "loopback" as const, owned };
      expect(classifyListeners(ports, [...expected, shadow])).toMatchObject({
        occupied: ports[index],
        complete: false,
      });
    }
  }
});

test("Inngest readiness belongs to the selected native child and failed launches retire", async ({
  signal,
}) => {
  const root = fileURLToPath(new URL("../../../../", import.meta.url));
  const fixture = fileURLToPath(
    new URL("./fixtures/async-native/startup-check.ts", import.meta.url)
  );
  await promisify(execFile)("bun", [fixture], { cwd: root, signal });
}, 90_000);
