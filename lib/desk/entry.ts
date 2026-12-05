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

// The one read of the user's own active receptionist rows (RLS-scoped). Null on a failed read.
async function ownReceptionistRows(supabase: EntrySupabase, userId: string, limit: number): Promise<{ studio_id: string }[] | null> {
  const r = await supabase.from("studio_receptionists").select("id, studio_id").eq("user_id", userId).eq("active", true).limit(limit);
  return r.error ? null : ((r.data ?? []) as { studio_id: string }[]);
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
