import { Type } from "typebox";
import { Check } from "typebox/value";
import ts from "typescript";

const project = Type.Object({
  name: Type.Literal("habitat"),
  root: Type.Literal("scripts/habitat"),
  targets: Type.Object({
    check: Type.Object({
      executor: Type.Literal("@habitat-ai/cli:verify-checks"),
      cache: Type.Literal(false),
    }),
  }),
});
const workspace = Type.Object({
  plugins: Type.Array(Type.Unknown()),
  targetDefaults: Type.Optional(
    Type.Object({
      check: Type.Optional(Type.Object({ dependsOn: Type.Optional(Type.Array(Type.Unknown())) })),
    })
  ),
});
const boundaries = Type.Object({
  plugin: Type.Literal("@nx/eslint/plugin"),
  options: Type.Object({ targetName: Type.Literal("check:boundaries") }),
});

function configuration(file: string, source: string | undefined): unknown {
  if (source === undefined) return;
  const parsed = ts.parseConfigFileTextToJson(file, source);
  return parsed.error ? undefined : parsed.config;
}

/** Recognize only these inputs. Nx still verifies the effective task graph. */
export function presetInputs(nxText: string, projectText: string | undefined) {
  const nx = configuration("nx.json", nxText);
  if (!Check(workspace, nx) || !nx.plugins.includes("@habitat-ai/cli/nx-plugin")) return;
  return {
    check: Check(project, configuration("scripts/habitat/project.json", projectText)),
    eslint:
      nx.plugins.some((plugin) => Check(boundaries, plugin)) &&
      nx.targetDefaults?.check?.dependsOn?.includes("check:boundaries"),
  };
}
