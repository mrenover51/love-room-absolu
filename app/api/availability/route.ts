import { allowPublicRequest } from "@/lib/security/assistant-guard";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getAvailabilityData } from "@/lib/booking/availability";
import { getAvailabilityRules } from "@/lib/booking/server-pricing";

const querySchema = z.object({ from: z.iso.date(), to: z.iso.date() });
export async function GET(request: Request) {
  try { if (!(await allowPublicRequest(request, "availability", 300))) return NextResponse.json({error:"Limite atteinte."},{status:429,headers:{"retry-after":"60","cache-control":"private, no-store"}}); } catch { return NextResponse.json({error:"Service temporairement indisponible."},{status:503}); }
  const url = new URL(request.url);
  const parsed = querySchema.safeParse({
    from: url.searchParams.get("from"),
    to: url.searchParams.get("to"),
  });
  if (!parsed.success || parsed.data.to <= parsed.data.from || Date.parse(parsed.data.to)-Date.parse(parsed.data.from)>730*86400_000)
    return NextResponse.json({ error: "Période invalide." }, { status: 400 });
  try {
  const [availability, pricingConfig] = await Promise.all([
    getAvailabilityData(parsed.data.from, parsed.data.to),
    getAvailabilityRules(),
  ]);
  const blockedDates = availability.ranges
    .filter(
      (range) => range.start < parsed.data.to && range.end > parsed.data.from,
    )
    .map((range) => ({ ...range, label: "Indisponible" }));
  const externalCalendarWarning = Object.values(availability.statuses).includes(
    "error",
  );
  const today = new Date();
  const availableNightsNext30 = Array.from({ length: 30 }, (_, index) => {
    const date = new Date(today);
    date.setUTCDate(date.getUTCDate() + index);
    return date.toISOString().slice(0, 10);
  }).filter(
    (date) =>
      !availability.ranges.some(
        (range) => date >= range.start && date < range.end,
      ),
  ).length;
  return NextResponse.json(
    {
      blockedDates,
      ranges: blockedDates.map(({ start, end }) => ({ start, end })),
      availableNightsNext30,
      minimumAdvanceDays: pricingConfig.minimumAdvanceDays,
      minimumNights: pricingConfig.minimumNights,
      maximumNights: pricingConfig.maximumNights,
      lastSynchronization: availability.synchronizedAt,
      externalCalendarWarning,
    },
    { headers: { "cache-control": "private, no-store" } },
  );
  } catch {
    return NextResponse.json({error:"AVAILABILITY_READ_FAILED"},{status:503,headers:{"cache-control":"private, no-store"}});
  }
}
