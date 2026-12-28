import "server-only";
import { createAdminClient } from "../admin";
import type { PriceBreakdown } from "@/lib/booking/types";
export type CheckoutReservationInput = {
  reference: string;
  checkIn: string;
  checkOut: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  guestCount: number;
  message?: string;
  expiresAt: string;
  pricing: PriceBreakdown;
  approvalRequestId?: string;
};
export class SupabaseReservationRepository {
  private db = createAdminClient();
  async create(input: CheckoutReservationInput) {
    const options = input.pricing.extras.map((item) => {
      const quantity = item.quantity ?? 1;
      return {
        key: item.key,
        label: item.label,
        quantity,
        price: Math.round(item.amount / quantity),
        total: item.amount,
      };
    });
    if (!input.approvalRequestId) throw new Error("MANUAL_APPROVAL_REQUIRED");
    const { data, error } = await this.db.rpc("create_approved_checkout_reservation", {
      p_request_id: input.approvalRequestId,
      p_input: {
      p_reference: input.reference,
      p_check_in: input.checkIn,
      p_check_out: input.checkOut,
      p_first_name: input.firstName,
      p_last_name: input.lastName,
      p_email: input.email,
      p_phone: input.phone,
      p_guest_count: input.guestCount,
      p_message: input.message || null,
      p_subtotal: input.pricing.baseAmount,
      p_extras_total: input.pricing.extrasAmount,
      p_taxes: input.pricing.feesAmount,
      p_total: input.pricing.totalAmount,
      p_expires_at: input.expiresAt,
      p_options: options,
      },
    });
    if (error || !data)
      throw new Error(
        error?.message.includes("DATES_UNAVAILABLE")
          ? "DATES_UNAVAILABLE"
          : "RESERVATION_CREATE_FAILED",
        { cause: error ?? undefined },
      );
    return String(data);
  }
  async attachCheckout(id: string, sessionId: string) {
    const { error } = await this.db
      .from("reservations")
      .update({
        stripe_checkout_session: sessionId,
        updated_at: new Date().toISOString(),
      })
      .eq("id", id)
      .eq("status", "pending_payment");
    if (error) throw new Error("CHECKOUT_ATTACH_FAILED");
  }
  async cancelPending(id: string) {
    await this.db
      .from("reservations")
      .update({
        status: "cancelled",
        payment_status: "failed",
        updated_at: new Date().toISOString(),
      })
      .eq("id", id)
      .eq("status", "pending_payment");
  }
  async findReservation(id: string) {
    const { data, error } = await this.db
      .from("reservations")
      .select("*,reservation_options(*)")
      .eq("id", id)
      .maybeSingle();
    if (error) throw new Error("RESERVATION_READ_FAILED");
    return data;
  }
  async isAvailable(checkIn: string, checkOut: string) {
    const now = new Date().toISOString();
    const [
      { data: r, error: re },
      { data: b, error: be },
      { data: external, error: externalError },
    ] = await Promise.all([
      this.db
        .from("calendar_effective_reservations")
        .select("id")
        .lt("effective_check_in", checkOut)
        .gt("effective_check_out", checkIn)
        .or(
          `status.eq.confirmed,and(status.eq.pending_payment,payment_expires_at.gt.${now})`,
        )
        .limit(1),
      this.db
        .from("blocked_dates")
        .select("id")
        .lt("start_date", checkOut)
        .gt("end_date", checkIn)
        .limit(1),
      this.db
        .from("calendar_blocks")
        .select("id")
        .in("provider", ["booking", "airbnb"])
        .in("status", ["confirmed", "blocked"])
        .lt("start_date", checkOut)
        .gt("end_date", checkIn)
        .limit(1),
    ]);
    if (re || be || externalError) throw new Error("AVAILABILITY_READ_FAILED");
    return !(r?.length || b?.length || external?.length);
  }
  async findAvailabilityConflict(checkIn: string, checkOut: string, excludeReservationId?: string) {
    const now = new Date().toISOString();
    let reservations = this.db.from("calendar_effective_reservations").select("id,check_in:effective_check_in,check_out:effective_check_out,source").lt("effective_check_in", checkOut).gt("effective_check_out", checkIn).or(`status.eq.confirmed,and(status.eq.pending_payment,payment_expires_at.gt.${now})`).limit(1);
    if (excludeReservationId) reservations = reservations.neq("id", excludeReservationId);
    const [{data:r,error:re},{data:b,error:be},{data:c,error:ce}] = await Promise.all([
      reservations,
      this.db.from("blocked_dates").select("start_date,end_date,source,external_uid").lt("start_date",checkOut).gt("end_date",checkIn).limit(10),
      this.db.from("calendar_blocks").select("start_date,end_date,provider").in("provider",["booking","airbnb"]).in("status",["confirmed","blocked"]).lt("start_date",checkOut).gt("end_date",checkIn).limit(1),
    ]);
    if(re||be||ce)throw new Error("AVAILABILITY_READ_FAILED");
    const reservation=r?.[0];if(reservation)return{source:`réservation ${reservation.source}`,start:reservation.check_in,end:reservation.check_out};
    const external=c?.[0];if(external)return{source:external.provider,start:external.start_date,end:external.end_date};
    const block=b?.find(item=>!(excludeReservationId&&item.source==="direct"&&item.external_uid===excludeReservationId));
    return block?{source:`blocage ${block.source}`,start:block.start_date,end:block.end_date}:null;
  }
  async occupiedRanges() {
    const now = new Date().toISOString();
    const [
      { data: r, error: re },
      { data: b, error: be },
      { data: external, error: externalError },
    ] = await Promise.all([
      this.db
        .from("calendar_effective_reservations")
        .select("check_in:effective_check_in,check_out:effective_check_out")
        .or(
          `status.eq.confirmed,and(status.eq.pending_payment,payment_expires_at.gt.${now})`,
        ),
      this.db.from("blocked_dates").select("start_date,end_date"),
      this.db
        .from("calendar_blocks")
        .select("start_date,end_date")
        .in("provider", ["booking", "airbnb"])
        .in("status", ["confirmed", "blocked"]),
    ]);
    if (re || be || externalError)
      throw new Error("AVAILABILITY_READ_FAILED");
    return [
      ...(r ?? []).map((row) => ({ start: row.check_in, end: row.check_out })),
      ...(b ?? []).map((row) => ({ start: row.start_date, end: row.end_date })),
      ...(external ?? []).map((row) => ({
        start: row.start_date,
        end: row.end_date,
      })),
    ];
  }
}
