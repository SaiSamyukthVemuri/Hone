import "server-only";

import type { PaymentCurrency } from "@/lib/billing/payment-jurisdiction";
import { addDays, localDateString, utcInstantFromLocal } from "@/lib/booking/tz";
import { readAppointmentsKeyset } from "@/lib/finance/statement-money-read";
import { createClient } from "@/lib/supabase/server";
import { daysBetween } from "../period";
import { forecastSnapshot, type ForecastSnapshot } from "../review/forecast";
import { serviceScenarios, type ServiceScenario, type ScenarioVisit } from "../service-scenarios";


export type ForecastRead =
  | { ok: false }
  | { ok: true; currency: PaymentCurrency; scenarios: ServiceScenario[]; forecast: ForecastSnapshot | null };

export async function loadServiceForecast(
  practitioner: { role: string; active: boolean; studio_id: string },
  studio: { id: string; timezone: string },
  now: Date,
  currency: PaymentCurrency,
): Promise<ForecastRead> {
  if (!practitioner.active || practitioner.role !== "owner" || !studio.id || practitioner.studio_id !== studio.id) return { ok: false };
  try {
    const db = await createClient();
    const today = localDateString(now, studio.timezone);
    const startUtc = utcInstantFromLocal(addDays(today, -84), "00:00", studio.timezone).toISOString();
    const endUtc = utcInstantFromLocal(addDays(today, 91), "00:00", studio.timezone).toISOString();
    const [appointments, total, catalog] = await Promise.all([
      readAppointmentsKeyset(db, studio.id, { startUtc, endUtc }),
      db.from("appointments").select("id", { head: true, count: "exact" })
        .eq("studio_id", studio.id).gte("starts_at", startUtc).lt("starts_at", endUtc),
      db.from("services").select("id,studio_id,price_cents", { count: "exact" })
        .eq("studio_id", studio.id).limit(1000),
    ]);
    if (!appointments.ok || total.error || total.count !== appointments.rows.length ||
        catalog.error || !catalog.data || catalog.count !== catalog.data.length) return { ok: false };

    const prices = new Map<string, number | null>();
    for (const service of catalog.data) {
      if (service.studio_id !== studio.id || !service.id || prices.has(service.id)) return { ok: false };
      const price = service.price_cents;
      prices.set(service.id, price !== null && Number.isSafeInteger(price) && price >= 0 ? price : null);
    }

    const visits: ScenarioVisit[] = [];
    const seen = new Set<string>();
    const scheduled = new Set<string>();
    for (const a of appointments.rows) {
      if (!a.id || seen.has(a.id)) return { ok: false };
      seen.add(a.id);
      const { durationMinutes: minutes, status, serviceId: service } = a;
      const start = new Date(a.startsAt);
      if (!Number.isFinite(start.getTime())) return { ok: false };
      const day = daysBetween(today, localDateString(start, studio.timezone));
      if (day < -84 || day > 90) return { ok: false };
      if (day === 0 || (day > 0 && (status === "cancelled" || status === "no_show"))) continue;
      if (!service || minutes === null || !Number.isSafeInteger(minutes) || minutes <= 0 ||
          (status !== "completed" && status !== "confirmed" && status !== "no_show" && status !== "cancelled") ||
          (status === "completed" && day > 0) || (status === "confirmed" && day < 0)) return { ok: false };

      const price = prices.get(service);
      if (price === undefined) return { ok: false };
      if (status === "confirmed" || status === "completed") {
        const slot = a.clientId + "/" + start.getTime();
        if (scheduled.has(slot)) return { ok: false };
        scheduled.add(slot);
      }
      visits.push({ day, minutes, status, price });
    }

    const scenarios = serviceScenarios(visits);
    for (const scenario of scenarios) {
      const { booked, value, minutes } = scenario;
      const amounts = [booked.minutes, booked.cents, ...Object.values(value ?? {}), ...Object.values(minutes ?? {})];
      if (amounts.some((v) => v !== null && !Number.isSafeInteger(v))) return { ok: false };
    }
    const forecast = scenarios.every((s) => s.minutes && s.value)
      ? forecastSnapshot({ studioId: studio.id, issuedOn: today, currency, scenarios, prices })
      : null;
    return { ok: true, scenarios, currency, forecast };
  } catch {
    return { ok: false };
  }
}
