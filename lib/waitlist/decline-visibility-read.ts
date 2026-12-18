import type { SupabaseClient } from "@supabase/supabase-js";
import { DECLINE_READ_PAGE, type DeclineRecords, type EntryFacts } from "@/lib/waitlist/decline-visibility";
import { readFollowUps, type FollowUpList } from "@/lib/waitlist/followups-owner";

export async function loadDeclineRecords(db: SupabaseClient, studioId: string): Promise<DeclineRecords> {
  try {
    const r = await db
      .from("new_client_waitlist_invitations")
      .select("id,entry_id,declined_at", { count: "exact" })
      .eq("studio_id", studioId)
      .not("declined_at", "is", null)
      .order("declined_at", { ascending: false })
      .limit(DECLINE_READ_PAGE);
    if (r.error || !Array.isArray(r.data) || typeof r.count !== "number" || r.count !== r.data.length) return { kind: "unknown" };
    return { kind: "ok", rows: r.data as Array<{ id: string; entry_id: string; declined_at: string }> };
  } catch {
    return { kind: "unknown" };
  }
}

const CHUNK = 100;

export async function loadDeclinedEntryFacts(db: SupabaseClient, studioId: string, entryIds: readonly string[]): Promise<Map<string, EntryFacts> | null> {
  const out = new Map<string, EntryFacts>();
  try {
    for (let i = 0; i < entryIds.length; i += CHUNK) {
      const r = await db
        .from("new_client_waitlist_entries")
        .select("id,name,status,joined_at")
        .eq("studio_id", studioId)
        .in("id", entryIds.slice(i, i + CHUNK));
      if (r.error || !Array.isArray(r.data)) return null;
      for (const e of r.data as Array<{ id: string; name: string; status: string; joined_at?: string | null }>)
        out.set(e.id, { name: e.name, status: e.status, joinedAt: typeof e.joined_at === "string" ? e.joined_at : null });
    }
    return out;
  } catch {
    return null;
  }
}

const PARALLEL = 10;

async function inBatches<T, R>(items: readonly T[], run: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += PARALLEL) out.push(...(await Promise.all(items.slice(i, i + PARALLEL).map(run))));
  return out;
}

export async function loadScopedFollowUps(studioId: string, actorUserId: string | null, invitationIds: readonly string[]): Promise<Map<string, FollowUpList>> {
  const results = await inBatches(invitationIds, (id) => readFollowUps(studioId, actorUserId, id));
  return new Map(invitationIds.map((id, i) => [id, results[i]!]));
}

export async function loadEntryQueuePages(
  db: SupabaseClient,
  studioId: string,
  entries: ReadonlyArray<{ id: string; status: string; joinedAt: string }>,
  pageSize: number,
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const counted = await inBatches(entries, async (e) => {
    try {
      const r = await db
        .from("new_client_waitlist_entries")
        .select("id", { count: "exact", head: true })
        .eq("studio_id", studioId)
        .eq("status", e.status)
        .or(`joined_at.lt.${e.joinedAt},and(joined_at.eq.${e.joinedAt},id.lt.${e.id})`);
      return r.error || typeof r.count !== "number" ? null : r.count;
    } catch {
      return null;
    }
  });
  entries.forEach((e, i) => {
    const ahead = counted[i];
    if (typeof ahead === "number") out.set(e.id, Math.floor(ahead / pageSize) + 1);
  });
  return out;
}
