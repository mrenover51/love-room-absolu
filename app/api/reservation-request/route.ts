import { allowPublicRequest, readBoundedJson } from "@/lib/security/assistant-guard";
import { NextResponse } from "next/server";
import { reservationRequestSchema } from "@/lib/booking/validation";
import { createManualReservationRequest } from "@/lib/booking/manual-request-service";
import { rejectCrossSite } from "@/lib/security/request";

export async function POST(request: Request) {
  try { if (!(await allowPublicRequest(request, "reservation-request", 30))) return NextResponse.json({error:"Limite atteinte."},{status:429,headers:{"retry-after":"60","cache-control":"private, no-store"}}); } catch { return NextResponse.json({error:"Service temporairement indisponible."},{status:503}); }
  if (rejectCrossSite(request)) return NextResponse.json({ error: "Requête refusée." }, { status: 403 });
  try {
    const body: unknown = await readBoundedJson(request);
    if (typeof body === "object" && body !== null && "website" in body && body.website) return NextResponse.json({ ok: true }, { status: 202 });
    const parsed = reservationRequestSchema.safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: "Certains champs sont invalides.", issues: parsed.error.flatten().fieldErrors }, { status: 400 });
    return NextResponse.json(await createManualReservationRequest(parsed.data), { status: 201 });
  } catch (error) {
    const code = error instanceof Error ? error.message : "UNKNOWN";
    if (code === "BODY_TOO_LARGE") return NextResponse.json({error:"Requête trop volumineuse."},{status:413});
    if (code === "MINIMUM_ADVANCE_DAYS") return NextResponse.json({ error: "La date d’arrivée ne respecte plus le délai minimum de réservation.", code }, { status: 409 });
    if (code === "DATES_UNAVAILABLE") return NextResponse.json({ error: "Ces dates ne sont plus disponibles.", code }, { status: 409 });
    if (code === "DUPLICATE_REQUEST") return NextResponse.json({ error: "Une demande identique vient déjà d’être enregistrée.", code }, { status: 409 });
    console.error("reservation_request_failed", { code: code.slice(0, 80) });
    return NextResponse.json({ error: "La demande n’a pas pu être enregistrée. Réessayez." }, { status: 500 });
  }
}
