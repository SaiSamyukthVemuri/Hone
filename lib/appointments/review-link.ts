import { createClient } from "@/lib/supabase/server";
import { classifyForCheck, type OpenAppointment, type PractitionerLite } from "@/lib/appointments/check-practitioner";

type Db = Awaited<ReturnType<typeof createClient>>;
export const CANDIDATE_LIMIT = 50;
export const SESSION_PAGE = 100;
export const MAX_SESSION_PAGES = 10;
export const MAX_CANDIDATE_IDS = 2 * (CANDIDATE_LIMIT - 1);
const SELECT_FULL = "id, starts_at, practitioner_id, created_by_practitioner_id, sessions(performed_by_practitioner_id, started_at, deleted_at)";

export async function shouldShowReviewLink(studioId: string, client?: Db): Promise<boolean> {
  const supabase = client ?? (await createClient());
  const pracRes = await supabase.from("practitioners").select("id, role, active, display_name, email").eq("studio_id", studioId);
  if (pracRes.error) return true;
  const practitioners: PractitionerLite[] = (pracRes.data ?? []).map((p) => ({
    id: p.id as string,
    role: p.role as string,
    active: p.active === true,
    displayName: (p.display_name as string) ?? "",
    email: (p.email as string | null) ?? null,
  }));
  const active = practitioners.filter((p) => p.active);
  if (active.length > 1) return true;
  const soleId = active[0]?.id ?? null;

  const none = await supabase
    .from("appointments")
    .select("id", { count: "exact", head: true })
    .eq("studio_id", studioId)
    .eq("status", "confirmed")
    .is("practitioner_id", null);
  if (none.error || (none.count ?? 0) > 0) return true;

  const inactiveIds = practitioners.filter((p) => !p.active).map((p) => p.id);
  if (inactiveIds.length > 0) {
    const left = await supabase
      .from("appointments")
      .select("id", { count: "exact", head: true })
      .eq("studio_id", studioId)
      .eq("status", "confirmed")
      .in("practitioner_id", inactiveIds);
    if (left.error || (left.count ?? 0) > 0) return true;
  }

  const ids = new Set<string>();
  let cursor: string | null = null;
  for (let page = 0; ; page++) {
    if (page >= MAX_SESSION_PAGES) return true;
    let q = supabase
      .from("sessions")
      .select("appointment_id")
      .eq("studio_id", studioId)
      .is("deleted_at", null)
      .not("performed_by_practitioner_id", "is", null)
      .not("appointment_id", "is", null);
    if (soleId) q = q.neq("performed_by_practitioner_id", soleId);
    if (cursor) q = q.gt("appointment_id", cursor);
    const sres = await q.order("appointment_id", { ascending: true }).limit(SESSION_PAGE);
    if (sres.error) return true;
    const hit = [...new Set(((sres.data ?? []) as unknown as { appointment_id: string }[]).map((r) => r.appointment_id))];
    for (let i = 0; i < hit.length; i += CANDIDATE_LIMIT) {
      const chunk = hit.slice(i, i + CANDIDATE_LIMIT);
      const conf = await supabase
        .from("appointments")
        .select("id")
        .eq("studio_id", studioId)
        .eq("status", "confirmed")
        .not("practitioner_id", "is", null)
        .in("id", chunk);
      if (conf.error) return true;
      for (const row of (conf.data ?? []) as unknown as { id: string }[]) ids.add(row.id);
      if (ids.size >= CANDIDATE_LIMIT) return true;
    }
    if ((sres.data ?? []).length < SESSION_PAGE) break;
    cursor = hit.length ? hit[hit.length - 1]! : cursor;
    if (!cursor) return true;
  }

  if (soleId) {
    const r = await supabase
      .from("appointments")
      .select("id, sessions!inner(performed_by_practitioner_id)")
      .eq("studio_id", studioId)
      .eq("status", "confirmed")
      .not("practitioner_id", "is", null)
      .is("sessions.deleted_at", null)
      .not("sessions.performed_by_practitioner_id", "is", null)
      .neq("practitioner_id", soleId)
      .eq("sessions.performed_by_practitioner_id", soleId)
      .limit(CANDIDATE_LIMIT);
    if (r.error) return true;
    const rows = (r.data ?? []) as unknown as { id: string }[];
    if (rows.length >= CANDIDATE_LIMIT) return true;
    for (const row of rows) ids.add(row.id);
  }
  if (ids.size === 0) return false;

  const res = await supabase.from("appointments").select(SELECT_FULL).eq("studio_id", studioId).eq("status", "confirmed").in("id", [...ids]);
  if (res.error) return true;
  const rows = (res.data ?? []) as unknown as {
    id: string;
    starts_at: string;
    practitioner_id: string | null;
    created_by_practitioner_id: string | null;
    sessions: { performed_by_practitioner_id: string | null; started_at: string | null; deleted_at: string | null }[] | null;
  }[];
  const open: OpenAppointment[] = rows.map((r) => {
    const live = (r.sessions ?? []).filter((x) => x.deleted_at === null || x.deleted_at === undefined);
    const starts = live.map((x) => x.started_at).filter((x): x is string => !!x).sort();
    return {
      id: r.id,
      startsAt: r.starts_at,
      practitionerId: r.practitioner_id,
      createdByPractitionerId: r.created_by_practitioner_id,
      performedBy: live.map((x) => x.performed_by_practitioner_id).filter((x): x is string => !!x),
      linkedSessionCount: live.length,
      treatmentStartedAt: starts[0] ?? null,
    };
  });
  return classifyForCheck(open, practitioners, new Date()).length > 0;
}
