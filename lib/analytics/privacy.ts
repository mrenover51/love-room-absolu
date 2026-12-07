// Shared by the browser and collector; never change the actual navigation URL.
export function analyticsPath(raw: string) {
  return raw.split(/[?#]/)[0]
    .replace(/(\/mon-sejour\/)[^/]+/gi, "$1[redacted]")
    .replace(/\b[0-9a-f]{8}-[0-9a-f-]{27,}\b/gi, "[redacted]")
    .replace(/\b(?:cs_(?:test_|live_)?|pi_|ABS-)[A-Za-z0-9_-]+/g, "[redacted]")
    .slice(0, 500);
}
export function analyticsReferrer(raw?: string) {
  if (!raw) return undefined;
  try { const url = new URL(raw); return /^https?:$/.test(url.protocol) ? url.origin : undefined; }
  catch { return undefined; }
}
export function analyticsMetadata(raw: Record<string, unknown> = {}) {
  const result: Record<string, string | number | boolean> = {};
  const allowed = /^(language|locale|destination|source|value|currency|nights|mode|available|step|label|trigger|path|discount_percent|option|optionKey|guestCount|count|total|amount|device|placement|reason|action)$/;
  for (const [key, value] of Object.entries(raw).slice(0, 40)) {
    if(key==="transaction_id" && typeof value==="string" && /^anon-[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(value)){result[key]=value;continue;}
    if (!allowed.test(key)) continue;
    if (typeof value === "number" && Number.isFinite(value) || typeof value === "boolean") result[key] = value;
    else if (typeof value === "string") {
      const clean = analyticsPath(value);
      if (!/https?:|@|[A-Za-z0-9_-]{32,}/.test(clean)) result[key] = clean.slice(0, 100);
    }
  }
  return result;
}
