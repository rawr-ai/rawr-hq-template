import { packageMacMenu } from "@habitat-ai/sdk/runtime/harnesses/desktop";

const [id, main] = process.argv.slice(2);
await packageMacMenu({
  id,
  name: "Habitat Launcher Check",
  release: "1.0.0",
  output: "Habitat Launcher Check.app",
  web: "browser",
  entry: "source/entry.ts",
  main,
});
