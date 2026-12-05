import { isDeskEnabled } from "@/lib/desk/flag";
import { frontDeskStudioIds } from "@/lib/desk/access";

// Whether to offer a signed-in user with no practitioner membership a way into the desk, from the /no-access page.
// Flag off: false with no read at all, so the page is exactly what it is today. A failed read is false, never true. With the flag on,
// the link is offered only where the per-studio Front Desk is on and the receptionist is seated.

type Rows = PromiseLike<{ data: unknown[] | null; error: unknown }>;
type Query = { eq: (c: string, v: string | boolean) => Query; limit: (n: number) => Rows };
export type EntrySupabase = {
  from: (t: string) => { select: (cols: string) => Query };
  rpc: (fn: "front_desk_access") => PromiseLike<{ data: unknown; error: unknown }>;
};

// The one read of the user's own receptionist rows (RLS-scoped: 0216 lets a user read their own rows, active or not). Active rows only unless
// `includeEnded`. Null on a failed read.
async function ownReceptionistRows(
  supabase: EntrySupabase, userId: string, limit: number, includeEnded = false,
): Promise<{ studio_id: string; active?: unknown }[] | null> {
  const mine = supabase.from("studio_receptionists").select("id, studio_id, active").eq("user_id", userId);
  const r = await (includeEnded ? mine : mine.eq("active", true)).limit(limit);
  return r.error ? null : ((r.data ?? []) as { studio_id: string; active?: unknown }[]);
}

export async function deskEntryAvailable(supabase: EntrySupabase, userId: string): Promise<boolean> {
  if (!isDeskEnabled()) return false;
  try {
    const rows = await ownReceptionistRows(supabase, userId, 50);
    if (!rows || rows.length === 0) return false;
    // Only a studio whose Front Desk is on and where this receptionist holds a seat counts (0390); a failed read is false.
    const allowed = await frontDeskStudioIds(supabase);
    return rows.some((row) => allowed.has(row.studio_id));
  } catch {
    return false;
  }
}

/**
 * True when this deployment's desk flag is OFF and the signed-in user is an active receptionist somewhere. The /no-access page uses it to say
 * "Front Desk isn't available yet" instead of offering to start a studio. Flag on: false with no read. A failed read is false.
 */
export async function receptionistDeskIsOff(supabase: EntrySupabase, userId: string): Promise<boolean> {
  if (isDeskEnabled()) return false;
  try {
    const rows = await ownReceptionistRows(supabase, userId, 1);
    return !!rows && rows.length > 0;
  } catch {
    return false;
  }
}

export type ReceptionistStanding = "none" | "active" | "ended";

/**
 * What the signed-in user's OWN receptionist rows say, active or not (the 0216 policy lets a user read their own rows, and nobody else's): "none"
 * (no row at all), "active" (at least one active row) or "ended" (rows, none active: the owner removed them). Read whatever the desk flag says,
 * so the /no-access page can tell a receptionist the owner removed that their access has ended. Null on a failed read.
 */
export async function receptionistStanding(supabase: EntrySupabase, userId: string): Promise<ReceptionistStanding | null> {
  try {
    const rows = await ownReceptionistRows(supabase, userId, 50, true);
    if (!rows) return null;
    if (rows.length === 0) return "none";
    return rows.some((row) => row.active === true) ? "active" : "ended";
  } catch {
    return null;
  }
}
