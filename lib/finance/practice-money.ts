import { resolvePeriodRange, type ReportingPeriod } from "@/lib/booking/reporting-period";
import { localDateString, utcInstantFromLocal } from "@/lib/booking/tz";
import { fetchAllRows, type PageFactory } from "@/lib/export/paginate";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { createClient } from "@/lib/supabase/server";

export type ServiceValue = { bookedValueCents: number | null; completedValueCents: number | null; bookedWithoutPrice: number; completedWithoutPrice: number };

export type ChargeCounts = { charged: number; refunds: number };

export type PracticeMoneyFigures = ServiceValue &
  ChargeCounts & { period: ReportingPeriod; periodLabel: string; livemode: boolean };

type PricedVisit = { status: string; price_cents: number | null };

// Constraint: a missing price is unknown, never zero, so those visits are counted and left out of the value.
function valueOf(rows: readonly PricedVisit[]): { cents: number | null; withoutPrice: number } {
  const prices = rows.flatMap((r) => (r.price_cents === null ? [] : [r.price_cents]));
  return { cents: rows.length > 0 && prices.length === 0 ? null : prices.reduce((a, b) => a + b, 0), withoutPrice: rows.length - prices.length };
}

export function summarizeServiceValue(rows: readonly PricedVisit[]): ServiceValue {
  const completed = valueOf(rows.filter((r) => r.status === "completed"));
  const booked = valueOf(rows.filter((r) => r.status === "completed" || r.status === "confirmed"));
  return { bookedValueCents: booked.cents, completedValueCents: completed.cents, bookedWithoutPrice: booked.withoutPrice, completedWithoutPrice: completed.withoutPrice };
}

type ChargeRow = { id: string; status: string; refund_status: string | null };

export function countCharges(
  rows: ReadonlyArray<ChargeRow>,
  refundRows: ReadonlyArray<{ attempt_id: string | null }>,
): ChargeCounts {
  const recorded = new Map<string, number>();
  for (const r of refundRows) if (r.attempt_id) recorded.set(r.attempt_id, (recorded.get(r.attempt_id) ?? 0) + 1);
  return {
    charged: rows.filter((r) => r.status === "succeeded").length,
    refunds: rows.reduce((n, r) => n + (recorded.get(r.id) ?? (r.refund_status === "succeeded" ? 1 : 0)), 0),
  };
}

type ServicePrice = { price_cents: number | null };
type VisitRow = { id: string; status: string; service: ServicePrice | ServicePrice[] | null };
type RefundRow = { id: string; attempt_id: string | null };

// Constraint: the API returns at most 1,000 rows at a time, so a busy studio's totals need every page.
async function everyRow<T extends { id: string }>(page: PageFactory<T>) {
  const part = await fetchAllRows<T>(async (from, to) => {
    const result = await page(from, to);
    if (!Array.isArray(result.data)) throw new Error("Failed to load practice money figures");
    return result;
  }, { rowKey: (row) => row.id });
  if (!part.data || part.data.some((r) => !r.id) || new Set(part.data.map((r) => r.id)).size !== part.data.length) throw new Error("Failed to load practice money figures");
  return part;
}

export async function loadPracticeMoneyFigures(
  studioId: string,
  timezone: string,
  period: ReportingPeriod,
  viewer: { viewerIsOwner: true },
  asOf: Date = new Date(),
): Promise<PracticeMoneyFigures> {
  // Security: studio money is owner-only, so this refuses before any read.
  if (viewer.viewerIsOwner !== true) {
    throw new Error("Practice money figures are owner-only");
  }
  const range = resolvePeriodRange(localDateString(asOf, timezone), period);
  const startIso = utcInstantFromLocal(range.startLocal, "00:00", timezone).toISOString();
  const endIso = utcInstantFromLocal(range.endLocalExclusive, "00:00", timezone).toISOString();
  const livemode = inferStripeLivemode();

  const supabase = await createClient();
  const [appointments, charges, refunds] = await Promise.all([
    everyRow<VisitRow>((from, to) =>
      supabase
        .from("appointments")
        .select("id, status, service:services(price_cents)")
        .eq("studio_id", studioId)
        .gte("starts_at", startIso)
        .lt("starts_at", endIso)
        .order("id")
        .range(from, to)
        .returns<VisitRow[]>(),
    ),
    everyRow<ChargeRow>((from, to) =>
      supabase
        .from("payment_charge_attempts")
        .select("id, status, refund_status")
        .eq("studio_id", studioId)
        .eq("stripe_livemode", livemode)
        .gte("created_at", startIso)
        .lt("created_at", endIso)
        .order("id")
        .range(from, to)
        .returns<ChargeRow[]>(),
    ),
    everyRow<RefundRow>((from, to) =>
      supabase
        .from("payment_refunds")
        .select("id, attempt_id")
        .eq("studio_id", studioId)
        .eq("legacy", false)
        .eq("status", "succeeded")
        .not("attempt_id", "is", null)
        .gte("requested_at", startIso)
        .order("id")
        .range(from, to)
        .returns<RefundRow[]>(),
    ),
  ]);
  if (appointments.error || charges.error || refunds.error) {
    throw new Error("Failed to load practice money figures");
  }

  const priced = (appointments.data ?? []).map((r) => ({
    status: r.status,
    price_cents: (Array.isArray(r.service) ? r.service[0] : r.service)?.price_cents ?? null,
  }));

  return {
    period,
    periodLabel: range.label,
    livemode,
    ...summarizeServiceValue(priced),
    ...countCharges(charges.data ?? [], refunds.data ?? []),
  };
}
