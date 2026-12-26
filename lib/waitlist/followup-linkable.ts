import type { SupabaseClient } from "@supabase/supabase-js";
import type { FollowUpRow } from "./followups-owner";

export type LinkableAppointment = { id: string; label: string };
export type LinkableList = { items: LinkableAppointment[]; more: boolean };

export const CAP_APPOINTMENTS = 10;
const ID_CHUNK = 50;
const PARALLEL = 10;

const chunks = <T,>(xs: readonly T[], n: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
};

async function readRowsByChunk<T>(
  ids: readonly string[],
  read: (part: string[]) => PromiseLike<{ data: T[] | null; error: unknown }>,
): Promise<T[] | null> {
  const rows: T[] = [];
  for (const batch of chunks(chunks(ids, ID_CHUNK), PARALLEL)) {
    const results = await Promise.all(batch.map(read));
    for (const { data, error } of results) {
      if (error || !Array.isArray(data)) return null;
      rows.push(...data);
    }
  }
  return rows;
}

export async function loadLinkableAppointments(
  db: SupabaseClient,
  studioId: string,
  rows: readonly FollowUpRow[],
  timeZone: string,
  now: Date = new Date(),
): Promise<Map<string, LinkableList>> {
  const out = new Map<string, LinkableList>();
  const open = rows.filter((r) => r.status === "open");
  if (open.length === 0) return out;
  try {
    const entries = await readRowsByChunk<{ id?: unknown; email?: unknown }>(
      open.map((r) => r.entryId),
      (part) => db.from("new_client_waitlist_entries").select("id,email").eq("studio_id", studioId).in("id", part),
    );
    if (entries === null) return out;
    const emailByEntry = new Map<string, string>();
    for (const e of entries) {
      if (typeof e.id === "string" && typeof e.email === "string" && e.email.trim()) emailByEntry.set(e.id, e.email.trim().toLowerCase());
    }
    const emails = [...new Set(emailByEntry.values())];
    if (emails.length === 0) return out;
    const clients = await readRowsByChunk<{ id?: unknown; normalized_email?: unknown }>(
      emails,
      (part) => db.from("clients").select("id,normalized_email").eq("studio_id", studioId).in("normalized_email", part),
    );
    if (clients === null) return out;
    const clientIdsByEmail = new Map<string, string[]>();
    for (const c of clients) {
      if (typeof c.id !== "string" || typeof c.normalized_email !== "string") continue;
      const k = c.normalized_email;
      clientIdsByEmail.set(k, [...(clientIdsByEmail.get(k) ?? []), c.id]);
    }
    const allClientIds = [...new Set([...clientIdsByEmail.values()].flat())];
    if (allClientIds.length === 0) return out;
    const apptsByClient = new Map<string, { appts: Array<{ id: string; starts_at: string; created_at: string }>; more: boolean }>();
    for (const part of chunks(allClientIds, PARALLEL)) {
      const results = await Promise.all(
        part.map((clientId) =>
          db
            .from("appointments")
            .select("id,client_id,starts_at,created_at,status")
            .eq("studio_id", studioId)
            .eq("client_id", clientId)
            .neq("status", "cancelled")
            .gte("starts_at", new Date(now.getTime() - 86_400_000).toISOString())
            .order("created_at", { ascending: false })
            .order("id", { ascending: false })
            .limit(CAP_APPOINTMENTS + 1),
        ),
      );
      results.forEach((res, idx) => {
        if (res.error || !Array.isArray(res.data)) return;
        const got = (res.data as Array<{ id?: unknown; starts_at?: unknown; created_at?: unknown }>).flatMap((a) =>
          typeof a.id === "string" && typeof a.starts_at === "string" && typeof a.created_at === "string"
            ? [{ id: a.id, starts_at: a.starts_at, created_at: a.created_at }]
            : [],
        );
        apptsByClient.set(part[idx], { appts: got.slice(0, CAP_APPOINTMENTS), more: res.data.length > CAP_APPOINTMENTS });
      });
    }
    const fmt = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    for (const r of open) {
      const email = emailByEntry.get(r.entryId);
      const reads = (email ? (clientIdsByEmail.get(email) ?? []) : []).map((id) => apptsByClient.get(id));
      const all = reads.flatMap((x) => x?.appts ?? []).sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));
      const more = reads.some((x) => x?.more) || all.length > CAP_APPOINTMENTS;
      const mine = all.slice(0, CAP_APPOINTMENTS).map((a) => ({ id: a.id, label: fmt.format(new Date(a.starts_at)) }));
      if (mine.length > 0) out.set(r.followupId, { items: mine, more });
    }
  } catch {
  }
  return out;
}
