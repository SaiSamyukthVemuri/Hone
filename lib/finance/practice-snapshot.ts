import "server-only";

import type { PaymentCurrency } from "@/lib/billing/payment-jurisdiction";
import { currencyLabel } from "@/lib/billing/payment-jurisdiction";
import { getStudioPaymentJurisdiction } from "@/lib/billing/payment-jurisdiction-server";
import { localDateString, utcInstantFromLocal } from "@/lib/booking/tz";
import { formatExact } from "@/lib/business-analytics/money-format";
import { pricesRecordedAtVisit, resolveVisitPrice } from "@/lib/business-analytics/service-value";
import { readInChunks } from "@/lib/dashboard/in-chunks";
import { createClient } from "@/lib/supabase/server";

import { complete, netCollected, readOwnPrices, type NetCollected } from "./booked-ahead";
import { aheadPrice, sumOf, type AheadPrice } from "./booked-ahead-model";
import { assembleClientInputs, type AssembleAppointment } from "./statement-document-assemble";
import { readAppointmentsKeyset, readMoneyForAppointments, type MoneyRows } from "./statement-money-read";
import { MAX_PERIODS_BACK, rangesToRead, snapshotRanges, type SnapshotAmount, type SnapshotRange, type SnapshotView } from "./practice-snapshot-view";

type StudioRef = { id: string; timezone: string };
type SnapshotViewer = { role: string; studio_id: string };
type PriceList = { service: (id: string | null) => { name: string; price_cents: number | null } | null; own: (clientId: string) => Parameters<typeof aheadPrice>[2] };
type PeriodRead = { appointments: AssembleAppointment[]; money: MoneyRows | null; prices: PriceList | null };

export type BookedValue = { visits: number; cents: number | null; withoutPrice: number; finishedAtListPrice: number };
/** null = could not be read. */
export type Collected = NetCollected | "currency_not_set" | null;
export type PracticeSnapshot = { back: number; currency: PaymentCurrency | null; periods: Array<SnapshotRange & { booked: BookedValue | null; collected: Collected }> };

/**
 * Booked service value and collected revenue for a day, a week and a month.
 * Collected comes from the Statement through netCollected, the same figure the Business overview shows for this week.
 */
// Security: studio money is owner-only, and only for the owner's own studio, so this refuses before any read.
export async function loadPracticeSnapshot(studio: StudioRef, viewer: SnapshotViewer, back: number, now: Date = new Date()): Promise<PracticeSnapshot | null> {
  if (viewer.role !== "owner" || !studio.id || viewer.studio_id !== studio.id) return null;
  const ranges = snapshotRanges(localDateString(now, studio.timezone), back);
  const money = await getStudioPaymentJurisdiction(studio.id).catch(() => ({ ok: false as const, reason: "read_failed" as const }));
  if (!money.ok && money.reason !== "missing") return { back, currency: null, periods: ranges.map((r) => ({ ...r, booked: null, collected: null })) };
  const currency = money.ok ? money.jurisdiction.currency : null;

  const at = (date: string) => utcInstantFromLocal(date, "00:00", studio.timezone).toISOString();
  const supabase = await createClient();
  const reads = await Promise.all(rangesToRead(ranges).map(async (r) => ({ ...r, read: await readRange(supabase, studio.id, at(r.startLocal), at(r.endLocalExclusive)).catch(() => null) })));
  return {
    back,
    currency,
    periods: ranges.map((r) => {
      const read = reads.find((x) => x.startLocal <= r.startLocal && r.endLocalExclusive <= x.endLocalExclusive)?.read;
      if (!read) return { ...r, booked: null, collected: null };
      const [from, until] = [Date.parse(at(r.startLocal)), Date.parse(at(r.endLocalExclusive))];
      const appointments = read.appointments.filter((a) => Date.parse(a.startsAt) >= from && Date.parse(a.startsAt) < until);
      return { ...r, ...figures({ ...read, appointments }, currency, studio.timezone, now) };
    }),
  };
}

type Db = Awaited<ReturnType<typeof createClient>>;

async function readRange(supabase: Db, studioId: string, startUtc: string, endUtc: string): Promise<PeriodRead | null> {
  const visits = await readAppointmentsKeyset(supabase, studioId, { startUtc, endUtc });
  if (!visits.ok) return null;
  const counted = visits.rows.filter(isBooked);
  const [money, prices] = await Promise.all([
    readMoneyForAppointments(supabase, studioId, visits.rows.map((v) => v.id)).catch(() => ({ ok: false as const })),
    readPriceList(supabase, studioId, counted).catch(() => null),
  ]);
  return { appointments: visits.rows, money: money.ok ? money : null, prices };
}

async function readPriceList(supabase: Db, studioId: string, visits: readonly AssembleAppointment[]): Promise<PriceList | null> {
  type Service = { id: string; name: string; price_cents: number | null };
  const serviceIds = [...new Set(visits.flatMap((v) => (v.serviceId ? [v.serviceId] : [])))];
  const [services, own] = await Promise.all([
    readInChunks<Service>(serviceIds, (chunk) => complete(supabase.from("services").select("id, name, price_cents").eq("studio_id", studioId).in("id", chunk))),
    readOwnPrices(supabase, studioId, [...new Set(visits.map((v) => v.clientId))]),
  ]);
  if (!services.ok || !own.ok) return null;
  const byId = new Map(services.rows.map((s) => [s.id, s]));
  const byClient = Map.groupBy(own.rows, (row) => row.client_id);
  return { service: (id) => (id === null ? null : byId.get(id) ?? null), own: (clientId) => byClient.get(clientId) ?? [] };
}

const isBooked = (v: Pick<AssembleAppointment, "status">) => v.status === "confirmed" || v.status === "completed";

function figures(read: PeriodRead, currency: PaymentCurrency | null, timezone: string, now: Date): { booked: BookedValue | null; collected: Collected } {
  const ids = new Set(read.appointments.map((a) => a.id));
  const mine = <Row extends { appointmentId: string }>(rows: readonly Row[]) => rows.filter((r) => ids.has(r.appointmentId));
  const money = read.money && { cardRows: mine(read.money.cardRows), settlementRows: mine(read.money.settlementRows), legacyFeeRows: mine(read.money.legacyFeeRows) };
  const assembled = money && assembleClientInputs({ studioCurrency: currency ?? "", timezone, nowIso: now.toISOString(), appointments: read.appointments, ...money, serviceNames: new Map(), practitionerNames: new Map() });
  const recorded = assembled && new Map(assembled.visits.map((v) => [v.appointmentId, resolveVisitPrice(pricesRecordedAtVisit(v.feeCandidates))]));
  // Constraint: a price recorded in another currency is never replaced with one from today's price list.
  const otherCurrency = new Set(money?.settlementRows.flatMap((r) => (r.quotedAmountCents !== null && r.currency && r.currency.toLowerCase() !== currency ? [r.appointmentId] : [])));

  const listPrice = (v: AssembleAppointment): AheadPrice | null =>
    read.prices && aheadPrice(read.prices.service(v.serviceId), v.durationMinutes, read.prices.own(v.clientId), localDateString(new Date(v.startsAt), timezone));
  const priceOf = (v: AssembleAppointment): { price: AheadPrice; from: "recorded" | "list" } | null => {
    if (v.status === "completed") {
      if (!recorded) return null;
      const atVisit = recorded.get(v.id);
      if (atVisit?.state === "evidence") return { price: { known: true, cents: atVisit.cents }, from: "recorded" };
      if (otherCurrency.has(v.id) || (atVisit?.state === "missing" && atVisit.reason === "ambiguous")) return { price: { known: false, why: "unclear" }, from: "recorded" };
    }
    const price = listPrice(v);
    return price && { price, from: "list" };
  };

  return { booked: bookedValue(read.appointments.filter(isBooked), priceOf), collected: currency === null ? "currency_not_set" : assembled && netCollected(assembled.statement) };
}

function bookedValue(visits: readonly AssembleAppointment[], priceOf: (v: AssembleAppointment) => { price: AheadPrice; from: "recorded" | "list" } | null): BookedValue | null {
  const priced = [];
  for (const v of visits) {
    const found = priceOf(v);
    if (!found) return null;
    priced.push({ ...found, minutes: v.durationMinutes, finished: v.status === "completed" });
  }
  try {
    const { cents, withoutPrice } = sumOf(priced);
    return {
      visits: visits.length, cents, withoutPrice,
      finishedAtListPrice: priced.filter((p) => p.finished && p.from === "list" && p.price.known).length,
    };
  } catch {
    return null;
  }
}

const NOT_READ: SnapshotAmount = { amount: null, notes: ["Could not be read"] };
const count = (n: number, one: string, many: string) => (n === 0 ? [] : [n === 1 ? `1 ${one}` : `${n} ${many}`]);

function bookedAmount(booked: BookedValue | null): SnapshotAmount {
  if (!booked) return NOT_READ;
  const notes = count(booked.finishedAtListPrice, "finished visit at today's price", "finished visits at today's prices");
  if (booked.cents === null) return { amount: null, notes: ["No price"] };
  return { amount: formatExact(booked.cents), notes: [...count(booked.withoutPrice, "visit without a clear price, left out", "visits without a clear price, left out"), ...notes] };
}

function collectedAmount(collected: Collected): SnapshotAmount {
  if (collected === "currency_not_set") return { amount: null, notes: ["Payment currency not set"] };
  if (!collected) return NOT_READ;
  return {
    amount: formatExact(collected.cents),
    notes: [...(collected.refunds ? [`${formatExact(collected.refunds.returned)} refunded, taken off`] : []), ...count(collected.toCheck, "payment to check, left out", "payments to check, left out")],
  };
}

export function practiceSnapshotView({ back, currency, periods }: PracticeSnapshot): SnapshotView {
  return {
    back,
    olderAllowed: back < MAX_PERIODS_BACK,
    currency: currency && currencyLabel(currency),
    periods: periods.map(({ key, label, dates, booked, collected }) => ({ key, label, dates, booked: bookedAmount(booked), collected: collectedAmount(collected) })),
  };
}
