import { createHash } from "node:crypto";

export class WindowLimiter {
  private buckets = new Map<string, { count: number; reset: number }>();
  private capacity: number;
  constructor(capacity = 5000) { this.capacity = capacity; }
  consume(key: string, limit: number, now = Date.now()) {
    const bucket = this.buckets.get(key);
    if (bucket && bucket.reset > now) {
      if (bucket.count >= limit) return false;
      bucket.count++;
      return true;
    }
    // Bound memory even when attackers rotate IPs; never evict live limits.
    if (this.buckets.size >= this.capacity) {
      for (const [id, value] of this.buckets) if (value.reset <= now) this.buckets.delete(id);
      if (this.buckets.size >= this.capacity) return false;
    }
    this.buckets.set(key, { count: 1, reset: now + 60_000 });
    return true;
  }
}
const local = new WindowLimiter();
const increment = "local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],60) end; return n";

export async function allowPublicRequest(request: Request, scope: string, limit: number) {
  // Vercel overwrites this header. Outside Vercel use the trusted reverse proxy's IP.
  const ip = (process.env.VERCEL ? request.headers.get("x-vercel-forwarded-for") : null)
    ?? request.headers.get("x-forwarded-for") ?? "unknown";
  const key = createHash("sha256").update(ip.split(",")[0].trim()).digest("hex");
  const bucket = `${scope}:${request.method}:${key}`;
  if (!local.consume(bucket, limit)) return false;
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url && !token) return true;
  try {
  if (!url || !token) throw new Error("ASSISTANT_LIMITER_CONFIGURATION");
  const response = await fetch(url, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(["EVAL", increment, "1", bucket]),
    cache: "no-store", signal: AbortSignal.timeout(2000),
  });
  if (!response.ok) throw new Error("ASSISTANT_LIMITER_UNAVAILABLE");
  const result = await response.json() as { result?: number; error?: string };
  if (result.error || typeof result.result !== "number") throw new Error("ASSISTANT_LIMITER_UNAVAILABLE");
  return result.result <= limit;
  } catch(error) {
    // Public booking remains usable under a Redis outage; its bounded local
    // limit has already been consumed. Costly assistant calls stay fail-closed.
    if(scope==="assistant") throw error;
    return true;
  }
}

export async function readBoundedJson(request: Request, maxBytes = 8192): Promise<unknown> {
  if (Number(request.headers.get("content-length")) > maxBytes) throw new Error("BODY_TOO_LARGE");
  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) { await reader.cancel(); throw new Error("BODY_TOO_LARGE"); }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } finally { reader.releaseLock(); }
}

export async function allowAssistantRequest(request: Request) {
  return allowPublicRequest(request, "assistant", request.method === "POST" ? 20 : 40);
}
