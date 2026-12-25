import "server-only";

import type { AuthoritativeCustomPricingInput } from "@/lib/billing/session-payment-amount";
import type { PaymentCurrency } from "@/lib/billing/payment-jurisdiction";
import { getStudioPaymentJurisdiction } from "@/lib/billing/payment-jurisdiction-server";
import { aheadDays, type AheadWeek } from "@/lib/booking/reporting-period";
import { addDays, localDateString, startOfWeek, utcInstantFromLocal } from "@/lib/booking/tz";
import { clientDisplayName } from "@/lib/clients/identity";
import { readInChunks } from "@/lib/dashboard/in-chunks";
import { fetchAllRows } from "@/lib/export/paginate";
import { createClient } from "@/lib/supabase/server";

import { aheadPrice, buildAhead, type Ahead } from "./booked-ahead-model";
import { loadPracticeMoneyFigures } from "./practice-money";
import { buildStatement } from "./statement";
import { readAppointmentsKeyset, readMoneyForAppointments } from "./statement-money-read";

type StudioRef = { id: string; timezone: string };
type Named = { name: string; preferred_name: string | null };
type Priced = { name: string; price_cents: number | null };
type VisitRow = { id: string; client_id: string | null; practitioner_id: string | null; starts_at: string; duration_minutes: number | null; client: Named | Named[] | null; service: Priced | Priced[] | null };
type OwnPrice = AuthoritativeCustomPricingInput & { client_id: string };
const first = <T,>(value: T | T[] | null): T | null => (Array.isArray(value) ? value[0] ?? null : value);

export type AheadLoad = { ok: true; ahead: Ahead; currency: PaymentCurrency | null; practitioners: ReadonlyMap<string, string> } | { ok: false; days: string[] };

// Security: studio money is owner-only, so both loaders refuse before any read.
function ownerOnly(viewer: { viewerIsOwner: true }) {
  if (viewer.viewerIsOwner !== true) throw new Error("Studio money is owner-only");
}

export async function loadBookedAhead(studio: StudioRef, week: AheadWeek, viewer: { viewerIsOwner: true }, now: Date = new Date()): Promise<AheadLoad> {
  ownerOnly(viewer);
  const tz = studio.timezone;
  const today = localDateString(now, tz);
  const days = aheadDays(today, week);
  const from = week === "this" ? now : utcInstantFromLocal(days[0]!, "00:00", tz);
  const until = utcInstantFromLocal(addDays(days.at(-1)!, 1), "00:00", tz);
  try {
    const supabase = await createClient();
    const [visits, money] = await Promise.all([
      fetchAllRows<VisitRow>(
        (a, b) =>
          supabase
            .from("appointments")
            .select("id, client_id, practitioner_id, starts_at, duration_minutes, client:clients(name, preferred_name), service:services(name, price_cents)")
            .eq("studio_id", studio.id)
            .eq("status", "confirmed")
            .gte("starts_at", from.toISOString())
            .lt("starts_at", until.toISOString())
            .order("id")
            .range(a, b)
            .returns<VisitRow[]>(),
        { rowKey: (row) => row.id },
      ),
      getStudioPaymentJurisdiction(studio.id),
    ]);
    if (!visits.data || (!money.ok && money.reason === "read_failed")) return { ok: false, days };
    const ids = (pick: (row: VisitRow) => string | null) => [...new Set(visits.data!.map(pick).filter((id) => id !== null))];
    const team = ids((row) => row.practitioner_id);
    const [own, names] = await Promise.all([
      readInChunks<OwnPrice>(ids((row) => row.client_id), (chunk) =>
        supabase.from("client_pricing").select("client_id, service_name, price_cents, notes, effective_from").eq("studio_id", studio.id).in("client_id", chunk)),
      readInChunks<{ id: string; display_name: string | null }>(team, (chunk) =>
        supabase.from("practitioners").select("id, display_name").eq("studio_id", studio.id).in("id", chunk)),
    ]);
    if (!own.ok) return { ok: false, days };
    const ownOf = Map.groupBy(own.rows, (row) => row.client_id);
    const list = visits.data.map((row) => {
      const client = first(row.client);
      const service = first(row.service);
      return {
        id: row.id, startsAt: row.starts_at, practitionerId: row.practitioner_id, minutes: row.duration_minutes, serviceName: service?.name ?? null,
        clientName: (client && clientDisplayName(client)) || "Client",
        price: aheadPrice(service, row.duration_minutes, (row.client_id && ownOf.get(row.client_id)) || [], localDateString(new Date(row.starts_at), tz)),
      };
    });
    return {
      ok: true, ahead: buildAhead(week, days, list, tz), currency: money.ok ? money.jurisdiction.currency : null,
      practitioners: new Map(names.ok ? names.rows.flatMap((p) => (p.display_name?.trim() ? [[p.id, p.display_name.trim()] as const] : [])) : []),
    };
  } catch {
    return { ok: false, days };
  }
}

export type WeekSoFar = { completed: { cents: number | null; withoutPrice: number } | null; collected: { cents: number; toCheck: number } | null };

// Constraint: Completed is the figure further down Financials, Collected the one of Statements.
export async function loadWeekSoFar(studio: StudioRef, currency: PaymentCurrency | null, viewer: { viewerIsOwner: true }, now: Date = new Date()): Promise<WeekSoFar> {
  ownerOnly(viewer);
  const sunday = startOfWeek(localDateString(now, studio.timezone));
  const [completed, collected] = await Promise.all([
    loadPracticeMoneyFigures(studio.id, studio.timezone, "week", viewer).then((m) => ({ cents: m.completedValueCents, withoutPrice: m.completedWithoutPrice })).catch(() => null),
    currency === null ? null : collectedBetween(studio, sunday, currency).catch(() => null),
  ]);
  return { completed, collected };
}

async function collectedBetween(studio: StudioRef, sunday: string, currency: PaymentCurrency): Promise<WeekSoFar["collected"]> {
  const supabase = await createClient();
  const at = (day: string) => utcInstantFromLocal(day, "00:00", studio.timezone).toISOString();
  const visits = await readAppointmentsKeyset(supabase, studio.id, { startUtc: at(sunday), endUtc: at(addDays(sunday, 7)) });
  if (!visits.ok) return null;
  const money = await readMoneyForAppointments(supabase, studio.id, visits.rows.map((v) => v.id));
  if (!money.ok) return null;
  const { all } = buildStatement({ studioCurrency: currency, appointments: visits.rows, cardRows: money.cardRows, settlementRows: money.settlementRows, legacyFeeRows: money.legacyFeeRows });
  return { cents: all.collectedCents, toCheck: all.kinds.unresolved.count + all.kinds.unreadable.count + all.kinds.other_currency.count };
}
