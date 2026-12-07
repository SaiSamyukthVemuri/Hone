import "server-only";
import { dbErrorCode, thrownErrorClass } from "@/lib/logging/error-class";
import { safeLog } from "@/lib/logging/safe-log";
import type { createClient } from "@/lib/supabase/server";
import {
  disinfectantDueStatus,
  daysBetween,
} from "@/lib/record-keeping/disinfectant-status";
import { disinfectantNoticeHref } from "@/lib/record-keeping/disinfectant-focus";

export type OverdueDisinfectantAlert = {
  id: string;
  recordId: string;
  title: string;
  body: string;
  contextLabel: string;
  dueDate: string;
  daysOverdue: number;
  daysOverdueText: string;
  severity: "warning";
  href: string;
  actionLabel: string;
};

type DisinfectantRow = {
  id: string;
  disinfectant_name: string | null;
  discard_due_date: string | null;
  date_discarded: string | null;
};

export function computeOverdueDisinfectantAlerts(
  records: ReadonlyArray<DisinfectantRow>,
  todayYmd: string,
): OverdueDisinfectantAlert[] {
  const today = todayYmd.slice(0, 10);
  const alerts: OverdueDisinfectantAlert[] = [];
  for (const r of records) {
    if (disinfectantDueStatus(r, today) !== "overdue") continue;
    const dueDate = (r.discard_due_date ?? "").slice(0, 10);
    const daysOverdue = daysBetween(dueDate, today);
    alerts.push({
      id: `disinfectant-overdue:${r.id}`,
      recordId: r.id,
      title: "Replace disinfectant now",
      body: "A disinfectant record is overdue for replacement.",
      contextLabel: r.disinfectant_name?.trim() || "Disinfectant",
      dueDate,
      daysOverdue,
      daysOverdueText:
        daysOverdue === 1 ? "1 day overdue" : `${daysOverdue} days overdue`,
      severity: "warning",
      href: disinfectantNoticeHref(r.id),
      actionLabel: "Review disinfectant records",
    });
  }
  alerts.sort(
    (a, b) =>
      b.daysOverdue - a.daysOverdue ||
      (a.recordId < b.recordId ? -1 : a.recordId > b.recordId ? 1 : 0),
  );
  return alerts;
}

export type OverdueDisinfectantCheck =
  | { status: "ok"; alerts: OverdueDisinfectantAlert[] }
  // The read FAILED. This is not "nothing overdue": a safety reminder must not go
  // quiet because a query errored, so callers say the dates could not be checked.
  | { status: "unavailable" };

export async function checkOverdueDisinfectantAlerts(
  supabase: Awaited<ReturnType<typeof createClient>>,
  studioId: string,
  todayYmd: string,
  limit = 500,
): Promise<OverdueDisinfectantCheck> {
  try {
    const { data, error } = await supabase
      .from("record_keeping_disinfectants")
      .select("id, disinfectant_name, discard_due_date, date_discarded")
      .eq("studio_id", studioId)
      .is("date_discarded", null)
      .not("discard_due_date", "is", null)
      .order("discard_due_date", { ascending: true })
      .limit(limit);
    if (error) {
      safeLog.warn("[disinfectant-check]", { event: "disinfectant_check_unavailable", code: dbErrorCode(error) });
      return { status: "unavailable" };
    }
    return { status: "ok", alerts: computeOverdueDisinfectantAlerts((data ?? []) as DisinfectantRow[], todayYmd) };
  } catch (thrown) {
    safeLog.warn("[disinfectant-check]", { event: "disinfectant_check_unavailable", code: thrownErrorClass(thrown) });
    return { status: "unavailable" };
  }
}

export async function loadOverdueDisinfectantAlerts(
  supabase: Awaited<ReturnType<typeof createClient>>,
  studioId: string,
  todayYmd: string,
  limit = 500,
): Promise<OverdueDisinfectantAlert[]> {
  const r = await checkOverdueDisinfectantAlerts(supabase, studioId, todayYmd, limit);
  return r.status === "ok" ? r.alerts : [];
}
