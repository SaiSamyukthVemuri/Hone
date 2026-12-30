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
const QUEUE_PREFIX_LIMIT = 1000;
const QUEUE_PREFIX_TIMEOUT_MS = 1000;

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
  sections?: ReadonlyMap<string, { total: number }>,
): Promise<Map<string, number>> {
  const positions = new Map<string, number>();
  const groups = Map.groupBy(entries, (e) => e.status);
  await inBatches([...groups], async ([status, group]) => {
    const total = sections?.get(status)?.total;
    if (group.length <= PARALLEL || !total || total < group.length || total > QUEUE_PREFIX_LIMIT) return;
    try {
      const r = await db
        .from("new_client_waitlist_entries")
        .select("id")
        .eq("studio_id", studioId)
        .eq("status", status)
        .order("joined_at")
        .order("id")
        .limit(QUEUE_PREFIX_LIMIT)
        .abortSignal(AbortSignal.timeout(QUEUE_PREFIX_TIMEOUT_MS))
        .retry(false);
      if (r.error || !Array.isArray(r.data) || r.data.length > QUEUE_PREFIX_LIMIT) return;
      const ranks = new Map<string, number>();
      for (const row of r.data) {
        if (typeof row?.id !== "string" || !row.id || ranks.has(row.id)) return;
        ranks.set(row.id, ranks.size);
      }
      for (const { id } of group) {
        const rank = ranks.get(id);
        if (rank !== undefined) positions.set(id, rank);
      }
    } catch {
      return;
    }
  });

  const missing = entries.filter((e) => !positions.has(e.id));
  await inBatches(missing, async (e) => {
    try {
      const r = await db
        .from("new_client_waitlist_entries")
        .select("id", { count: "exact", head: true })
        .eq("studio_id", studioId)
        .eq("status", e.status)
        .or(`joined_at.lt.${e.joinedAt},and(joined_at.eq.${e.joinedAt},id.lt.${e.id})`);
      if (!r.error && r.count !== null && Number.isSafeInteger(r.count) && r.count >= 0) {
        positions.set(e.id, r.count);
      }
    } catch {
      return;
    }
  });
  const out = new Map<string, number>();
  for (const e of entries) {
    const ahead = positions.get(e.id);
    if (typeof ahead === "number") out.set(e.id, Math.floor(ahead / pageSize) + 1);
  }
  return out;
}
