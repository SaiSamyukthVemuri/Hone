import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readFirstVisitCookieHash } from "@/lib/booking/first-visit-capability";
import { dbErrorCode } from "@/lib/logging/error-class";

export const ALREADY_BOOKED_MESSAGE =
  "Your visit is already booked, so please don't book it again. Check your email for the details, or contact the studio.";
const HOLD_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

type Owner = { studioId: string; clientId: string };
export type BookedAnswer = "booked" | "not_booked" | "unknown";

function unreadable(code: ReturnType<typeof dbErrorCode>): "unknown" {
  console.error(JSON.stringify({ event: "booking_already_booked_read_failed", code, timestamp: new Date().toISOString() }));
  return "unknown";
}

async function holdAnswer(admin: SupabaseClient, owner: Owner, holdId: string): Promise<BookedAnswer> {
  const { data: hold, error } = await admin.from("public_booking_holds").select("appointment_id")
    .eq("id", holdId).eq("studio_id", owner.studioId).eq("client_id", owner.clientId)
    .not("appointment_id", "is", null).maybeSingle<{ appointment_id: string }>();
  if (error) return unreadable(dbErrorCode(error));
  if (!hold) return "not_booked";
  const { data: visit, error: visitError } = await admin.from("appointments").select("status")
    .eq("id", hold.appointment_id).eq("studio_id", owner.studioId).eq("client_id", owner.clientId)
    .maybeSingle<{ status: string }>();
  if (visitError) return unreadable(dbErrorCode(visitError));
  return visit && visit.status !== "cancelled" ? "booked" : "not_booked";
}

// Security: a revoked first-visit session still answers for its own hold, and only yes or no.
export async function visitAlreadyBooked(admin: SupabaseClient, holdId: string, owner: Owner | null, pageStudioId?: string): Promise<BookedAnswer> {
  if (!HOLD_ID.test(holdId)) return "not_booked";
  if (owner) {
    const own = await holdAnswer(admin, owner, holdId);
    if (own !== "not_booked") return own;
  }
  const tokenHash = await readFirstVisitCookieHash();
  if (!tokenHash) return "not_booked";
  const { data, error } = await admin.from("client_portal_sessions").select("studio_id, client_id")
    .eq("session_token_hash", tokenHash).eq("scope", "booking").eq("booking_hold_id", holdId)
    .gt("expires_at", new Date().toISOString()).maybeSingle<{ studio_id: string; client_id: string }>();
  if (error) return unreadable(dbErrorCode(error));
  if (!data || (pageStudioId && data.studio_id !== pageStudioId)) return "not_booked";
  return holdAnswer(admin, { studioId: data.studio_id, clientId: data.client_id }, holdId);
}
