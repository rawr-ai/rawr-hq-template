export function writeJsonResult(value: unknown): Promise<void> {
  return writeResult(JSON.stringify(value, null, 2));
}

/** Await the native write callback so large Bun output is complete before finalization. */
export function writeResult(text: string): Promise<void> {
  return new Promise((resolve, reject) => {
    process.stdout.write(`${text}\n`, (error) => {
      if (error && !("code" in error && error.code === "EPIPE")) reject(error);
      else resolve();
    });
  });
}
