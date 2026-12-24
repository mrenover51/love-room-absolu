import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { sendGuestCommunication } from "@/lib/email";
import { siteConfig } from "@/lib/site-config";
import {
  communicationWindowOpen,
  DEFAULT_ACCESS_LEAD_HOURS,
  reservationAllowsAccess,
  selectKeyboxCode,
} from "./eligibility";
import { getGuestExperienceSettings } from "./settings";
import { ensureGuestPortalToken } from "./repository";
import type { CommunicationType } from "./types";

const validGuestEmail = (email: string) =>
  /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) &&
  !email.toLowerCase().endsWith("@invalid.local");

type ReservationRow = {
  id: string;
  reference: string;
  guest_first_name: string;
  guest_last_name: string;
  guest_email: string;
  guest_count: number;
  check_in: string;
  check_out: string;
  total: number;
  status: string;
  payment_status: string;
  source: string;
  guest_portal_token: string | null;
  reservation_options: Array<{ option_key: string; label: string }>;
  reservation_communications?: Array<{ type: CommunicationType; sent_at: string | null }>;
};

export function communicationIsDue(
  type: Exclude<CommunicationType, "confirmation">,
  reservation: ReservationRow,
  now: Date,
  checkInTime = "16:00",
  accessLeadHours = DEFAULT_ACCESS_LEAD_HOURS,
) {
  return communicationWindowOpen({
    type,
    checkIn: reservation.check_in,
    checkOut: reservation.check_out,
    now,
    checkInTime,
    accessLeadHours,
  });
}

export async function queueConfirmation(reservationId: string) {
  const token = await ensureGuestPortalToken(reservationId);
  const { error } = await createAdminClient()
    .from("reservation_communications")
    .upsert(
      {
        reservation_id: reservationId,
        type: "confirmation",
        channel: "email",
        status: "pending",
        scheduled_for: new Date().toISOString(),
      },
      { onConflict: "reservation_id,type", ignoreDuplicates: true },
    );
  if (error) throw error;
  return token;
}

export async function processGuestCommunications(
  now = new Date(),
  only?: { reservationId: string; type: CommunicationType; force?: boolean },
) {
  const db = createAdminClient();
  let settings: Awaited<ReturnType<typeof getGuestExperienceSettings>> | undefined;
  async function* candidates() {
    let after: string | null = null;
    do {
      let ids: string[];
      if (only) ids = [only.reservationId];
      else {
        const { data: page, error } = await db.rpc("guest_communication_candidates", {p_now:now.toISOString(),p_after:after,p_limit:100});
        if(error) throw error;
        ids = (page ?? []).map((item:{id:string})=>item.id);
      }
      if (!ids.length) return;
      const {data,error} = await db.from("reservations").select("id,reference,guest_first_name,guest_last_name,guest_email,guest_count,check_in,check_out,total,status,payment_status,source,guest_portal_token,reservation_options(option_key,label),reservation_communications(type,sent_at)").eq("status", "confirmed").in("id",ids).order("id");
      if(error) throw error;
      for(const row of (data??[]) as ReservationRow[]) yield row;
      after=ids.at(-1)!;
      if(only || ids.length<100) return;
    } while(true);
  }
  const results = [];

  for await (const reservation of candidates()) {
    settings ??= await getGuestExperienceSettings();
    if (
      !reservationAllowsAccess({
        status: reservation.status,
        paymentStatus: reservation.payment_status,
        source: reservation.source,
      }) ||
      !validGuestEmail(reservation.guest_email)
    )
      continue;

    const types: CommunicationType[] = only
      ? [only.type]
      : [
          "confirmation",
          "pre_arrival",
          "access_48h",
          "checkout_reminder",
          "post_stay_review",
        ];

    for (const type of types) {
      // The atomic claim below still prevents concurrent sends. This read only
      // avoids redundant upserts/claims for already completed deliveries.
      if (!only?.force && reservation.reservation_communications?.some(item => item.type === type && item.sent_at !== null)) continue;
      const due =
        type === "confirmation" ||
        communicationIsDue(
          type,
          reservation,
          now,
          settings.checkInTime,
          settings.accessLeadHours,
        );
      // Le code ne peut jamais être forcé avant H-48, même depuis l'admin.
      if ((!only && !due) || (type === "access_48h" && !due)) continue;

      const token =
        reservation.guest_portal_token ??
        (await ensureGuestPortalToken(reservation.id));
      if (type !== "confirmation" || only) {
        await db.from("reservation_communications").upsert(
          {
            reservation_id: reservation.id,
            type,
            channel: "email",
            status: "pending",
            scheduled_for: now.toISOString(),
          },
          { onConflict: "reservation_id,type", ignoreDuplicates: true },
        );
      }

      let claim = db
        .from("reservation_communications")
        .update({ status: "processing", updated_at: now.toISOString() })
        .eq("reservation_id", reservation.id)
        .eq("type", type);
      if (only?.force) claim = claim.neq("status", "processing");
      if (!only?.force)
        claim = claim.is("sent_at", null).in("status", ["pending", "failed"]).or(`next_attempt_at.is.null,next_attempt_at.lte.${now.toISOString()}`);
      const { data: claimed } = await claim
        .select("id,attempt_count")
        .maybeSingle();
      if (!claimed) continue;

      let keyboxCode: string | null = null;
      let communicationWarning: string | null = null;
      try {
      if (type === "access_48h") {
        const { data: sensitive, error: codeError } = await db
          .from("reservations")
          .select("keybox_code")
          .eq("id", reservation.id)
          .maybeSingle();
        if (codeError) throw codeError;
        const selectedCode = selectKeyboxCode(
          sensitive?.keybox_code,
          settings.defaultKeyboxCode,
        );
        keyboxCode = selectedCode.code;
        communicationWarning = selectedCode.warning;
        if (communicationWarning) {
          console.warn("guest_communication_warning", {
            code: communicationWarning,
            reservationId: reservation.id,
            type,
          });
        }
      }

        const providerId = await sendGuestCommunication(
          {
            type,
            reference: reservation.reference,
            firstName: reservation.guest_first_name,
            lastName: reservation.guest_last_name,
            checkIn: reservation.check_in,
            checkOut: reservation.check_out,
            guestCount: reservation.guest_count,
            total: reservation.total,
            address: settings.address,
            phone: settings.phone,
            contactEmail: settings.email,
            portalUrl: `${siteConfig.url}/mon-sejour/${token}`,
            checkInTime: settings.checkInTime,
            checkOutTime: settings.checkOutTime,
            options: reservation.reservation_options ?? [],
            accessInstructions: settings.accessInstructions,
            keyboxInstructions: settings.keyboxInstructions,
            keyboxCode,
            checkoutInstructions: settings.checkoutInstructions,
            googleReviewUrl: settings.googleReviewUrl,
          },
          reservation.guest_email,
          only?.force ? `guest-${claimed.id}-manual-${crypto.randomUUID()}` : `guest-${claimed.id}`,
        );
        await db
          .from("reservation_communications")
          .update({
            status: "sent",
            sent_at: now.toISOString(),
            provider_message_id: providerId,
            error: communicationWarning,
            attempt_count: claimed.attempt_count + 1,
            updated_at: now.toISOString(),
          })
          .eq("id", claimed.id);
        results.push({ reservationId: reservation.id, type, status: "sent" });
      } catch (sendError) {
        await db
          .from("reservation_communications")
          .update({
            status: "failed",
            next_attempt_at: new Date(now.getTime()+Math.min(3600,60*2**Math.min(claimed.attempt_count,6))*1000).toISOString(),
            error:
              sendError instanceof Error
                ? sendError.message.slice(0, 500)
                : "UNKNOWN",
            attempt_count: claimed.attempt_count + 1,
            updated_at: now.toISOString(),
          })
          .eq("id", claimed.id);
        results.push({ reservationId: reservation.id, type, status: "failed" });
      }
    }
  }
  return results;
}
