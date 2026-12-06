import { execFileSync } from "node:child_process";
import { access, writeFile } from "node:fs/promises";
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
      "--dry-run",
      "--target",
      `claude=${claudeHome}`,
      "--target",
      `codex=${codexHome}`,
    ]);
    await expect(access(sentinel)).rejects.toThrow();
  });
});
