import { execFileSync } from "node:child_process";
import { access, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { buildRemoteCliCommand } from "../../src/service/modules/providers/model/policy/remote-ssh";
import {
  createOwnedFixtureRoot,
  disposeOwnedFixtureRoot,
  type OwnedFixtureRoot,
} from "../support/service/owned-fixture-root";

const PIN = `sp1_${"0".repeat(64)}`;

/** Stands in for the remote `habitat` on PATH and echoes each received argument NUL-terminated. */
const FIXTURE_HABITAT = "#!/bin/sh\nfor arg do printf '%s\\0' \"$arg\"; done\n";

describe("remote Habitat command string through a real POSIX shell", () => {
  let fixtureRoot: OwnedFixtureRoot | undefined;

  afterEach(async () => {
    if (fixtureRoot !== undefined) await disposeOwnedFixtureRoot(fixtureRoot);
    fixtureRoot = undefined;
  });

  it("delivers every workspace, home, and pin value as one literal argument", async () => {
    fixtureRoot = await createOwnedFixtureRoot();
    const root = fixtureRoot.path;
    await writeFile(path.join(root, "habitat"), FIXTURE_HABITAT, { mode: 0o755 });
    const sentinel = path.join(root, "expanded");
    const workspace = `/Users/Jane's Box/rawr $HOME $(touch ${sentinel}) \`touch ${sentinel}\``;
    const codexHome = "/srv/a b/.codex;touch x&&echo *?[a]~!";
    const claudeHome = "/srv/'quoted'/\"double\"/.claude";

    const command = buildRemoteCliCommand({
      subcommand: "sync",
      contentWorkspace: workspace,
      repositoryIdentity: "github.com/rawr-ai/rawr-hq",
      expectedSelectionPin: PIN,
      targets: [
        { provider: "claude", home: claudeHome },
        { provider: "codex", home: codexHome },
      ],
      dryRun: true,
    });
    expect(command.startsWith("habitat ")).toBe(true);
    const output = execFileSync("/bin/sh", ["-c", command], {
      cwd: root,
      env: { PATH: `${root}:/usr/bin:/bin`, HOME: root },
      encoding: "utf8",
    });

    expect(output.split("\0").slice(0, -1)).toEqual([
      "agent",
      "plugins",
      "sync",
      "--channel",
      "current-main",
      "--content-workspace",
      workspace,
      "--repository-identity",
      "github.com/rawr-ai/rawr-hq",
      "--selection-pin",
      PIN,
      "--json",
      "--ssh-sync-stdin-v1",
      "--dry-run",
      "--target",
      `claude=${claudeHome}`,
      "--target",
      `codex=${codexHome}`,
    ]);
    await expect(access(sentinel)).rejects.toThrow();
  });

  it("discovers a released-style env-shebang CLI and separate interpreter via executableSearchPath while preserving inherited PATH", async () => {
    fixtureRoot = await createOwnedFixtureRoot();
    const root = fixtureRoot.path;
    const sentinel = path.join(root, "path-expanded");
    const releasedDir = path.join(root, "released 'bin' $HOME");
    const runtimeDir = path.join(root, `runtime $(touch ${sentinel}) bin`);
    const inheritedDir = path.join(root, "inherited-bin");
    await mkdir(releasedDir, { recursive: true });
    await mkdir(runtimeDir, { recursive: true });
    await mkdir(inheritedDir, { recursive: true });

    await writeFile(
      path.join(runtimeDir, "fake-runtime"),
      '#!/bin/sh\nscript="$1"\nshift\nRUNTIME_USED=fake-runtime exec /bin/sh "$script" "$@"\n',
      { mode: 0o755 }
    );
    await writeFile(
      path.join(releasedDir, "habitat"),
      [
        "#!/usr/bin/env fake-runtime",
        "printf 'RUNTIME=%s\\0' \"$RUNTIME_USED\"",
        "printf 'ORDER=%s\\0' \"$(order-probe)\"",
        "printf 'INHERITED=%s\\0' \"$(inherited-tool)\"",
        "for arg do printf '%s\\0' \"$arg\"; done",
        "",
      ].join("\n"),
      { mode: 0o755 }
    );
    await writeFile(path.join(releasedDir, "order-probe"), "#!/bin/sh\nprintf 'first'\n", {
      mode: 0o755,
    });
    await writeFile(path.join(runtimeDir, "order-probe"), "#!/bin/sh\nprintf 'second'\n", {
      mode: 0o755,
    });
    await writeFile(path.join(inheritedDir, "order-probe"), "#!/bin/sh\nprintf 'inherited'\n", {
      mode: 0o755,
    });
    await writeFile(
      path.join(inheritedDir, "inherited-tool"),
      "#!/bin/sh\nprintf 'inherited-ok'\n",
      {
        mode: 0o755,
      }
    );

    const command = buildRemoteCliCommand({
      subcommand: "status",
      contentWorkspace: "/srv/rawr-hq",
      repositoryIdentity: "github.com/rawr-ai/rawr-hq",
      expectedSelectionPin: PIN,
      targets: [{ provider: "codex", home: "/Users/dev/.codex" }],
      executableSearchPath: [releasedDir, runtimeDir],
    });
    const inheritedPath = `${inheritedDir}:/usr/bin:/bin`;
    const output = execFileSync(
      "/bin/sh",
      ["-c", `${command}; printf 'OUTER_PATH=%s\\0' "$PATH"`],
      {
        cwd: root,
        env: { PATH: inheritedPath, HOME: root },
        encoding: "utf8",
      }
    );

    expect(output.split("\0").slice(0, -1)).toEqual([
      "RUNTIME=fake-runtime",
      "ORDER=first",
      "INHERITED=inherited-ok",
      "agent",
      "plugins",
      "status",
      "--channel",
      "current-main",
      "--content-workspace",
      "/srv/rawr-hq",
      "--repository-identity",
      "github.com/rawr-ai/rawr-hq",
      "--selection-pin",
      PIN,
      "--json",
      "--target",
      "codex=/Users/dev/.codex",
      `OUTER_PATH=${inheritedPath}`,
    ]);
    await expect(access(sentinel)).rejects.toThrow();
  });
});
