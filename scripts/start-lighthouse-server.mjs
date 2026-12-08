import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

// Set empty values rather than deleting them: Next's dotenv loader must not
// restore local credentials. The audit exercises the isolated local fallback.
const env = { ...process.env, NEXT_TELEMETRY_DISABLED: "1" };
for (const name of Object.keys(env)) {
  if (/SUPABASE|STRIPE|RESEND|UPSTASH|GOOGLE_BUSINESS|ICAL|CRON_SECRET|VERCEL|MONITORING|NEXT_PUBLIC_GA|NEXT_PUBLIC_PLAUSIBLE|NEXT_PUBLIC_META/.test(name)) env[name] = "";
}
// Also override names that may only exist in .env files, without reading them.
for (const name of [
  "SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SERVICE_KEY",
  "STRIPE_SECRET_KEY", "STRIPE_SECRET", "STRIPE_WEBHOOK_SECRET", "STRIPE_WEBHOOK",
  "RESEND_API_KEY", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "CRON_SECRET",
  "BOOKING_ICAL_URL", "BOOKING_ICAL", "AIRBNB_ICAL_URL", "AIRBNB_ICAL",
  "MONITORING_WEBHOOK_URL", "NEXT_PUBLIC_GA_ID", "NEXT_PUBLIC_PLAUSIBLE_DOMAIN", "NEXT_PUBLIC_META_PIXEL_ID",
]) env[name] = "";
export function startLighthouseServer(port = 3000) {
  return spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(port)], {
    env, stdio: "inherit", windowsHide: true,
  });
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const server = startLighthouseServer();
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => server.kill(signal));
  server.on("error", error => { console.error(error.message); process.exitCode = 1; });
  server.on("exit", code => { process.exitCode = code ?? 1; });
}
