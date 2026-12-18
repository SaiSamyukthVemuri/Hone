import "server-only";
import { dbErrorCode, thrownErrorClass } from "@/lib/logging/error-class";
import { safeLog } from "@/lib/logging/safe-log";
import type { createClient } from "@/lib/supabase/server";
import {
  disinfectantDueStatus,
  daysBetween,
} from "@/lib/record-keeping/disinfectant-status";
import { disinfectantNoticeHref } from "@/lib/record-keeping/disinfectant-focus";

export const DISINFECTANT_NOTICE_LIMIT = 500;

export type DisinfectantNoticeState = "due_today" | "overdue";

export type DisinfectantNotice = {
  id: string;
  recordId: string;
  state: DisinfectantNoticeState;
  tone: "warning" | "danger";
  title: string;
  body: string;
  contextLabel: string;
  dueDate: string;
  daysOverdue: number;
  statusText: string;
  href: string;
  actionLabel: string;
};

type DisinfectantRow = {
  id: string;
  disinfectant_name: string | null;
  discard_due_date: string | null;
  date_discarded: string | null;
};

export function computeDisinfectantNotices(
  records: ReadonlyArray<DisinfectantRow>,
  todayYmd: string,
): DisinfectantNotice[] {
  const today = todayYmd.slice(0, 10);
  const notices: DisinfectantNotice[] = [];
  for (const r of records) {
    const status = disinfectantDueStatus(r, today);
    if (status !== "overdue" && status !== "due_today") continue;
    const dueDate = (r.discard_due_date ?? "").slice(0, 10);
    const daysOverdue = status === "overdue" ? daysBetween(dueDate, today) : 0;
    const overdue = status === "overdue";
    notices.push({
      id: `disinfectant:${r.id}`,
      recordId: r.id,
      state: status,
      tone: overdue ? "danger" : "warning",
      title: overdue ? "Replace disinfectant now" : "Disinfectant replacement due today.",
      body: overdue
        ? "A disinfectant record is overdue for replacement."
        : "A disinfectant record is due for replacement today.",
      contextLabel: r.disinfectant_name?.trim() || "Disinfectant",
      dueDate,
      daysOverdue,
      statusText: !overdue
        ? "Due today"
        : daysOverdue === 1
          ? "1 day overdue"
          : `${daysOverdue} days overdue`,
      href: disinfectantNoticeHref(r.id),
      actionLabel: "Review disinfectant records",
    });
  }
  notices.sort(
    (a, b) =>
      b.daysOverdue - a.daysOverdue ||
      (a.recordId < b.recordId ? -1 : a.recordId > b.recordId ? 1 : 0),
  );
  return notices;
}

export type DisinfectantNoticeCheck =
  | { status: "ok"; alerts: DisinfectantNotice[] }
  | { status: "unavailable" };

export async function checkDisinfectantNotices(
  supabase: Awaited<ReturnType<typeof createClient>>,
  studioId: string,
  todayYmd: string,
  limit = DISINFECTANT_NOTICE_LIMIT,
): Promise<DisinfectantNoticeCheck> {
  try {
    const { data, error } = await supabase
      .from("record_keeping_disinfectants")
      .select("id, disinfectant_name, discard_due_date, date_discarded")
      .eq("studio_id", studioId)
      .is("date_discarded", null)
      .not("discard_due_date", "is", null)
      .lte("discard_due_date", todayYmd.slice(0, 10))
      .order("discard_due_date", { ascending: true })
      .limit(limit);
    if (error) {
      safeLog.warn("[disinfectant-check]", { event: "disinfectant_check_unavailable", code: dbErrorCode(error) });
      return { status: "unavailable" };
    }
    return { status: "ok", alerts: computeDisinfectantNotices((data ?? []) as DisinfectantRow[], todayYmd) };
  } catch (thrown) {
    safeLog.warn("[disinfectant-check]", { event: "disinfectant_check_unavailable", code: thrownErrorClass(thrown) });
    return { status: "unavailable" };
  }
}

export async function loadDisinfectantNotices(
  supabase: Awaited<ReturnType<typeof createClient>>,
  studioId: string,
  todayYmd: string,
  limit = DISINFECTANT_NOTICE_LIMIT,
): Promise<DisinfectantNotice[]> {
  const r = await checkDisinfectantNotices(supabase, studioId, todayYmd, limit);
  return r.status === "ok" ? r.alerts : [];
}
