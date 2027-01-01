import { tallyItems, type BatchProgress, type ItemRow } from "./over-invite-progress";

export const BATCHES_SHOWN = 10;
const READ_PAGE = 1000;
const MAX_GROUPED_ITEMS = 200;

type Row = Record<string, unknown>;
type Result = PromiseLike<{ data: Row[] | null; error: unknown }>;
type One = PromiseLike<{ data: Row | null; error: unknown }>;
export type Query = Result & {
  select: (columns: string) => Query;
  eq: (column: string, value: unknown) => Query;
  in: (column: string, values: readonly unknown[]) => Query;
  order: (column: string, options?: { ascending: boolean }) => Query;
  limit: (count: number) => Query;
  range: (from: number, to: number) => Query;
  maybeSingle: () => One;
};
export type Reader = { from: (table: string) => Query };
export const asReader = (client: unknown): Reader => client as Reader;

export type ShownBatch = { id: string; confirmed_at: string; quantity: number; fit_shown: number; live_shown: number };

export async function loadShownBatches(db: Reader, studioId: string): Promise<ShownBatch[] | null> {
  const { data, error } = await db
    .from("waitlist_invitation_batches")
    .select("id,confirmed_at,quantity,fit_shown,live_shown")
    .eq("studio_id", studioId)
    .order("confirmed_at", { ascending: false })
    .limit(BATCHES_SHOWN);
  return error || !data ? null : (data as ShownBatch[]);
}

export async function loadBatchItems(db: Reader, studioId: string, batchId: string): Promise<ItemRow[] | null> {
  const rows: ItemRow[] = [];
  for (let from = 0; ; from += READ_PAGE) {
    const { data, error } = await db
      .from("waitlist_invitation_batch_items")
      .select("state,reason_class,issued_at")
      .eq("studio_id", studioId)
      .eq("batch_id", batchId)
      .order("id", { ascending: true })
      .range(from, from + READ_PAGE - 1);
    if (error || !data) return null;
    rows.push(...(data as ItemRow[]));
    if (data.length < READ_PAGE) return rows;
  }
}

type BatchWithProgress = ShownBatch & { progress: BatchProgress };

export async function loadShownProgress(db: Reader, studioId: string): Promise<BatchWithProgress[] | null> {
  const batches = await loadShownBatches(db, studioId);
  if (!batches) return null;
  const total = batches.reduce((n, batch) => n + batch.quantity, 0);
  if (batches.length <= 1 || total > MAX_GROUPED_ITEMS) {
    const result: BatchWithProgress[] = [];
    for (const batch of batches) {
      const rows = await loadBatchItems(db, studioId, batch.id);
      if (!rows) return null;
      result.push({ ...batch, progress: tallyItems(rows) });
    }
    return result;
  }

  const ids = batches.map((batch) => batch.id);
  const grouped = new Map<string, ItemRow[]>(ids.map((id) => [id, []]));
  for (let from = 0; ; from += READ_PAGE) {
    const { data, error } = await db
      .from("waitlist_invitation_batch_items")
      .select("batch_id,state,reason_class,issued_at")
      .eq("studio_id", studioId)
      .in("batch_id", ids)
      .order("id", { ascending: true })
      .range(from, from + READ_PAGE - 1);
    if (error || !data) return null;
    for (const row of data as (ItemRow & { batch_id: string })[]) {
      const rows = grouped.get(row.batch_id);
      if (!rows) return null;
      rows.push(row);
    }
    if (data.length < READ_PAGE) break;
  }
  const now = Date.now();
  return batches.map((batch) => ({ ...batch, progress: tallyItems(grouped.get(batch.id)!, now) }));
}

export async function loadRefusedTargets(db: Reader, studioId: string): Promise<{ entryId: string; itemId: string }[] | null> {
  const shown = await loadShownBatches(db, studioId);
  if (shown === null) return null;
  if (shown.length === 0) return [];
  const out: { entryId: string; itemId: string }[] = [];
  for (let from = 0; ; from += READ_PAGE) {
    const { data, error } = await db
      .from("waitlist_invitation_batch_items")
      .select("id,entry_id")
      .eq("studio_id", studioId)
      .in("batch_id", shown.map((b) => b.id))
      .eq("state", "failed")
      .eq("reason_class", "delivery_refused")
      .order("id", { ascending: true })
      .range(from, from + READ_PAGE - 1);
    if (error) return null;
    for (const r of data ?? []) out.push({ entryId: String(r.entry_id), itemId: String(r.id) });
    if (!data || data.length < READ_PAGE) return out;
  }
}

export async function loadUnknownTargets(db: Reader, studioId: string): Promise<{ entryId: string; itemId: string }[] | null> {
  const shown = await loadShownBatches(db, studioId);
  if (shown === null) return null;
  if (shown.length === 0) return [];
  const ids = shown.map((b) => b.id);
  const out: { entryId: string; itemId: string }[] = [];
  const kinds: [string, string | null][] = [["unknown", null], ["failed", "delivery_unknown"]];
  for (const [state, reason] of kinds) {
    for (let from = 0; ; from += READ_PAGE) {
      let q = db.from("waitlist_invitation_batch_items").select("id,entry_id").eq("studio_id", studioId).in("batch_id", ids).eq("state", state);
      if (reason) q = q.eq("reason_class", reason);
      const { data, error } = await q.order("id", { ascending: true }).range(from, from + READ_PAGE - 1);
      if (error) return null;
      for (const r of data ?? []) out.push({ entryId: String(r.entry_id), itemId: String(r.id) });
      if (!data || data.length < READ_PAGE) break;
    }
  }
  return out;
}
