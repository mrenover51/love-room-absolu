import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";

export type CalendarQuota = {
  used: number | null;
  limit: number;
  utcDay: string;
  resetsAt: string;
};

// Metadata only: this reader never claims a lease or downloads a calendar.
export async function readCalendarQuota(provider: "booking" | "airbnb"): Promise<CalendarQuota> {
  const now = new Date(), utcDay = now.toISOString().slice(0, 10);
  const resetsAt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString();
  const {data, error} = await createAdminClient().from("calendar_fetch_budget")
    .select("attempts").eq("provider", provider).eq("utc_day", utcDay).maybeSingle();
  return {used: error ? null : data?.attempts ?? 0, limit: 2, utcDay, resetsAt};
}
