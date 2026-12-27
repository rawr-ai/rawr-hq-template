import assert from "node:assert/strict";
import { realpathSync, writeFileSync } from "node:fs";
import { setTimeout } from "node:timers/promises";

const [, , mode, , ...argv] = process.argv;
const id = argv[argv.indexOf("--tunnel-id") + 1];
const endpoint = new URL(argv[argv.indexOf("--mcp-server-url") + 1]);
assert.equal(realpathSync(process.env.HOME ?? ""), process.cwd());
assert.equal(process.env.TMPDIR, process.env.HOME);
assert.equal(process.env.HABITAT_PROXY_PRIVATE, undefined);
writeFileSync("scratch", "fixture");
process.stderr.write("private diagnostic");
process.on("SIGTERM", () => process.exit(mode === "bad-stop" ? 7 : 0));
process.stdin.on("end", () => process.exit(8)).resume();
if (mode === "exit") process.exit(0);
if (mode === "timeout") await setTimeout(30_000);
if (mode === "oversized") process.stdout.write("x".repeat(16_385));

const remote = new URL("http://127.0.0.1:32123/v1/mcp/" + id);
if (mode === "origin") remote.port = endpoint.port;
if (mode === "foreign") remote.hostname = "example.invalid";
if (mode === "userinfo") remote.password = "private";
if (mode === "query") remote.search = "?private";
if (mode === "fragment") remote.hash = "#private";
if (mode === "substitution") remote.pathname = "/v1/mcp/some-other-id";
if (mode === "zero") remote.port = "0";
const info = JSON.stringify(
  {
    tunnel_id: id,
    mcp_url: remote.href,
    mcp_transport: "tcp",
    note: "private payload }",
  },
  null,
  2
);
process.stdout.write(info.slice(0, -2));
await setTimeout(5);
process.stdout.write(info.slice(-2));
if (mode === "lost") await setTimeout(100).then(() => process.exit(0));
