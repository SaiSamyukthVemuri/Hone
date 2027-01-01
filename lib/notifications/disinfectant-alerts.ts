import "server-only";
import { dbErrorCode, thrownErrorClass } from "@/lib/logging/error-class";
import { addDays } from "@/lib/booking/tz";
import { safeLog } from "@/lib/logging/safe-log";
import type { createClient } from "@/lib/supabase/server";
import {
  disinfectantDueStatus,
  daysBetween,
} from "@/lib/record-keeping/disinfectant-status";
import { disinfectantNoticeHref } from "@/lib/record-keeping/disinfectant-focus";

export const DISINFECTANT_NOTICE_LIMIT = 500;

export type DisinfectantNoticeState = "due_tomorrow" | "due_today" | "overdue";

const STAGES: Record<DisinfectantNoticeState, { tone: "info" | "warning" | "danger"; stage: string; title: (daysOverdue: number) => string }> = {
  due_tomorrow: { tone: "info", stage: "Due tomorrow", title: () => "Disinfectant replacement due tomorrow." },
  due_today: { tone: "warning", stage: "Due today", title: () => "Disinfectant replacement due today." },
  overdue: {
    tone: "danger",
    stage: "Overdue",
    title: (days) => `Disinfectant replacement overdue by ${days} ${days === 1 ? "day" : "days"}.`,
  },
};

export type DisinfectantNotice = {
  id: string;
  recordId: string;
  state: DisinfectantNoticeState;
  tone: "info" | "warning" | "danger";
  stage: string;
  title: string;
  contextLabel: string;
  dueDate: string;
  daysOverdue: number;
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
    const state = disinfectantDueStatus(r, today);
    if (state !== "overdue" && state !== "due_today" && state !== "due_tomorrow") continue;
    const dueDate = (r.discard_due_date ?? "").slice(0, 10);
    const daysOverdue = Math.max(0, daysBetween(dueDate, today));
    const { tone, stage, title } = STAGES[state];
    notices.push({
      id: `disinfectant:${r.id}`,
      recordId: r.id,
      state,
      tone,
      stage,
      title: title(daysOverdue),
      contextLabel: r.disinfectant_name?.trim() || "Disinfectant",
      dueDate,
      daysOverdue,
      href: disinfectantNoticeHref(r.id),
      actionLabel: "Review disinfectant records",
    });
  }
  const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  notices.sort((a, b) => order(a.dueDate, b.dueDate) || order(a.recordId, b.recordId));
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
      .lte("discard_due_date", addDays(todayYmd.slice(0, 10), 1))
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
