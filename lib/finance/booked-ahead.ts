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

import { aheadPrice, bookedMinutes, buildAhead, type Ahead } from "./booked-ahead-model";
import { loadPracticeMoneyFigures } from "./practice-money";
import { quickbooksTotalsFromStatement } from "./quickbooks-export";
import { buildStatement, type Statement } from "./statement";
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

// Constraint: a missing response cannot establish an empty calendar or absence of an agreed price.
export async function complete<T extends { data: unknown }>(request: PromiseLike<T>): Promise<T> {
  const part = await request;
  if (!Array.isArray(part.data)) throw new Error("Incomplete projection");
  return part;
}

// Security: client prices are owner-only. Every caller refuses other roles first.
export const readOwnPrices = (supabase: Awaited<ReturnType<typeof createClient>>, studioId: string, clientIds: readonly string[]) =>
  readInChunks<OwnPrice>(clientIds, (chunk) =>
    complete(supabase.from("client_pricing").select("client_id, service_name, price_cents, notes, effective_from").eq("studio_id", studioId).in("client_id", chunk)));

// Security: the cover reads counts and time. Only Show requests the amount.
export async function loadNextWeekCount(studio: StudioRef, viewer: { viewerIsOwner: true }, now: Date) {
  ownerOnly(viewer);
  const days = aheadDays(localDateString(now, studio.timezone), "next");
  const at = (date: string) => utcInstantFromLocal(date, "00:00", studio.timezone).toISOString();
  const client = await createClient();
  type Slot = Pick<VisitRow, "id" | "duration_minutes">;
  const slots = await fetchAllRows<Slot>((a, b) => complete(
    client.from("appointments").select("id, duration_minutes").eq("studio_id", studio.id).eq("status", "confirmed")
      .gte("starts_at", at(days[0]!)).lt("starts_at", at(addDays(days.at(-1)!, 1)))
      .order("id").range(a, b).returns<Slot[]>(),
  ), { rowKey: (s) => s.id });
  if (!slots.data || new Set(slots.data.map((s) => s.id)).size !== slots.data.length) return null;
  return { visits: slots.data.length, minutes: bookedMinutes(slots.data.map((s) => ({ minutes: s.duration_minutes }))) };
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
        (a, b) => complete(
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
        ),
        { rowKey: (row) => row.id },
      ),
      getStudioPaymentJurisdiction(studio.id),
    ]);
    if (!visits.data || new Set(visits.data.map((s) => s.id)).size !== visits.data.length || (!money.ok && money.reason === "read_failed")) return { ok: false, days };
    const ids = (pick: (row: VisitRow) => string | null) => [...new Set(visits.data!.map(pick).filter((id) => id !== null))];
    const team = ids((row) => row.practitioner_id);
    const [own, names] = await Promise.all([
      readOwnPrices(supabase, studio.id, ids((row) => row.client_id)),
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

export type WeekSoFar = { completed: { cents: number | null; withoutPrice: number } | null; collected: { cents: number; toCheck: number; refunds?: { paid: number; returned: number } } | null };

export async function loadWeekSoFar(studio: StudioRef, currency: PaymentCurrency | null, viewer: { viewerIsOwner: true }, now: Date = new Date()): Promise<WeekSoFar> {
  ownerOnly(viewer);
  const sunday = startOfWeek(localDateString(now, studio.timezone));
  const [completed, collected] = await Promise.all([
    loadPracticeMoneyFigures(studio.id, studio.timezone, "week", viewer, now).then((m) => ({ cents: m.completedValueCents, withoutPrice: m.completedWithoutPrice })).catch(() => null),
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
  return netCollected(buildStatement({ studioCurrency: currency, appointments: visits.rows, cardRows: money.cardRows, settlementRows: money.settlementRows, legacyFeeRows: money.legacyFeeRows }));
}

export type NetCollected = NonNullable<WeekSoFar["collected"]>;

// Constraint: the one "collected" on the Business overview: payments less every refund, by visit date, from the Statement.
export function netCollected({ all, reconciliation }: Statement): NetCollected | null {
  if (reconciliation.rowsWithoutAppointment || reconciliation.rowsClassified !== reconciliation.rowsIn) return null;
  const { paymentsCents, refundsCents, netCents } = quickbooksTotalsFromStatement(all);
  if (![paymentsCents, refundsCents, netCents].every(Number.isSafeInteger)) return null;
  return {
    cents: netCents,
    toCheck: all.kinds.unresolved.count + all.kinds.unreadable.count + all.kinds.other_currency.count,
    ...(refundsCents < 0 ? { refunds: { paid: paymentsCents, returned: -refundsCents } } : {}),
  };
}
