import { allowPublicRequest } from "@/lib/security/assistant-guard";
import { getPublicPricingConfig } from "@/lib/booking/server-pricing";
import { MANUAL_APPROVAL_REQUIRED } from "@/lib/booking/workflow-settings";

export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  try { if (!(await allowPublicRequest(request,"booking-config",300))) return Response.json({error:"Limite atteinte."},{status:429,headers:{"retry-after":"60"}}); } catch { return Response.json({error:"Service indisponible."},{status:503}); }
  try {
    const pricingConfig = await getPublicPricingConfig();
    return Response.json({ pricingConfig, bookingMode: MANUAL_APPROVAL_REQUIRED ? "manual" : "instant" }, { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return Response.json({ error: "BOOKING_CONFIG_UNAVAILABLE" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
