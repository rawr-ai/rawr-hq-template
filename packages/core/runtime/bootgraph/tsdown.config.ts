import { defineConfig } from "tsdown";

export default defineConfig({
  entry: "src/index.ts",
  outDir: "dist",
  format: "esm",
  platform: "neutral",
  target: "es2022",
  fixedExtension: false,
  dts: {
    tsc: { build: true },
    resolver: "tsc",
  },
  deps: {
    neverBundle: true,
    dts: {
      neverBundle: [/^\.\.\/\.\.\/compiler\/src(?:\/|$)/, /^(?![A-Za-z]:)[^./\\\0]/],
    },
    onlyImport: [
      "@orpc/contract",
      "@orpc/server",
      "@standard-schema/spec",
      "effect",
      "node:crypto",
      "typebox",
    ],
  },
});
