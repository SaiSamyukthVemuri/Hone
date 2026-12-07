import type { SupabaseClient } from "@supabase/supabase-js";
import type { CommandCounts, Count, OutcomeCounts } from "@/lib/waitlist/invitation-booking-summary";

const TABLE = "new_client_waitlist_invitations";
const COMMAND = "waitlist_invitation_booking_counts";

const isCount = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;

export async function loadCommandCounts(db: SupabaseClient, studioId: string, periodStartIso: string): Promise<CommandCounts | null> {
  try {
    const r = await db.rpc(COMMAND, { p_studio_id: studioId, p_from: periodStartIso });
    if (r.error) {
      console.error(JSON.stringify({ event: "waitlist_booking_counts_read_failed", code: r.error.code ?? "unknown", timestamp: new Date().toISOString() }));
      return null;
    }
    const row = Array.isArray(r.data) ? r.data[0] : r.data;
    if (!row || typeof row !== "object") return null;
    const o = row as Record<string, unknown>;
    const vals = [o.invitations_total, o.people_invited, o.booked_linked_live, o.booked_then_cancelled, o.converted_unlinked];
    if (!vals.every(isCount)) return null;
    return {
      invitationsTotal: o.invitations_total as number,
      peopleInvited: o.people_invited as number,
      bookedLinkedLive: o.booked_linked_live as number,
      bookedThenCancelled: o.booked_then_cancelled as number,
      convertedUnlinked: o.converted_unlinked as number,
    };
  } catch {
    return null;
  }
}

type Q = PromiseLike<{ count: number | null; error: unknown }> & {
  not(column: string, operator: string, value: unknown): Q;
  is(column: string, value: null): Q;
  gt(column: string, value: string): Q;
  lte(column: string, value: string): Q;
};
type Filter = (q: Q) => Q;

async function headCount(db: SupabaseClient, studioId: string, periodStartIso: string, filter: Filter): Promise<Count> {
  try {
    const base = db.from(TABLE).select("id", { count: "exact", head: true }).eq("studio_id", studioId).gte("issued_at", periodStartIso);
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- the structural client cast keeps tsc from TS2589 (instantiation excessively deep)
    const r = await filter(base as unknown as Q);
    if (r.error || !isCount(r.count)) return null;
    return r.count;
  } catch {
    return null;
  }
}

export async function loadOutcomeCounts(db: SupabaseClient, studioId: string, periodStartIso: string, nowIso: string): Promise<OutcomeCounts> {
  const c = (f: Filter) => headCount(db, studioId, periodStartIso, f);
  const [total, declined, linkUsed, expiredRecorded, released, open, deadlinePassed] = await Promise.all([
    c((q) => q),
    c((q) => q.not("declined_at", "is", null)),
    c((q) => q.is("declined_at", null).not("redeemed_at", "is", null)),
    c((q) => q.is("declined_at", null).is("redeemed_at", null).not("expired_at", "is", null)),
    c((q) => q.is("declined_at", null).is("redeemed_at", null).is("expired_at", null).not("released_at", "is", null)),
    c((q) => q.is("declined_at", null).is("redeemed_at", null).is("expired_at", null).is("released_at", null).gt("expires_at", nowIso)),
    c((q) => q.is("declined_at", null).is("redeemed_at", null).is("expired_at", null).is("released_at", null).lte("expires_at", nowIso)),
  ]);
  return { total, declined, linkUsed, expiredRecorded, released, open, deadlinePassed };
}
