import "server-only";
import { requireAdmin } from "@/lib/admin/auth";
import { createAdminClient } from "@/lib/supabase/admin";

export type ApprovalVerification = { method: "sync" | "manual"; note: string };

export async function verifyBeforeApproval(requestId: string, verification: ApprovalVerification) {
  const { user } = await requireAdmin();
  if (verification.method === "manual") {
    if (verification.note.trim().length < 20 || verification.note.length > 1000)
      throw new Error("EXTERNAL_VERIFICATION_REQUIRED");
  }
  // The SQL gate checks ALL enabled sources for fresh, healthy evidence.
  // Approving a request never downloads a calendar implicitly.
  // Persist the evidence and its audit entry together. Fail closed if migration is absent.
  const { error } = await createAdminClient().rpc("record_reservation_verification", {
    p_request_id: requestId, p_admin_id: user.id,
    p_method: verification.method, p_note: verification.note.trim(),
  });
  if (error) throw new Error("EXTERNAL_VERIFICATION_FAILED");
}
