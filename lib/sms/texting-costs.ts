import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { recordOpsAlert } from "@/lib/ops/alerts";
import { readTextingCost } from "./provider/twilio-usage";
import { rpcAcrossStackSignatures } from "./stack-objects";
import { subaccountKey } from "./subaccount-key";

export type CostRun = { ok: boolean; notApplied?: true; read: number; failed: number };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
type Due = { accountSid: string; month: string; through: string };

function dueReads(raw: unknown): Due[] | null {
  if (!Array.isArray(raw)) return null;
  const due: Due[] = [];
  for (const row of raw as Array<{ account_sid?: unknown; month?: unknown; through?: unknown }>) {
    if (typeof row.account_sid !== "string" || typeof row.month !== "string" || typeof row.through !== "string" || !DAY.test(row.month) || !DAY.test(row.through)) return null;
    due.push({ accountSid: row.account_sid, month: row.month, through: row.through });
  }
  return due;
}

async function readOne(admin: SupabaseClient, due: Due): Promise<boolean> {
  // Constraint: a suspended studio's number still costs its rent, so its account is read in every state.
  const key = await subaccountKey(due.accountSid, { incoming: true, admin });
  if (!key.ok) return false;
  const cost = await readTextingCost({ accountSid: due.accountSid, authToken: key.authToken }, due.month, due.through);
  if (!cost) return false;
  const saved = await rpcAcrossStackSignatures(admin, "save_studio_texting_costs", [{
    p_account_sid: due.accountSid, p_month: due.month, p_through: due.through,
    p_messages_usd: cost.messages, p_carrier_fees_usd: cost.carrierFees, p_numbers_usd: cost.numbers, p_total_usd: cost.total,
  }]);
  return saved.ok;
}

// Constraint: a cost not read stays as it was; Hone's own count of parts goes on, so the limits still hold.
export async function readTextingCosts(admin: SupabaseClient, budgetMs: number): Promise<CostRun> {
  const run: CostRun = { ok: true, read: 0, failed: 0 };
  const started = Date.now();
  const listed = await rpcAcrossStackSignatures(admin, "texting_cost_reads_due", [{ p_limit: 100 }]);
  if (!listed.ok) return listed.notApplied ? { ...run, notApplied: true } : { ...run, ok: false };
  const due = dueReads(listed.data);
  if (!due) return { ...run, ok: false };
  for (const one of due) {
    if (Date.now() - started >= budgetMs) break;
    if (await readOne(admin, one)) run.read += 1;
    else run.failed += 1;
  }
  if (run.failed > 0) {
    await recordOpsAlert({
      severity: "warning",
      event: "texting_cost_not_read",
      message: "Twilio's cost figures for some studios could not be read. Their limits go on with Hone's own count, and the reading is tried again a few hours later.",
      route: "/api/cron/sms-campaign-binding-sync",
      safeDetails: { failed: run.failed, read: run.read },
      dedupeKey: new Date().toISOString().slice(0, 10),
    });
  }
  return run;
}
