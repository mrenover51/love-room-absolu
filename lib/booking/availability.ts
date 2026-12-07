import "server-only";
import { bookingRepository } from "./repository";
import { createAdminClient } from "@/lib/supabase/admin";
import type { CalendarSyncStatus } from "./ical";
import { dateRangesOverlap } from "./date-utils";
import type { DateRange } from "./types";
import { SupabaseReservationRepository } from "@/lib/supabase/repositories/reservation-repository";

export { dateRangesOverlap } from "./date-utils";
export function rangesOverlap(start: string, end: string, range: DateRange) {
  return dateRangesOverlap(start, end, range.start, range.end);
}
export function mergeRanges(ranges: DateRange[]) {
  return [...ranges]
    .sort((a, b) => a.start.localeCompare(b.start))
    .reduce<DateRange[]>((result, range) => {
      const last = result.at(-1);
      if (last && range.start <= last.end)
        last.end = last.end > range.end ? last.end : range.end;
      else result.push({ ...range });
      return result;
    }, []);
}
export async function getAvailabilityData(from?: string, to?: string) {
  const configured = Boolean(
    (process.env.NEXT_PUBLIC_SUPABASE_URL ?? process.env.SUPABASE_URL) &&
    (process.env.SUPABASE_SERVICE_ROLE_KEY ?? process.env.SUPABASE_SERVICE_KEY),
  );
  if (!configured && process.env.VERCEL) throw new Error("AVAILABILITY_NOT_CONFIGURED");
  if (!configured) return {
    ranges: mergeRanges(await bookingRepository.occupiedRanges()),
    statuses: { booking: "not_configured", airbnb: "not_configured" } as Record<string, CalendarSyncStatus>,
    synchronizedAt: null as string | null,
  };
  const start = from ?? new Date().toISOString().slice(0, 10);
  const end = to ?? new Date(Date.now() + 400 * 86400_000).toISOString().slice(0, 10);
  // One fresh, bounded, anonymised SQL snapshot. Never import calendars here.
  const { data, error } = await createAdminClient().rpc("public_availability_snapshot", { p_from: start, p_to: end });
  if (error || !data) throw new Error("AVAILABILITY_READ_FAILED");
  const snapshot = data as { ranges: DateRange[]; statuses: Record<string, CalendarSyncStatus>; synchronizedAt: string | null };
  return {
    ranges: mergeRanges(snapshot.ranges),
    statuses: snapshot.statuses,
    synchronizedAt: snapshot.synchronizedAt,
  };
}
export async function getOccupiedRanges() {
  return (await getAvailabilityData()).ranges;
}
export async function isAvailable(start: string, end: string) {
  const configured = Boolean(
    (process.env.NEXT_PUBLIC_SUPABASE_URL ?? process.env.SUPABASE_URL) &&
    (process.env.SUPABASE_SERVICE_ROLE_KEY ?? process.env.SUPABASE_SERVICE_KEY),
  );
  if (
    configured &&
    !(await new SupabaseReservationRepository().isAvailable(start, end))
  )
    return false;
  return !(await getAvailabilityData(start, end)).ranges.some((range) =>
    dateRangesOverlap(start, end, range.start, range.end),
  );
}
