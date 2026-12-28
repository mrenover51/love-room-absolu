// Temporary cutover fence. No database lookup, public-calendar fetch or cache.
export function blocksIcalRelease(path: string, method: string, flag: string | undefined) {
  if (!flag || flag === "0") return false;
  const p = path.replace(/\/+$/, "") || "/";
  // Keep the existing route's signature validation and payment idempotence.
  if (p === "/api/stripe/webhook" || p === "/api/resend/webhook") return false;
  if (p.startsWith("/api/cron/") || p === "/api/cron" || p.startsWith("/api/ical/") || p === "/api/ical") return true;
  return !["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase());
}
