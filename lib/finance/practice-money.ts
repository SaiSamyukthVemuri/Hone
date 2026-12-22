import { resolvePeriodRange, type ReportingPeriod } from "@/lib/booking/reporting-period";
import { todayInTz, utcInstantFromLocal } from "@/lib/booking/tz";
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

export function countCharges(
  rows: ReadonlyArray<{ status: string; refund_status: string | null }>,
): ChargeCounts {
  return {
    charged: rows.filter((r) => r.status === "succeeded").length,
    refunds: rows.filter((r) => r.refund_status === "succeeded").length,
  };
}

type ServicePrice = { price_cents: number | null };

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
  const [appointments, charges] = await Promise.all([
    supabase
      .from("appointments")
      .select("status, service:services(price_cents)")
      .eq("studio_id", studioId)
      .gte("starts_at", startIso)
      .lt("starts_at", endIso),
    supabase
      .from("payment_charge_attempts")
      .select("status, refund_status")
      .eq("studio_id", studioId)
      .eq("stripe_livemode", livemode)
      .gte("created_at", startIso)
      .lt("created_at", endIso),
  ]);
  if (appointments.error || charges.error) {
    throw new Error("Failed to load practice money figures");
  }

  const priced = (
    (appointments.data ?? []) as unknown as Array<{ status: string; service: ServicePrice | ServicePrice[] | null }>
  ).map((r) => ({
    status: r.status,
    price_cents: (Array.isArray(r.service) ? r.service[0] : r.service)?.price_cents ?? null,
  }));

  return {
    period,
    periodLabel: range.label,
    livemode,
    ...summarizeServiceValue(priced),
    ...countCharges((charges.data ?? []) as Array<{ status: string; refund_status: string | null }>),
  };
}
