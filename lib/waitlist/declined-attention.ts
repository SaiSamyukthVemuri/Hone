import type { SupabaseClient } from "@supabase/supabase-js";
import { chunkIds, type ChunkRead } from "@/lib/dashboard/in-chunks";

export type DeclinedAttention =
  | { kind: "unknown" }
  | { kind: "ok"; total: number; shown: Array<{ id: string; name: string }>; ids: ReadonlySet<string> };

export const DECLINED_SHOW_LIMIT = 20;
const RELEASED_CAP = 1000;
const CHUNK = 100;
const PARALLEL = 2;

export async function loadDeclinedAttention(db: SupabaseClient, studioId: string): Promise<DeclinedAttention> {
  try {
    const released: {
      data: Array<{ id: string; name: string; released_at: string | null }> | null;
      count?: number | null;
      error: unknown;
    } = await db
      .from("new_client_waitlist_entries")
      .select("id,name,released_at", { count: "exact" })
      .eq("studio_id", studioId)
      .eq("status", "released")
      .order("joined_at", { ascending: true })
      .order("id", { ascending: true })
      .limit(RELEASED_CAP + 1);
    if (released.error || !released.data || released.data.length > RELEASED_CAP) return { kind: "unknown" };
    if (typeof released.count !== "number" || released.count > RELEASED_CAP || released.count > released.data.length) {
      return { kind: "unknown" };
    }
    if (released.data.length === 0) return { kind: "ok", total: 0, shown: [], ids: new Set() };

    const releasedAt = new Map<string, number>();
    for (const r of released.data) {
      if (r.released_at) releasedAt.set(r.id, new Date(r.released_at).getTime());
    }
    const declined = new Set<string>();
    const ids = released.data.map((r) => r.id);
    const readInvitations = async (entryIds: string[]) => {
      const inv: ChunkRead<{ entry_id: string; declined_at: string | null }> = await db
        .from("new_client_waitlist_invitations")
        .select("entry_id,declined_at")
        .eq("studio_id", studioId)
        .in("entry_id", entryIds)
        .not("declined_at", "is", null);
      if (inv.error || !inv.data) throw new Error("Could not read declined invitations");
      return inv.data;
    };
    const chunks = chunkIds(ids, CHUNK);
    for (const batch of chunkIds(chunks, PARALLEL)) {
      const results = await Promise.all(batch.map(readInvitations));
      for (const row of results.flat()) {
        const at = row.declined_at ? new Date(row.declined_at).getTime() : NaN;
        if (Number.isFinite(at) && releasedAt.get(row.entry_id) === at) declined.add(row.entry_id);
      }
    }
    const stuck = released.data.filter((r) => declined.has(r.id));
    return {
      kind: "ok",
      total: stuck.length,
      shown: stuck.slice(0, DECLINED_SHOW_LIMIT).map((r) => ({ id: r.id, name: r.name })),
      ids: declined,
    };
  } catch {
    return { kind: "unknown" };
  }
}
