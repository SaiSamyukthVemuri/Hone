import { isDeskEnabled } from "@/lib/desk/flag";
import { frontDeskStudioIds } from "@/lib/desk/access";


type Rows = PromiseLike<{ data: unknown[] | null; error: unknown }>;
type Query = { eq: (c: string, v: string | boolean) => Query; limit: (n: number) => Rows };
export type EntrySupabase = {
  from: (t: string) => { select: (cols: string) => Query };
  rpc: (fn: "front_desk_access") => PromiseLike<{ data: unknown; error: unknown }>;
};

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
    const allowed = await frontDeskStudioIds(supabase);
    return rows.some((row) => allowed.has(row.studio_id));
  } catch {
    return false;
  }
}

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

export type DeskRefusal = "desk_only" | "front_desk_off" | "no_seat" | "ended";

export async function receptionistRefusal(
  supabase: EntrySupabase,
  userId: string,
  switchOnForAny: (ownStudioIds: string[]) => Promise<boolean | null>,
): Promise<DeskRefusal | null> {
  let rows: { studio_id: string; active?: unknown }[] | null;
  try {
    rows = await ownReceptionistRows(supabase, userId, 50, true);
  } catch {
    return null;
  }
  if (!rows || rows.length === 0) return null;
  const active = rows.filter((row) => row.active === true);
  if (active.length === 0) return "ended";
  if (!isDeskEnabled()) return null;
  let allowed: ReadonlySet<string>;
  try {
    allowed = await frontDeskStudioIds(supabase);
  } catch {
    return "front_desk_off";
  }
  if (active.some((row) => allowed.has(row.studio_id))) return "desk_only";
  const own = [...new Set(active.map((row) => row.studio_id))];
  return (await switchOnForAny(own)) === true ? "no_seat" : "front_desk_off";
}
