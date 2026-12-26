// Browser-only, in-flight sharing of anonymous GETs. No settled response cache.
// A consumer cancels its own subscription; the network aborts when none remain.
const pending = new Map<string, { controller: AbortController; response: Promise<Response>; users: number }>();
export function publicFetch(url: string, signal?: AbortSignal): Promise<Response> {
  if (!/^\/api\/(?:pricing|booking-config|cro-signals)$/.test(url) &&
      !/^\/api\/availability\?from=\d{4}-\d{2}-\d{2}&to=\d{4}-\d{2}-\d{2}$/.test(url)) {
    return Promise.reject(new Error("PUBLIC_ENDPOINT_REQUIRED"));
  }
  if (signal?.aborted) return Promise.reject(new DOMException("Aborted", "AbortError"));
  let entry = pending.get(url);
  if (!entry) {
    const controller = new AbortController();
    const response = fetch(url, { signal: controller.signal,
      ...(url.startsWith("/api/availability?") || url === "/api/booking-config" ? { cache: "no-store" as const } : {}),
    }).then(async response => {
      // Keep cancellation and sharing alive through body download, not only headers.
      const body = await response.arrayBuffer();
      return new Response([204, 205, 304].includes(response.status) ? null : body, {
        status: response.status, statusText: response.statusText, headers: response.headers,
      });
    });
    entry = { controller, response, users: 0 };
    pending.set(url, entry);
    const current = entry;
    void response.then(() => { if (pending.get(url) === current) pending.delete(url); },
      () => { if (pending.get(url) === current) pending.delete(url); });
  }
  const current = entry;
  current.users++;
  return new Promise((resolve, reject) => {
    let done = false;
    const release = () => {
      done = true;
      signal?.removeEventListener("abort", abort);
      if (--current.users === 0) {
        if (pending.get(url) === current) pending.delete(url);
        current.controller.abort();
      }
    };
    const abort = () => { if (!done) { release(); reject(new DOMException("Aborted", "AbortError")); } };
    signal?.addEventListener("abort", abort, { once: true });
    current.response.then(response => {
      if (done) return;
      // Clone before release, and do not abort a successfully resolved body.
      const clone = response.clone();
      done = true;
      signal?.removeEventListener("abort", abort);
      current.users--;
      resolve(clone);
    }, error => { if (!done) { release(); reject(error); } });
  });
}
