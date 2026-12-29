/** Native stop can settle while a disconnected client's verifier is still cleaning up. */
export function createListenerLifetime() {
  const ending = new AbortController();
  const tasks = new Set<Promise<unknown>>();
  const end = () => ending.abort();

  function retain<T>(task: Promise<T>) {
    tasks.add(task);
    const settled = () => tasks.delete(task);
    void task.then(settled, settled);
    return task;
  }

  function admit<Permit, Result>(
    request: Request,
    check: (signal: AbortSignal) => Permit | Response | Promise<Permit | Response>,
    dispatch: (permit: Permit) => Result | Promise<Result>
  ) {
    const signal = AbortSignal.any([request.signal, ending.signal]);
    async function verify(): Promise<Response | Result> {
      if (signal.aborted) return new Response(null, { status: 503 });
      try {
        const result = await check(signal);
        if (signal.aborted) {
          if (result instanceof Response) await result.body?.cancel();
          return new Response(null, { status: 503 });
        }
        if (result instanceof Response) return result;
        // Hand off to compiled fetch or native upgrade in this same turn.
        return dispatch(result);
      } catch {
        return new Response(null, { status: signal.aborted ? 503 : 500 });
      }
    }
    return retain(verify());
  }

  async function stop(native: () => Promise<void>, disconnect?: () => void) {
    end();
    const stopped = Promise.resolve().then(native);
    try {
      disconnect?.();
    } finally {
      await stopped.finally(() => Promise.allSettled(tasks));
    }
  }

  return { signal: ending.signal, end, retain, admit, stop };
}
