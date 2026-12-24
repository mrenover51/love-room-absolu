import "server-only";
import { singleFlight } from "@/lib/public/single-flight";
import { BOOKING_CONFIG, reservationHoldMinutes } from "./constants";
import { getFreshStaySettings as getStaySettings } from "@/lib/stay-settings";
import { SupabasePricingRepository } from "@/lib/supabase/repositories/pricing-repository";
import { DEFAULT_MINIMUM_ADVANCE_DAYS, normalizeMinimumAdvanceDays } from "./minimum-advance-days";
import { createAdminClient } from "@/lib/supabase/admin";

// Calendar requests only need stay rules, not options, promotions or every price.
async function readAvailabilityRules() {
  const fallback = { minimumNights: BOOKING_CONFIG.minimumNights, maximumNights: BOOKING_CONFIG.maximumNights, minimumAdvanceDays: DEFAULT_MINIMUM_ADVANCE_DAYS };
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY && !process.env.SUPABASE_SERVICE_KEY) return fallback;
  try {
    const { data, error } = await createAdminClient().from("settings").select("key,value").in("key", ["minimum_nights", "maximum_nights", "reservation_workflow"]);
    if (error) throw error;
    const value = (key: string) => data?.find(row => row.key === key)?.value;
    const rule = (key: string, defaultValue: number) => {
      const item = value(key);
      return item && typeof item === "object" && typeof item.value === "number" ? item.value : defaultValue;
    };
    const workflow = value("reservation_workflow");
    return {
      minimumNights: rule("minimum_nights", fallback.minimumNights),
      maximumNights: rule("maximum_nights", fallback.maximumNights),
      minimumAdvanceDays: normalizeMinimumAdvanceDays(workflow && typeof workflow === "object" ? workflow.minimumAdvanceDays : undefined),
    };
  } catch {
    console.warn("availability_rules_fallback");
    return fallback;
  }
}
export const getAvailabilityRules = singleFlight(readAvailabilityRules);

async function readPublicPricingConfig() {
  if (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY) {
    try {
      return await new SupabasePricingRepository().getConfig();
    } catch (error) {
      console.warn("public_pricing_fallback", {
        code: error instanceof Error ? error.message : "UNKNOWN",
      });
    }
  }
  const times = await getStaySettings(),
    fallback = {
      ...BOOKING_CONFIG,
      touristTaxRateAmount: 0,
      minimumAdvanceDays: DEFAULT_MINIMUM_ADVANCE_DAYS,
      extras: BOOKING_CONFIG.extras
        .filter(
          (item) =>
            item.enabled &&
            (item.key !== "early-checkin" || times.earlyCheckInEnabled) &&
            (item.key !== "late-checkout" || times.lateCheckOutEnabled),
        )
        .map((item) => ({
          ...item,
          amount:
            item.key === "early-checkin"
              ? Math.round(times.earlyCheckInFee * 100)
              : item.key === "late-checkout"
                ? Math.round(times.lateCheckOutFee * 100)
                : item.amount,
        })),
    };
  return fallback;
}
export const getPublicPricingConfig = singleFlight(readPublicPricingConfig);

export async function calculateServerPrice(
  checkIn: string,
  checkOut: string,
  extraKeys: string[],
) {
  const { ReservationService } = await import("@/lib/supabase/services/reservation-service");
  return new ReservationService().calculatePrice(checkIn, checkOut, extraKeys);
}
export async function pendingExpirationMinutes() {
  return reservationHoldMinutes();
}
