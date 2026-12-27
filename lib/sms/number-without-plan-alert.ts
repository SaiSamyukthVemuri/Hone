import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { recordOpsAlert } from "@/lib/ops/alerts";
import { costsWithoutPlan, readPaidNumbers } from "./paid-numbers";

const ROUTE = "/api/cron/sms-campaign-binding-sync";

export type NumberCheck = { ok: boolean; without_plan: number; unread: number };

// Constraint: one mail a month for each number, for as long as it costs; nothing is given back here.
export async function alertNumbersWithoutPlan(admin: SupabaseClient, now: Date = new Date()): Promise<NumberCheck> {
  const numbers = await readPaidNumbers(admin);
  if (!numbers) return { ok: false, without_plan: 0, unread: 0 };
  const costing = numbers.filter(costsWithoutPlan);
  for (const number of costing) {
    await recordOpsAlert({
      severity: "critical",
      event: "sms_number_without_plan",
      message: number.studioId
        ? "A studio's own texting number goes on costing Hone money, and the studio has no plan. Its texts have stopped. Look at /admin/texting and decide whether to give the number back. Hone gives nothing back by itself."
        : "The texting account of a deleted studio still costs Hone money for a number. Look at /admin/texting and give the number back in Twilio's Console. Hone gives nothing back by itself.",
      studioId: null,
      route: ROUTE,
      safeDetails: { studio_id: number.studioId, account: number.account },
      dedupeKey: `${number.account}:${now.toISOString().slice(0, 7)}`,
    });
  }
  const unread = numbers.filter((number) => number.standing !== "studio_deleted" && number.plan === "unreadable").length;
  if (unread > 0) {
    await recordOpsAlert({
      severity: "warning",
      event: "sms_number_plan_not_read",
      message: "Hone could not read whether some studios with a number of their own still have a plan. It tries again at the next check.",
      route: ROUTE,
      safeDetails: { unread },
      dedupeKey: now.toISOString().slice(0, 10),
    });
  }
  return { ok: unread === 0, without_plan: costing.length, unread };
}
