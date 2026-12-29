import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { PaymentCurrency } from "@/lib/billing/payment-jurisdiction";
import { getStudioPaymentJurisdiction } from "@/lib/billing/payment-jurisdiction-server";
import { isConsultationService } from "@/lib/booking/consultation";
import { addDays, localDateString, utcInstantFromLocal } from "@/lib/booking/tz";
import { readAppointmentsKeyset } from "@/lib/finance/statement-money-read";
import { loadCommandCounts } from "@/lib/waitlist/invitation-booking-summary-read";
import { createClient } from "@/lib/supabase/server";
import { intakeEvidence, type IntakeEvidence, type PlanningVisit } from "../intake-plan";
import { daysBetween } from "../period";
import { forecastSnapshot, type ForecastSnapshot } from "../review/forecast";
import { serviceScenarios, type ServiceScenario } from "../service-scenarios";

export type PlanningRead =
  | { ok: false }
  | { ok: true; intake: IntakeEvidence; currency: PaymentCurrency | null; scenarios: ServiceScenario[]; forecast?: ForecastSnapshot | null };

export async function loadPlanning(
  practitioner: { role: string; studio_id: string },
  studio: { id: string; timezone: string },
  serviceId: string | null,
  now: Date,
  suppliedClient?: SupabaseClient,
): Promise<PlanningRead> {
  if (practitioner.role !== "owner" || practitioner.studio_id !== studio.id) return { ok: false };
  try {
    const db = suppliedClient ?? await createClient();
    const today = localDateString(now, studio.timezone);
    const startUtc = utcInstantFromLocal(addDays(today, -168), "00:00", studio.timezone).toISOString();
    const endUtc = utcInstantFromLocal(addDays(today, 91), "00:00", studio.timezone).toISOString();
    const matureBefore = utcInstantFromLocal(addDays(today, -28), "00:00", studio.timezone).toISOString();
    const [appointments, total, catalog, jurisdiction, invitations] = await Promise.all([
      readAppointmentsKeyset(db, studio.id, { startUtc, endUtc }),
      db.from("appointments").select("id", { head: true, count: "exact" })
        .eq("studio_id", studio.id).gte("starts_at", startUtc).lt("starts_at", endUtc),
      db.from("services").select("id,studio_id,name,modality,price_cents", { count: "exact" })
        .eq("studio_id", studio.id).limit(1000),
      getStudioPaymentJurisdiction(studio.id).catch(() => null),
      serviceId ? loadCommandCounts(db, studio.id, startUtc, matureBefore) : null,
    ]);
    if (!appointments.ok || total.error || total.count !== appointments.rows.length ||
        catalog.error || !catalog.data || catalog.count !== catalog.data.length) return { ok: false };
    const services = new Map<string, { consultation: boolean; price: number | null }>();
    for (const s of catalog.data) {
      if (s.studio_id !== studio.id || !s.id || services.has(s.id)) return { ok: false };
      const price = Number.isSafeInteger(s.price_cents) && s.price_cents >= 0 ? s.price_cents : null;
      services.set(s.id, { consultation: isConsultationService(s), price });
    }
    if (serviceId !== null && !services.get(serviceId)?.consultation) return { ok: false };
    const visits: PlanningVisit[] = [];
    for (const a of appointments.rows) {
      const { durationMinutes: minutes, status, serviceId: service } = a;
      const start = new Date(a.startsAt);
      if (!Number.isFinite(start.getTime())) return { ok: false };
      const day = daysBetween(today, localDateString(start, studio.timezone));
      if (day < -168 || day > 90) return { ok: false };
      if ((status === "cancelled" || status === "no_show") && (day >= 0 || day < -84)) continue;
      if (!service || minutes === null || !Number.isSafeInteger(minutes) || minutes <= 0 ||
          (status !== "completed" && status !== "confirmed" && status !== "no_show" && status !== "cancelled") ||
          (status === "completed" && day > 0) || (status === "confirmed" && day < 0)) return { ok: false };
      const item = services.get(service);
      if (!item) return { ok: false };
      visits.push({ client: a.clientId, start: start.getTime(), day, minutes, status, service, ...item });
    }
    const scenarios = serviceScenarios(visits);
    const currency = jurisdiction?.ok ? jurisdiction.jurisdiction.currency : null;
    const forecast = currency && forecastSnapshot({
      studioId: studio.id, issuedOn: today, currency, scenarios,
      prices: new Map([...services].map(([id, item]) => [id, item.price])),
    });
    return { ok: true, intake: intakeEvidence(visits, serviceId, invitations), scenarios, currency, forecast };
  } catch {
    return { ok: false };
  }
}
