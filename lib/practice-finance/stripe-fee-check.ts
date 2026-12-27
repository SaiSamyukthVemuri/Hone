import "server-only";

import { recordOpsAlertDurably } from "@/lib/ops/alerts";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { createAdminClient } from "@/lib/supabase/admin-server";

import { checkStripeForStudio, loadStripeFees } from "./stripe-records";

export const FEE_RECORD_LATE_HOURS = 48;
const ROUTE = "lib/practice-finance/stripe-fee-check:checkAllStudios";

export type FeeCheckSummary = { studios: number; checked: number; unfinished: number; failed: number; late_payments: number; read_failed: boolean; alert_failed: number };

export async function checkAllStudios(input: { deadline: number; now?: Date }): Promise<FeeCheckSummary> {
  const now = input.now ?? new Date();
  const day = now.toISOString().slice(0, 10);
  const summary: FeeCheckSummary = { studios: 0, checked: 0, unfinished: 0, failed: 0, late_payments: 0, read_failed: false, alert_failed: 0 };
  const admin = createAdminClient();
  const alert = async (a: Omit<Parameters<typeof recordOpsAlertDurably>[0], "route">) => { if (!(await recordOpsAlertDurably({ ...a, route: ROUTE }))) summary.alert_failed += 1; };
  const settings = await admin.from("practice_finance_settings").select("studio_id, studios(timezone)").not("stripe_fees_from", "is", null)
    .order("stripe_fees_tried_at", { ascending: true, nullsFirst: true }).order("studio_id").limit(1000);
  if (settings.error) {
    summary.read_failed = true;
    await alert({ severity: "warning", event: "books_stripe_fees_read_failed", message: "The daily check of Stripe's fee records couldn't read which studios use it. No studio was checked.", dedupeKey: day });
    return summary;
  }
  const studios = (settings.data ?? []).flatMap((r) => {
    const s = (Array.isArray(r.studios) ? r.studios[0] : r.studios) as { timezone?: string } | null;
    return s?.timezone ? [{ id: r.studio_id as string, timezone: s.timezone }] : [];
  });
  summary.studios = studios.length;
  const failed = async (studio: (typeof studios)[number], reason: string) => {
    summary.failed += 1;
    await alert({ severity: "warning", event: "books_stripe_fees_check_failed", message: "Stripe's fee records couldn't be read for a studio. Books keeps showing what was read before. Payments aren't affected.", studioId: studio.id, safeDetails: { reason }, dedupeKey: `${studio.id}:${day}` });
  };
  const check = async (studio: (typeof studios)[number]) => {
    if (Date.now() >= input.deadline) { summary.unfinished += 1; return; }
    // Constraint: noted before it is tried, so no way of failing keeps a studio first in line.
    const tried = await admin.from("practice_finance_settings").update({ stripe_fees_tried_at: now.toISOString() }).eq("studio_id", studio.id);
    if (tried.error) throw new Error("books_stripe_fees_turn_unrecorded");
    const result = await checkStripeForStudio(studio, { deadline: input.deadline, now });
    if (!result.ok) return failed(studio, result.failure ?? "unknown");
    summary.checked += 1;
    if (!result.complete) { summary.unfinished += 1; return; }
    if (result.changed > 0) await alert({ severity: "warning", event: "books_stripe_fees_record_changed", message: "Stripe reports other amounts for records Books already holds. The stored records were kept.", studioId: studio.id, safeDetails: { records: result.changed }, dedupeKey: `${studio.id}:${day}` });
    const loaded = await loadStripeFees(admin, studio, inferStripeLivemode());
    if (!loaded) return failed(studio, "read_failed");
    const waiting = new Set(loaded.book.pending.map((p) => p.id));
    const late = loaded.payments.filter((p) => waiting.has(p.id) && Date.parse(p.paidAt) < now.getTime() - FEE_RECORD_LATE_HOURS * 3_600_000).length;
    if (late > 0) {
      summary.late_payments += late;
      await alert({ severity: "warning", event: "books_stripe_fee_record_missing", message: `${late} card payment${late === 1 ? " has" : "s have"} had no Stripe fee record for more than ${FEE_RECORD_LATE_HOURS} hours. Books shows ${late === 1 ? "it" : "them"} as pending.`, studioId: studio.id, safeDetails: { payments: late }, dedupeKey: `${studio.id}:${day}` });
    }
  };
  for (const studio of studios) {
    try {
      await check(studio);
    } catch {
      await failed(studio, "unexpected");
    }
  }
  return summary;
}
