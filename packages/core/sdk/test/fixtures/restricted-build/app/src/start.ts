import { defineEntrypoint, type Entrypoint, startApp } from "@habitat-ai/sdk/app";
import { deriveRuntimeArtifacts } from "@habitat-ai/sdk/runtime/derivation";
import { createLocalHarness } from "@habitat-ai/sdk/runtime/harnesses/local";
import { processes } from "../runtime/processes.js";
import { result } from "./report.js";

function plan(entrypoint: Entrypoint) {
  const { graph, portableArtifact } = deriveRuntimeArtifacts({
    entrypoint,
    profileId: entrypoint.profile.id,
  });
  return { graph, portableArtifact };
}

export async function start(entrypoint: Entrypoint) {
  // These two modes exercise the built fixture. Neither grants access to data.
  if (process.argv[2] === "plan") {
    console.log(JSON.stringify(plan(entrypoint)));
    return;
  }
  if (process.argv[2] === "opposite") {
    const other = entrypoint.process === processes.peer ? processes.writer : processes.peer;
    entrypoint = defineEntrypoint({
      ...entrypoint,
      process: other,
      identity: { ...entrypoint.identity, process: other.id },
    });
  }
  const started = await startApp(entrypoint, {
    sources: { appRoot: import.meta.dirname },
    integrations: [{ surface: "server/local", harness: createLocalHarness({ id: "local" }) }],
    finalization: { policy: "waitForNativeStop", deadlineMs: 5000 },
  });
  try {
    console.log(await result.promise);
  } finally {
    await started.stop();
  }
}
