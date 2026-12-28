// Temporary cutover fence. No database lookup, public-calendar fetch or cache.
export function blocksIcalRelease(path: string, method: string, flag: string | undefined, allowControlledSync = false) {
  if (!flag || flag === "0") return false;
  const p = path.replace(/\/+$/, "") || "/";
  // The route still validates CRON_SECRET before any shared-budget claim/fetch.
  // Permit only this producer while approvals and other mutations stay frozen.
  if (allowControlledSync && p === "/api/cron/sync-calendars" && method.toUpperCase() === "GET") return false;
  // Keep the existing route's signature validation and payment idempotence.
  if (p === "/api/stripe/webhook" || p === "/api/resend/webhook") return false;
  if (p.startsWith("/api/cron/") || p === "/api/cron" || p.startsWith("/api/ical/") || p === "/api/ical") return true;
  return !["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase());
}
