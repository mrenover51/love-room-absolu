import { analyticsPath, analyticsReferrer, analyticsMetadata } from "@/lib/analytics/privacy";
import { NextResponse } from "next/server";
import { z } from "zod";
import { rejectCrossSite } from "@/lib/security/request";
import { createAdminClient } from "@/lib/supabase/admin";
import { WindowLimiter, readBoundedJson } from "@/lib/security/assistant-guard";
const names = z.enum([
  "page_view",
  "language_selected",
  "booking_started",
  "date_selected",
  "option_selected",
  "checkout_started",
  "booking_completed",
  "scroll",
  "click",
  "reserve_click",
  "calendar_open",
  "contact_phone_click",
  "contact_email_click",
  "cro_sticky_cta_click",
  "cro_popup_open",
  "cro_quote_requested",
  "cro_quote_available",
  "booking_dates_selected",
  "booking_step_view",
  "booking_promo_applied",
  "booking_request_started",
  "booking_request_submitted",
  "begin_checkout",
  "checkout_redirect",
  "purchase",
]);
const schema = z.object({
  eventId: z.uuid().optional(),
  sessionId: z.uuid(),
  event: names,
  path: z.string().startsWith("/").max(500),
  referrer: z.string().max(300).optional(),
  value: z.number().min(0).max(1_000_000).optional(),
  scrollDepth: z.number().int().min(0).max(100).optional(),
  x: z.number().int().min(0).max(100).optional(),
  y: z.number().int().min(0).max(100).optional(),
  metadata: z
    .record(z.string(), z.union([z.string().max(100), z.number(), z.boolean()]))
    .optional(),
});
const attempts = new WindowLimiter();
function channel(referrer?: string) {
  if (!referrer) return "direct";
  const host = referrer.toLowerCase();
  if (host.includes("google")) return "google";
  if (host.includes("facebook") || host.includes("fb.")) return "facebook";
  if (host.includes("booking")) return "booking";
  if (host.includes("airbnb")) return "airbnb";
  return "referral";
}
export async function POST(request: Request) {
  if (rejectCrossSite(request))
    return NextResponse.json({ error: "Origine refusée." }, { status: 403 });
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0] ?? "local";
  if (!attempts.consume(ip, 120))
    return NextResponse.json({ error: "Limite atteinte." }, { status: 429 });
  const input = await readBoundedJson(request, 32768).catch(() => null);
  const parsed = z.array(schema).min(1).max(20).safeParse(input && typeof input === "object" && "events" in input ? input.events : [input]);
  if (!parsed.success)
    return NextResponse.json({ error: "Événement invalide." }, { status: 400 });
  try {
    const rows = parsed.data.map(d => ({
      event_id: d.eventId ?? crypto.randomUUID(), session_id:d.sessionId,event_name:d.event,
      path:analyticsPath(d.path),referrer_host:analyticsReferrer(d.referrer) ? new URL(analyticsReferrer(d.referrer)!).hostname : null,
      channel:channel(analyticsReferrer(d.referrer)),value:d.value??null,scroll_depth:d.scrollDepth??null,
      x_percent:d.x??null,y_percent:d.y??null,metadata:analyticsMetadata(d.metadata),
    }));
    const { error } = await createAdminClient().from("marketing_events").upsert(rows,{onConflict:"event_id",ignoreDuplicates:true});
    if(error) throw error;
    return NextResponse.json({ ok: true }, { status: 202 });
  } catch {
    return NextResponse.json(
      { error: "Collecte indisponible." },
      { status: 503 },
    );
  }
}
