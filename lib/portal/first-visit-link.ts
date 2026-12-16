import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { dbErrorCode } from "@/lib/logging/error-class";

export type FirstVisitLinkOutcome = { linked: number; deferred: number; needsStaff: number };

// Security: call only after a verified sign-in, never from a booking session.
export async function linkFirstVisitBookings(
  admin: SupabaseClient,
  params: { studioId: string; clientId: string },
): Promise<FirstVisitLinkOutcome | null> {
  const { data, error } = await admin.rpc("link_first_visit_to_verified_client", {
    p_studio_id: params.studioId,
    p_client_id: params.clientId,
  });
  if (error) {
    console.error(JSON.stringify({
      event: "portal_first_visit_link_failed",
      code: dbErrorCode(error),
      timestamp: new Date().toISOString(),
    }));
    return null;
  }
  const rows = (data ?? []) as Array<{ result: string }>;
  const outcome: FirstVisitLinkOutcome = {
    linked: rows.filter((r) => r.result === "linked").length,
    deferred: rows.filter((r) => r.result === "booking_in_progress").length,
    needsStaff: rows.filter((r) => r.result === "needs_staff").length,
  };
  if (rows.length > 0) {
    console.info(JSON.stringify({ event: "portal_first_visit_link", ...outcome, timestamp: new Date().toISOString() }));
  }
  return outcome;
}
