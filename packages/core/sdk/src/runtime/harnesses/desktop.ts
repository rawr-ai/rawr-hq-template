import { randomUUID } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Entrypoint } from "../../../../runtime/definition/src/app";
import { appKitConnection } from "../../../../runtime/harnesses/desktop/connection";
import { createMenuDriver } from "../../../../runtime/harnesses/desktop/index";
import {
  browserOrigin,
  documentFingerprint,
  fingerprint,
  reserve,
  resolveDestination,
  type VerifyBrowser,
  verifyDestination,
} from "../../../../runtime/harnesses/desktop/publication";
import { observeWebRoot } from "../../../../runtime/harnesses/elysia/index";
import { selectMacMenu } from "../../app/menubar";
import { prepareApp, type StartAppOptions, type StartedProcess } from "../../app/start-app";

export { type MacMenuPackage, packageMacMenu } from "./mac-package";

/** Location of the selected installed helper's Resources, including after a bundle move. */
export function macMenuResources(): URL {
  return pathToFileURL(join(dirname(realpathSync.native(process.execPath)), "../Resources") + "/");
}

function installation(
  { topology, options }: ReturnType<typeof selectMacMenu>,
  plan: ReturnType<typeof prepareApp>["plan"],
  endpoint: ReturnType<typeof observeWebRoot>["endpoint"]
) {
  const { id, release } = JSON.parse(
    readFileSync(new URL("habitat-menu.json", macMenuResources()), "utf8")
  );
  if (
    typeof id !== "string" ||
    !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(id) ||
    id.length > 180 ||
    typeof release !== "string" ||
    !/^\d+\.\d+\.\d+$/.test(release) ||
    release.length > 80
  )
    throw new TypeError("Invalid Mac application metadata.");
  // The topology already orders the original roles and exact plugin occurrences.
  // Distinguish the web driver and its shared surfaces without executing a projection.
  const providers = plan.providerSelections.map(({ selectionId }) => selectionId);
  const services = plan.serviceBindings.map(({ bindingId }) => bindingId);
  const bindings = options.integrations
    .map(({ surface, harness }) => JSON.stringify([surface, harness.id]))
    .sort();
  return {
    directory: join(tmpdir(), "habitat-menu." + id),
    artifact: fingerprint(
      JSON.stringify([id, release, topology, providers, services, bindings, endpoint])
    ),
  };
}

/**
 * Run once from the bundled helper. The shell owns the private pipes. Verification
 * runs on initial publication and on every read-only address check.
 */
export async function runMacMenu(
  entry: Entrypoint,
  options: StartAppOptions,
  verify?: VerifyBrowser
): Promise<void> {
  if (process.platform !== "darwin" || process.arch !== "arm64")
    throw new TypeError("The Mac menu requires Apple silicon macOS.");
  const [command, expectedOwner, expectedOrigin, ...extra] = process.argv.slice(2);
  const owner = randomUUID();
  const channel = appKitConnection(owner, options.signal);
  const { signal } = channel.binding;
  let reservation: ReturnType<typeof reserve>;
  let host: StartedProcess | undefined;
  try {
    const probe = command === "resolve";
    if (
      probe
        ? !expectedOwner || !expectedOrigin || extra.length
        : command !== "launch" || expectedOwner !== undefined
    )
      throw new TypeError("Start this program from its Mac app.");
    signal.throwIfAborted();
    const launch = selectMacMenu(entry, options, createMenuDriver(channel.binding));
    const [web, other] = launch.options.integrations.filter(({ surface }) => surface === "web/app");
    if (!web || other) throw new TypeError("Select one web listener for the Mac menu.");
    let root: { origin: string; document: string } | undefined;
    const { driver, endpoint } = observeWebRoot(web.harness, async (url, document) => {
      root = {
        origin: browserOrigin(url),
        document: await documentFingerprint(document),
      };
    });
    // A single web listener may also serve internal RPC. Keep the same
    // descriptor in every registration for this launch alone.
    const integrations = launch.options.integrations.map((row) =>
      row.harness === web.harness &&
      (row.surface === "web/app" || row.surface === "server/internal")
        ? { ...row, harness: driver }
        : row
    );
    // Borrowers must pass the same cold checks as the owner, including
    // shared descriptor identity. They never acquire providers or mount.
    const prepared = prepareApp(launch.entry, { ...launch.options, integrations, signal });
    const { directory, artifact } = installation(launch, prepared.plan, endpoint);
    if (!probe) reservation = reserve(directory);
    if (!reservation) {
      const result = await resolveDestination(
        directory,
        artifact,
        signal,
        probe ? { owner: expectedOwner, origin: expectedOrigin } : undefined,
        verify
      );
      signal.throwIfAborted();
      if (typeof result === "string") await channel.send({ kind: "refused", code: result });
      else await channel.send({ kind: probe ? "verified" : "borrowed", ...result });
      return;
    }

    host = await prepared.start();
    signal.throwIfAborted();
    if (!root || (await host.health("readiness")).status !== "passing")
      throw new Error("The installed web process is not ready.");
    const current = { owner, artifact, ...root };
    await verifyDestination(current, signal, verify);
    signal.throwIfAborted();
    reservation.publish(current);
    await channel.send({ kind: "owned", owner, origin: current.origin });
    await channel.ended;
  } catch {
    await channel.send({ kind: "refused", code: reservation ? "startup" : "unavailable" });
  } finally {
    try {
      try {
        reservation?.withdraw();
      } finally {
        // The web driver may drain first. Invalidate AppKit now, then let
        // the menu's native stop join this same detachment in either order.
        if (host) await Promise.all([channel.binding.detach(), host.stop()]);
      }
    } finally {
      reservation?.release();
      channel.dispose();
    }
  }
}
