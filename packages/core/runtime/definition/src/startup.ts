/** One pending start. Each owner reports failure before releasing what it owns. */
export interface StartupPort {
  readonly signal: AbortSignal | undefined;
  checkpoint(): void;
  failed(error?: unknown): void;
}
