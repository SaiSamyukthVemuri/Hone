import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { PaymentCurrency } from "@/lib/billing/payment-jurisdiction";
import { getStudioPaymentJurisdiction } from "@/lib/billing/payment-jurisdiction-server";
import { addDays, localDateString, utcInstantFromLocal } from "@/lib/booking/tz";
import { chunkIds } from "@/lib/dashboard/in-chunks";
import { readAppointmentsKeyset, readMoneyForAppointments } from "@/lib/finance/statement-money-read";
import { createClient } from "@/lib/supabase/server";
import { scoreForecasts } from "../review/forecast";
import { analysisMonths, reviewHistory, reviewScope } from "../review/history";
import { reviewReport, visitAmounts, type Money } from "../review/report";
import { loadServiceForecast } from "./service-forecast";
import { readReferralSources } from "./referral-sources-read";

type Identity = {
  practitioner: { role: string; active: boolean; studio_id: string };
  studio: { id: string; timezone: string };
};

async function loadHistory({ practitioner, studio }: Identity, now: Date) {
  if (!practitioner.active || practitioner.role !== "owner" || !studio.id || practitioner.studio_id !== studio.id) return null;
  const db = await createClient();
  const today = localDateString(now, studio.timezone);
  const endUtc = utcInstantFromLocal(today, "00:00", studio.timezone).toISOString();
  const [appointments, total, jurisdiction] = await Promise.all([
    readAppointmentsKeyset(db, studio.id, { endUtc }),
    db.from("appointments").select("id", { count: "exact", head: true }).eq("studio_id", studio.id).lt("starts_at", endUtc),
    getStudioPaymentJurisdiction(studio.id).catch(() => null),
  ]);
  if (!appointments.ok || total.error || total.count !== appointments.rows.length) return null;
  const history = reviewHistory(appointments.rows, studio.timezone, today);
  if (!history) return null;
  const currency = jurisdiction?.ok ? jurisdiction.jurisdiction.currency : null;
  return { db, today, currency, ...history };
}

async function readAmounts(db: SupabaseClient, studio: Identity["studio"], currency: PaymentCurrency | null, scope: ReturnType<typeof reviewScope>, now: Date) {
  if (!currency) return null;
  const amounts = new Map<string, Money>();
  for (const batch of chunkIds(scope.relevant, 240)) {
    const money = await readMoneyForAppointments(db, studio.id, batch.map(v => v.id));
    if (!money.ok) return null;
    const entries = visitAmounts(batch, money, currency, studio.timezone, now);
    if (!entries) return null;
    for (const [id, entry] of entries) amounts.set(id, entry);
  }
  return amounts;
}

export async function loadMonthlyReview(identity: Identity, selected: unknown, now: Date, includeForecast = false) {
  try {
    const history = await loadHistory(identity, now);
    if (!history) return null;
    const { db, today, currency, quality, visits } = history;
    const lastMonth = addDays(today.slice(0, 7) + "-01", -1).slice(0, 7);
    const month = selected ?? lastMonth;
    if (typeof month !== "string") return null;
    const months = analysisMonths(month, today);
    if (!months) return null;
    const base = { month, lastMonth, today, currency, quality };
    if (quality.overlaps) return { ...base, report: null, projection: null };
    const scope = reviewScope(visits, months);
    const [projection, sources, money] = await Promise.all([
      includeForecast && currency ? loadServiceForecast(identity.practitioner, identity.studio, now, currency) : null,
      readReferralSources(db, identity.studio.id, scope.sourceIds).catch(() => null),
      readAmounts(db, identity.studio, currency, scope, now).catch(() => null),
    ]);
    const report = reviewReport(months, today, scope, sources?.ok ? sources.value : null, money);
    return { ...base, report, projection };
  } catch {
    return null;
  }
}

export async function checkForecastHistory(identity: Identity, raw: unknown, now: Date) {
  try {
    const history = await loadHistory(identity, now);
    if (!history || !history.currency || history.quality.overlaps) return null;
    const { currency, today } = history;
    const scores = scoreForecasts(raw, { studioId: identity.studio.id, currency, today },
      history.visits.map(({ date, serviceId, durationMinutes, status }) => ({ date, serviceId, minutes: durationMinutes, status })));
    return scores && { currency, scores };
  } catch {
    return null;
  }
}
