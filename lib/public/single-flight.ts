// Coalesce simultaneous reads only. Nothing survives a settled read, including errors.
// This is an instance-local optimisation, not a distributed cache.
export function singleFlight<T>(read: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | undefined;
  return () => {
    if (!pending) {
      pending = Promise.resolve().then(read).finally(() => { pending = undefined; });
    }
    return pending;
  };
}
