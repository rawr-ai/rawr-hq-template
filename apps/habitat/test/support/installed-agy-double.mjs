// Executed only by the installed-package fixture. Unknown argv, including network probes, fail.
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const gemini = join(process.env.HOME, ".gemini");
if (process.cwd() !== gemini) throw new Error("agy did not start in its disposable .gemini");
const [group, operation, ...args] = process.argv.slice(2);
const inventory = join(gemini, "inventory.json");
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const write = (file, body) => writeFileSync(file, JSON.stringify(body));
if (group === "--version") {
  console.log("1.5.20");
} else if (group === "plugin" && operation === "list" && args.join(" ") === "--json") {
  console.log(JSON.stringify(existsSync(inventory) ? read(inventory) : []));
} else if (
  group === "plugin" &&
  operation === "validate" &&
  args.slice(1).join(" ") === "--strict --json"
) {
  const { name } = read(join(args[0], "plugin.json"));
  console.log(JSON.stringify({ dir: args[0], manifest: "plugin.json", name, findings: [] }));
} else if (group === "plugin" && operation === "install" && args.length === 1) {
  const { name, version } = read(join(args[0], "plugin.json"));
  const path = join(gemini, "config/plugins", name);
  mkdirSync(dirname(path), { recursive: true });
  cpSync(args[0], path, { recursive: true, force: false, errorOnExist: true });
  write(inventory, [{ name, version, enabled: true, source: "antigravity", path }]);
} else if (
  group === "mcp" &&
  operation === "add" &&
  args.length === 4 &&
  args[0] === "--type" &&
  args[1] === "http"
) {
  const config = join(gemini, "config/mcp_config.json");
  const doc = read(config);
  doc.mcpServers[args[2]] = { disabled: false, serverUrl: args[3] };
  write(config, doc);
} else {
  throw new Error(`Unexpected agy invocation: ${process.argv.slice(2).join(" ")}`);
}
