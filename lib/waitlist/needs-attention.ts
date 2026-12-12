import type { SupabaseClient } from "@supabase/supabase-js";
import { readInChunks } from "@/lib/dashboard/in-chunks";

export type NeedsAttention =
  | { kind: "unknown" }
  | { kind: "ok"; total: number; shown: Array<{ id: string; name: string }> };

export const ATTENTION_SHOW_LIMIT = 20;
const INVITED_CAP = 1000;

export async function loadNeedsAttention(db: SupabaseClient, studioId: string): Promise<NeedsAttention> {
  try {
    const invited: { data: Array<{ id: string; name: string }> | null; count?: number | null; error: unknown } = await db
      .from("new_client_waitlist_entries")
      .select("id,name", { count: "exact" })
      .eq("studio_id", studioId)
      .eq("status", "invited")
      .order("joined_at", { ascending: true })
      .order("id", { ascending: true })
      .limit(INVITED_CAP + 1);
    if (invited.error || !invited.data || invited.data.length > INVITED_CAP) return { kind: "unknown" };
    if (typeof invited.count !== "number" || invited.count > INVITED_CAP || invited.count > invited.data.length) {
      return { kind: "unknown" };
    }
    if (invited.data.length === 0) return { kind: "ok", total: 0, shown: [] };
    const ids = invited.data.map((r) => r.id);
    const redeemed = await readInChunks<{ entry_id: string }>(ids, async (chunk) => {
      const res: { data: Array<{ entry_id: string }> | null; error: unknown } = await db
        .from("new_client_waitlist_invitations")
        .select("entry_id")
        .eq("studio_id", studioId)
        .in("entry_id", chunk)
        .not("redeemed_at", "is", null);
      return { data: res.data, error: res.error ? "read_failed" : res.data ? null : "no_data" };
    });
    if (!redeemed.ok) return { kind: "unknown" };
    const spent = new Set(redeemed.rows.map((r) => r.entry_id));
    const stuck = invited.data.filter((r) => spent.has(r.id));
    return {
      kind: "ok",
      total: stuck.length,
      shown: stuck.slice(0, ATTENTION_SHOW_LIMIT).map((r) => ({ id: r.id, name: r.name })),
    };
  } catch {
    return { kind: "unknown" };
  }
}
