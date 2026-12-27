import { cache } from "react";

import { createClient } from "@/lib/supabase/server";
import { liveVisitCharts, type VisitChart } from "@/lib/sessions/visit-charts";
import { clientDisplayName } from "@/lib/clients/identity";
import { preferredNameColumn, readWithPreferredName } from "@/lib/clients/preferred-name-read";

export const UNFINISHED_PAGE_SIZE = 25;

export type UnfinishedVisitRow = {
  appointmentId: string;
  sessionId: string | null;
  href: string;
  clientId: string;
  clientName: string;
  startsAt: string;
  endsAt: string;
};

export type UnfinishedPage = {
  rows: UnfinishedVisitRow[];
  total: number;
  page: number;
  pageCount: number;
  pageSize: number;
};

type ApptRow = {
  id: string;
  client_id: string;
  starts_at: string;
  ends_at: string;
  client: { id: string; name: string | null; preferred_name?: string | null } | Array<{ id: string; name: string | null; preferred_name?: string | null }> | null;
  sessions: VisitChart[] | VisitChart | null;
};

export function unfinishedVisitHref(v: { appointmentId: string; clientId: string; sessionId: string | null }): string {
  return v.sessionId ? `/clients/${v.clientId}/sessions/${v.sessionId}` : `/calendar/${v.appointmentId}`;
}

export function parseUnfinishedPage(raw: string | string[] | undefined): number {
  const v = Array.isArray(raw) ? raw[0] : raw;
  const n = Number.parseInt(v ?? "", 10);
  return Number.isFinite(n) && n >= 1 ? Math.min(n, 100_000) : 1;
}

export async function loadUnfinishedPage(
  studioId: string,
  nowIso: string,
  page: number,
  practitionerId: string | null = null,
): Promise<UnfinishedPage> {
  const supabase = await createClient();
  const from = (page - 1) * UNFINISHED_PAGE_SIZE;
  const { data, error, count } = await readWithPreferredName((withPreferred) => {
    const base = supabase
      .from("appointments")
      .select(
        `id, client_id, starts_at, ends_at, client:clients!inner(id, name, ${preferredNameColumn(withPreferred)}archived_at), sessions(id, studio_id, started_at, modality, record_status, deleted_at)`,
        { count: "exact" },
      )
      .eq("studio_id", studioId);
    return (practitionerId ? base.eq("practitioner_id", practitionerId) : base)
      .eq("status", "confirmed")
      .lte("ends_at", nowIso)
      .is("client.archived_at", null)
      .eq("sessions.studio_id", studioId)
      .is("sessions.deleted_at", null)
      .order("ends_at", { ascending: false })
      .order("id", { ascending: false })
      .range(from, from + UNFINISHED_PAGE_SIZE - 1);
  });
  if (error || count == null) throw new Error("Failed to load unfinished visits");

  const rows: UnfinishedVisitRow[] = [];
  for (const a of (data ?? []) as unknown as ApptRow[]) {
    const sess = liveVisitCharts(Array.isArray(a.sessions) ? a.sessions : a.sessions ? [a.sessions] : [])[0] ?? null;
    const client = Array.isArray(a.client) ? (a.client[0] ?? null) : a.client;
    if (!client) continue;
    const visit = { appointmentId: a.id, clientId: a.client_id, sessionId: sess?.id ?? null };
    rows.push({
      ...visit,
      href: unfinishedVisitHref(visit),
      clientName: clientDisplayName(client),
      startsAt: a.starts_at,
      endsAt: a.ends_at,
    });
  }
  return { rows, total: count, page, pageCount: Math.max(1, Math.ceil(count / UNFINISHED_PAGE_SIZE)), pageSize: UNFINISHED_PAGE_SIZE };
}

export const countUnfinishedVisits = cache(async (studioId: string, nowIso: string, practitionerId: string | null = null): Promise<number> => {
  const supabase = await createClient();
  const base = supabase
    .from("appointments")
    .select("id, client:clients!inner(id)", { count: "exact", head: true })
    .eq("studio_id", studioId);
  const { error, count } = await (practitionerId ? base.eq("practitioner_id", practitionerId) : base)
    .eq("status", "confirmed")
    .lte("ends_at", nowIso)
    .is("client.archived_at", null);
  if (error || count == null) throw new Error("Failed to load unfinished visits");
  return count;
});

export const UNFINISHED_VIEW_ALL_HREF = "/dashboard/unfinished";
