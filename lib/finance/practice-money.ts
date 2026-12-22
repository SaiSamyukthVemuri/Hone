import { resolvePeriodRange, type ReportingPeriod } from "@/lib/booking/reporting-period";
import { todayInTz, utcInstantFromLocal } from "@/lib/booking/tz";
import { fetchAllRows } from "@/lib/export/paginate";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { createClient } from "@/lib/supabase/server";

export type ServiceValue = { bookedValueCents: number; completedValueCents: number };

export type ChargeCounts = { charged: number; refunds: number };

export type PracticeMoneyFigures = ServiceValue &
  ChargeCounts & { period: ReportingPeriod; periodLabel: string; livemode: boolean };

export function summarizeServiceValue(
  rows: ReadonlyArray<{ status: string; price_cents: number | null }>,
): ServiceValue {
  const value: ServiceValue = { bookedValueCents: 0, completedValueCents: 0 };
  for (const r of rows) {
    const price = r.price_cents ?? 0;
    if (r.status === "completed") {
      value.bookedValueCents += price;
      value.completedValueCents += price;
    } else if (r.status === "confirmed") {
      value.bookedValueCents += price;
    }
  }
  return value;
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
type VisitPriceRow = { id: string; status: string; service: ServicePrice | ServicePrice[] | null };

export async function loadPracticeMoneyFigures(
  studioId: string,
  timezone: string,
  period: ReportingPeriod,
  viewer: { viewerIsOwner: true },
): Promise<PracticeMoneyFigures> {
  // Security: studio money is owner-only, so this refuses before any read.
  if (viewer.viewerIsOwner !== true) {
    throw new Error("Practice money figures are owner-only");
  }
  const range = resolvePeriodRange(todayInTz(timezone), period);
  const startIso = utcInstantFromLocal(range.startLocal, "00:00", timezone).toISOString();
  const endIso = utcInstantFromLocal(range.endLocalExclusive, "00:00", timezone).toISOString();
  const livemode = inferStripeLivemode();

  const supabase = await createClient();
  // Constraint: one answer holds 1,000 rows at most, so each read goes on page by page until it has them all.
  const rowKey = (r: { id: string }) => r.id;
  const [appointments, charges, refunds] = await Promise.all([
    fetchAllRows<VisitPriceRow>(async (from, to) => {
      const page = await supabase
        .from("appointments")
        .select("id, status, service:services(price_cents)")
        .eq("studio_id", studioId)
        .gte("starts_at", startIso)
        .lt("starts_at", endIso)
        .order("starts_at")
        .order("id")
        .range(from, to);
      return { data: page.data as unknown as VisitPriceRow[] | null, error: page.error };
    }, { rowKey }),
    fetchAllRows<ChargeRow>((from, to) =>
      supabase
        .from("payment_charge_attempts")
        .select("id, status, refund_status")
        .eq("studio_id", studioId)
        .eq("stripe_livemode", livemode)
        .gte("created_at", startIso)
        .lt("created_at", endIso)
        .order("created_at")
        .order("id")
        .range(from, to), { rowKey }),
    fetchAllRows<{ id: string; attempt_id: string | null }>((from, to) =>
      supabase
        .from("payment_refunds")
        .select("id, attempt_id")
        .eq("studio_id", studioId)
        .eq("legacy", false)
        .eq("status", "succeeded")
        .gte("requested_at", startIso)
        .order("requested_at")
        .order("id")
        .range(from, to), { rowKey }),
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
