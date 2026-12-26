import { formatInZone, type ZonedFormat } from "@/lib/booking/tz";

export const LAST_VISIT_DEFINITION =
  "the later of the newest live non-void session start and the newest completed appointment start, both not in the future";

type Row = Record<string, string>;
type ClientVisits = { id: string; session: Row[]; appointment: Row[] };
type Builder = PromiseLike<{ data: ClientVisits[] | null; error: unknown }> & {
  eq: (c: string, v: string) => Builder;
  neq: (c: string, v: string) => Builder;
  lte: (c: string, v: string) => Builder;
  gte: (c: string, v: string) => Builder;
  lt: (c: string, v: string) => Builder;
  is: (c: string, v: null) => Builder;
  in: (c: string, v: string[]) => Builder;
  order: (c: string, o: { ascending: boolean; referencedTable?: string }) => Builder;
  limit: (n: number, o: { referencedTable: string }) => Builder;
  range: (a: number, b: number) => PromiseLike<{ data: Row[] | null; error: unknown }>;
};
export type LastVisitSupabase = { from: (t: string) => { select: (cols: string) => Builder } };

const BLOCK = 1000;
const MAX_BLOCKS = 10;
export const RECENT_WINDOW_DAYS = 365;

export type LastVisitResult = { ok: true; value: Map<string, string> } | { ok: false };

async function newestPerClient(
  page: (from: number, to: number) => PromiseLike<{ data: Row[] | null; error: unknown }>,
  timeColumn: string,
  maxBlocks: number = MAX_BLOCKS,
): Promise<Map<string, string> | null> {
  const out = new Map<string, string>();
  for (let block = 0; block < maxBlocks; block += 1) {
    const { data, error } = await page(block * BLOCK, block * BLOCK + BLOCK - 1);
    if (error) return null;
    const rows = data ?? [];
    for (const r of rows) {
      const cur = out.get(r.client_id);
      if (cur === undefined || r[timeColumn] > cur) out.set(r.client_id, r[timeColumn]);
    }
    if (rows.length < BLOCK) return out;
  }
  return null;
}

type Window = { from: string | null; before: string | null };

async function newestInWindow(
  supabase: LastVisitSupabase,
  studioId: string,
  ids: readonly string[] | null,
  nowIso: string,
  w: Window,
  maxBlocks: number = MAX_BLOCKS,
): Promise<Map<string, string> | null> {
  const [sessions, appointments] = await Promise.all([
    newestPerClient(
      (from, to) => {
        let q = supabase
          .from("sessions")
          .select("client_id, started_at")
          .eq("studio_id", studioId)
          .is("deleted_at", null)
          .neq("record_status", "void")
          .lte("started_at", nowIso);
        if (ids) q = q.in("client_id", [...ids]);
        if (w.from) q = q.gte("started_at", w.from);
        if (w.before) q = q.lt("started_at", w.before);
        return q.order("started_at", { ascending: false }).order("id", { ascending: true }).range(from, to);
      },
      "started_at",
      maxBlocks,
    ),
    newestPerClient(
      (from, to) => {
        let q = supabase
          .from("appointments")
          .select("client_id, starts_at")
          .eq("studio_id", studioId)
          .eq("status", "completed")
          .lte("starts_at", nowIso);
        if (ids) q = q.in("client_id", [...ids]);
        if (w.from) q = q.gte("starts_at", w.from);
        if (w.before) q = q.lt("starts_at", w.before);
        return q.order("starts_at", { ascending: false }).order("id", { ascending: true }).range(from, to);
      },
      "starts_at",
      maxBlocks,
    ),
  ]);
  if (sessions === null || appointments === null) return null;
  const out = new Map<string, string>();
  for (const m of [sessions, appointments]) {
    for (const [id, at] of m) {
      const cur = out.get(id);
      if (cur === undefined || at > cur) out.set(id, at);
    }
  }
  return out;
}

const VISIT_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

export async function readLastVisits(
  supabase: LastVisitSupabase,
  studioId: string,
  clientIds: readonly string[],
  nowIso: string,
): Promise<LastVisitResult> {
  const ids = [...new Set(clientIds)];
  if (ids.length === 0) return { ok: true, value: new Map() };

  const now = Date.parse(nowIso);
  const cutoff = now - RECENT_WINDOW_DAYS * 86_400_000;
  const windowStart = new Date(cutoff).toISOString();

  async function readWindow(requested: string[], period: "recent" | "older") {
    const query = supabase.from("clients")
      .select(`id, session:sessions!sessions_client_same_studio_fk(started_at),
        appointment:appointments!appointments_client_same_studio_fk(starts_at)`)
      .eq("studio_id", studioId)
      .in("id", requested)
      .eq("session.studio_id", studioId)
      .is("session.deleted_at", null)
      .neq("session.record_status", "void")
      .lte("session.started_at", nowIso)
      .eq("appointment.studio_id", studioId)
      .eq("appointment.status", "completed")
      .lte("appointment.starts_at", nowIso);
    const bounded = period === "recent"
      ? query.gte("session.started_at", windowStart).gte("appointment.starts_at", windowStart)
      : query.lt("session.started_at", windowStart).lt("appointment.starts_at", windowStart);
    const { data, error } = await bounded
      .order("started_at", { referencedTable: "session", ascending: false })
      .order("id", { referencedTable: "session", ascending: true })
      .limit(1, { referencedTable: "session" })
      .order("starts_at", { referencedTable: "appointment", ascending: false })
      .order("id", { referencedTable: "appointment", ascending: true })
      .limit(1, { referencedTable: "appointment" });
    if (error || !Array.isArray(data) || data.length !== requested.length) return null;

    const pending = new Set(requested);
    const visits = new Map<string, string>();
    for (const row of data) {
      if (!pending.delete(row?.id)) return null;
      for (const [rows, column] of [[row.session, "started_at"], [row.appointment, "starts_at"]] as const) {
        if (!Array.isArray(rows) || rows.length > 1) return null;
        if (!rows.length) continue;
        const at = rows[0]?.[column];
        if (typeof at !== "string" || !VISIT_TIMESTAMP.test(at)) return null;
        const time = Date.parse(at);
        if (!Number.isFinite(time) || time > now) return null;
        if (period === "recent" ? time < cutoff : time >= cutoff) return null;
        const previous = visits.get(row.id);
        if (!previous || at > previous) visits.set(row.id, at);
      }
    }
    return visits;
  }

  const recent = await readWindow(ids, "recent").catch(() => null);
  if (recent === null) return { ok: false };
  const missing = ids.filter((id) => !recent.has(id));
  if (missing.length === 0) return { ok: true, value: recent };

  const older = await readWindow(missing, "older").catch(() => null);
  if (older === null) return { ok: false };
  for (const [id, at] of older) recent.set(id, at);
  return { ok: true, value: recent };
}

export const WHOLE_MAX_BLOCKS = 30;

export async function readAllLastVisits(
  supabase: LastVisitSupabase,
  studioId: string,
  nowIso: string,
): Promise<LastVisitResult> {
  const all = await newestInWindow(supabase, studioId, null, nowIso, { from: null, before: null }, WHOLE_MAX_BLOCKS);
  return all === null ? { ok: false } : { ok: true, value: all };
}

function formatOrUtc(iso: string, timeZone: string, opts: ZonedFormat): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  try {
    return formatInZone(at, timeZone, "en-US", opts);
  } catch {
    return formatInZone(at, "UTC", "en-US", opts);
  }
}

export function formatStudioDate(iso: string, timeZone: string): string {
  return formatOrUtc(iso, timeZone, { month: "short", day: "numeric", year: "numeric" });
}

export function formatStudioDateTime(iso: string, timeZone: string): string {
  return formatOrUtc(iso, timeZone, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
}
