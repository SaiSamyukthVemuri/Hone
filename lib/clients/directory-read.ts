import { readWithPreferredName, preferredNameColumn } from "@/lib/clients/preferred-name-read";
import type { DirectorySourceClient } from "@/lib/clients/directory-rules";
import type { IntakeStatusValue } from "@/lib/clients/directory-query";

export const DIRECTORY_CLIENT_COLUMNS = "id, name, pronouns, email, phone, archived_at";

type Result = { data: unknown; count?: number | null; error: { code?: string | null; message?: string | null } | null };
type Q = {
  eq: (c: string, v: string | boolean) => Q;
  gt: (c: string, v: string) => Q;
  lte: (c: string, v: string) => Q;
  is: (c: string, v: null) => Q;
  in: (c: string, v: string[]) => Q;
  not: (c: string, op: string, v: null) => Q;
  order: (c: string, o: { ascending: boolean }) => Q;
  range: (a: number, b: number) => PromiseLike<Result>;
};
export type DirectorySupabase = { from: (t: string) => { select: (cols: string, options?: { count: "exact" }) => Q } };

const BLOCK = 1000;
const MAX_BLOCKS = 50;
// Constraint: every read starts after the last id, so this only stops a read that never ends.
const MAX_CLIENT_BLOCKS = 500;

export async function readDirectoryClients(
  supabase: DirectorySupabase,
  studioId: string,
  archived: boolean,
): Promise<DirectorySourceClient[]> {
  const failure = archived ? "Failed to load archived clients" : "Failed to load clients";
  const out: DirectorySourceClient[] = [];
  const seen = new Set<string>();
  let afterId: string | null = null;
  for (let block = 0; block < MAX_CLIENT_BLOCKS; block += 1) {
    const res: Result = await readWithPreferredName((includePreferred) => {
      let q = supabase
        .from("clients")
        .select(`${preferredNameColumn(includePreferred)}${DIRECTORY_CLIENT_COLUMNS}`)
        .eq("studio_id", studioId)
        .eq("awaiting_first_booking", false);
      q = archived ? q.not("archived_at", "is", null) : q.is("archived_at", null);
      if (afterId !== null) q = q.gt("id", afterId);
      return q.order("id", { ascending: true }).range(0, BLOCK - 1);
    });
    if (res.error) throw new Error(failure);
    const rows = (res.data ?? []) as DirectorySourceClient[];
    if (rows.length === 0) return out;
    for (const row of rows) {
      if (seen.has(row.id)) throw new Error(failure);
      seen.add(row.id);
      out.push(row);
    }
    afterId = rows[rows.length - 1].id;
  }
  throw new Error(failure);
}

export async function readNextAppointments(
  supabase: DirectorySupabase,
  studioId: string,
  nowIso: string,
  clientIds?: readonly string[],
): Promise<Map<string, string> | null> {
  const next = new Map<string, string>();
  if (clientIds && clientIds.length === 0) return next;
  let afterId: string | null = null;
  for (let block = 0; block < MAX_BLOCKS; block += 1) {
    let q = supabase
      .from("appointments")
      .select("client_id, starts_at, id")
      .eq("studio_id", studioId)
      .eq("status", "confirmed")
      .gt("starts_at", nowIso);
    if (clientIds) q = q.in("client_id", [...clientIds]);
    if (afterId !== null) q = q.gt("id", afterId);
    // Constraint: page by the immutable id; a booking moved between blocks must not slip past a starts_at cursor.
    const res: Result = await q.order("id", { ascending: true }).range(0, BLOCK - 1);
    if (res.error) return null;
    const rows = (res.data ?? []) as Array<{ client_id: string; starts_at: string; id: string }>;
    for (const r of rows) {
      const cur = next.get(r.client_id);
      if (cur === undefined || r.starts_at < cur) next.set(r.client_id, r.starts_at);
    }
    if (rows.length < BLOCK) return next;
    afterId = rows[rows.length - 1].id;
  }
  return null;
}

export async function readCurrentIntake(
  supabase: DirectorySupabase,
  studioId: string,
  clientIds?: readonly string[],
): Promise<Map<string, IntakeStatusValue> | null> {
  const best = new Map<string, string>();
  const out = new Map<string, IntakeStatusValue>();
  if (clientIds && clientIds.length === 0) return out;
  // Constraint: the last form can disappear between reads. Revisit its position within the same row cap.
  const stride = BLOCK - 1;
  const cap = BLOCK * MAX_BLOCKS;
  let through: string | null = null;
  let offset = 0;
  let initialCount: number | null = null;
  for (let remaining = cap; remaining > 0; remaining -= stride) {
    const limit = Math.min(BLOCK, remaining);
    const atAbsoluteCutoff = remaining <= BLOCK;
    const start = atAbsoluteCutoff ? cap - limit : offset;
    // Constraint: count the last filtered page before the absolute cutoff can hide deletions behind newer inserts.
    const checkEnd = initialCount === null || remaining <= BLOCK + stride || cap - remaining + limit >= initialCount;
    let q = supabase
      .from("client_intake_forms")
      .select("client_id, status, created_at", checkEnd ? { count: "exact" } : undefined)
      .eq("studio_id", studioId)
      .is("deleted_at", null);
    if (clientIds) q = q.in("client_id", [...clientIds]);
    if (!atAbsoluteCutoff && through !== null) q = q.lte("created_at", through);
    const res: Result = await q
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(start, start + limit - 1);
    if (res.error || !Array.isArray(res.data) || res.data.length > limit) return null;
    if (checkEnd) {
      if (res.count == null || !Number.isSafeInteger(res.count) || res.count < start + res.data.length) return null;
      initialCount ??= res.count;
      // Constraint: the one-row overlap covers at most one deletion within this timestamp range.
      const excludedByTimestamp = cap - remaining - start;
      if (initialCount - excludedByTimestamp - res.count > 1) return null;
    }
    const rows = res.data as Array<{ client_id: string; status: IntakeStatusValue; created_at: string }>;
    for (const r of rows) {
      const cur = best.get(r.client_id);
      if (cur !== undefined && r.created_at <= cur) continue;
      best.set(r.client_id, r.created_at);
      out.set(r.client_id, r.status);
    }
    if (rows.length < limit) return checkEnd && res.count === start + rows.length ? out : null;
    const oldest = rows[rows.length - 1].created_at;
    if (oldest !== through) offset = 0;
    through = oldest;
    for (let i = rows.length - 2; i >= 0 && rows[i].created_at === oldest; i--) offset += 1;
  }
  return null;
}

type CountQuery = {
  eq: (c: string, v: string | boolean) => CountQuery;
  is: (c: string, v: null) => CountQuery;
  not: (c: string, op: string, v: null) => CountQuery;
} & PromiseLike<{ count: number | null; error: unknown }>;
export type DirectoryCountSupabase = {
  from: (t: string) => { select: (cols: string, o: { count: "exact"; head: true }) => CountQuery };
};

export async function readDirectoryCount(
  supabase: DirectoryCountSupabase,
  studioId: string,
  archived: boolean,
): Promise<number | null> {
  try {
    const base = supabase.from("clients").select("id", { count: "exact", head: true }).eq("studio_id", studioId).eq("awaiting_first_booking", false);
    const res = await (archived ? base.not("archived_at", "is", null) : base.is("archived_at", null));
    return res.error || typeof res.count !== "number" ? null : res.count;
  } catch {
    return null;
  }
}
