import type { StartupPort } from "../../../runtime/definition/src/startup";

class StartAppAbort extends Error {
  readonly name = "AbortError";
  readonly code = "HABITAT_START_ABORTED";

  constructor(readonly additionalFailure: boolean) {
    super("Habitat startup was cancelled before activation.");
  }
}

export type { StartAppAbort };

/** Distinguish an owner cancellation from a provider's own AbortError. */
export function isStartAppAbort(error: unknown): error is StartAppAbort {
  return error instanceof StartAppAbort;
}

const cancelled = Symbol("startup cancelled");

/** Order cancellation and failure before rollback. Never retain the owner's reason. */
export class PendingStartup implements StartupPort {
  private additionalFailure = false;

  signal: AbortSignal | undefined;

  constructor(owner: AbortSignal | undefined) {
    // Another listener on the shared owner signal may stop event propagation.
    this.signal = owner && AbortSignal.any([owner]);
  }

  checkpoint(): void {
    if (this.signal?.aborted) throw cancelled;
  }

  failed(error?: unknown): void {
    if (error === cancelled) return;
    if (this.signal?.aborted) this.additionalFailure = true;
    else this.signal = undefined;
  }

  commit(): void {
    this.checkpoint();
    this.signal = undefined;
  }

  outcome(error: unknown): unknown {
    if (!this.signal?.aborted) return error;
    return new StartAppAbort(this.additionalFailure || error !== cancelled);
  }
}
