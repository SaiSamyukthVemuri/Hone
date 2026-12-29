import "server-only";

import { currencyLabel, type PaymentCurrency } from "@/lib/billing/payment-jurisdiction";
import { aheadDays, type AheadWeek } from "@/lib/booking/reporting-period";
import { addDays, formatTimeForStudio, localDateString, resolveTimeFormat, startOfWeek } from "@/lib/booking/tz";
import { formatExact, formatWhole } from "@/lib/business-analytics/money-format";
import { formatInsightHours } from "@/lib/calendar/time-insights";
import { loadOpenTime, type OpenTime } from "@/lib/dashboard/open-time";
import type { Studio } from "@/lib/types/database";

import { loadBookedAhead, loadNextWeekCount } from "./booked-ahead";
import type { AheadPrice } from "./booked-ahead-model";
import { UNKNOWN_EXPLANATION } from "./financial-copy";

export type AheadStudio = Pick<Studio, "id" | "timezone" | "buffer_minutes" | "practitioner_capacity_enabled" | "practitioner_capacity_booking_enabled"> & { practitioner_hours_enabled?: boolean | null; time_format_preference?: string | null };
export type AheadViewer = { id: string; role: string };

export type AheadVisitView = { id: string; time: string; client: string; detail: string; amount: string };
export type AheadDayState = "booked" | "free" | "closed" | "past";
export type AheadDayView = { date: string; state: AheadDayState; weekday: string; dayOfMonth: string; label: string; short: string; count: string; amount: string | null; above: string; height: number; visits: AheadVisitView[] };
export type AheadHours = { booked: string; open: string; share: number } | { note: string };
export type AheadCover = { range: string; visits: number; count: string; hours: AheadHours };
export type AheadView =
  | { ok: true; week: AheadWeek; range: string; amount: string; code: string | null; visits: number; count: string; noPrice: number; hours: AheadHours; days: AheadDayView[]; currency: PaymentCurrency | null }
  | { ok: false; week: AheadWeek; range: string; message: string };

const wholeOrExact = (cents: number) => formatExact(cents).replace(/\.00$/, "");
const day = (date: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { ...options, timeZone: "UTC" }).format(new Date(date + "T12:00:00Z"));
const range = (days: readonly string[]) => [...new Set([days[0]!, days.at(-1)!])].map((d) => day(d, { month: "short", day: "numeric" })).join(" to ");
const pastDays = (first: string) => {
  const sunday = startOfWeek(first);
  return Array.from({ length: 7 }, (_, i) => addDays(sunday, i)).filter((d) => d < first);
};
const named = (date: string) => ({ date, weekday: day(date, { weekday: "short" }), dayOfMonth: day(date, { day: "numeric" }), label: day(date, { weekday: "long", month: "long", day: "numeric" }), short: day(date, { weekday: "short", month: "short", day: "numeric" }) });
const pastDay = (date: string): AheadDayView => ({ ...named(date), state: "past", count: "Past", amount: null, above: "", height: 0, visits: [] });
const withoutPrice = (n: number) => (n === 0 ? "" : `${n} without a price`);
const NO_PRICE: Record<Extract<AheadPrice, { known: false }>["why"], string> = { none: "No price", unclear: "Price needs checking" };

const appointmentsText = (n: number) => (n === 1 ? "1 appointment" : `${n} appointments`);
export const moneyIn = (currency: PaymentCurrency | null) => (cents: number) => formatExact(cents) + (currency ? " " + currencyLabel(currency) : "");

const shortHours = (minutes: number) => formatInsightHours(minutes).replace(/ h (\d+) min$/, (_, m: string) => ` h ${m.padStart(2, "0")}`);

function hoursOf(booked: number | null, open: OpenTime | null): AheadHours {
  if (booked === null || !open?.known) return { note: "Hours not available" };
  const all = booked + open.minutes;
  if (all === 0) return { note: open.worksThisWeek ? "No time left to book" : "Closed" };
  return { booked: shortHours(booked), open: shortHours(open.minutes), share: Math.round((booked / all) * 100) };
}

// Constraint: this calendar uses the studio schedule. Never substitute it for individual working hours.
function readHours(studio: AheadStudio, viewer: AheadViewer, now: Date, dates: string[]) {
  return studio.practitioner_hours_enabled === true ? null : loadOpenTime(viewer, studio, "everyone", now, dates).catch(() => null);
}

// Security: one owner check for every screen that shows this money, before any read.
export async function loadAheadView(studio: AheadStudio, viewer: AheadViewer, week: AheadWeek, now: Date = new Date()): Promise<AheadView | null> {
  if (viewer.role !== "owner") return null;
  // Constraint: hours that cannot be read or added up (own hours, one calendar) never hold back the amount.
  const openHours = readHours(studio, viewer, now, aheadDays(localDateString(now, studio.timezone), week));
  const [load, open] = await Promise.all([loadBookedAhead(studio, week, { viewerIsOwner: true }, now), openHours]);
  if (!load.ok) return { ok: false, week, range: range(load.days), message: UNKNOWN_EXPLANATION.unavailable };

  const { ahead, currency, practitioners } = load;
  const money = moneyIn(currency);
  const clock = resolveTimeFormat(studio);
  const closed = new Set(open?.known ? open.days.flatMap((d) => (d.works ? [] : [d.date])) : []);
  const most = Math.max(0, ...ahead.days.map((d) => d.cents ?? 0));
  return {
    ok: true,
    week,
    range: range(ahead.days.map((d) => d.date)),
    amount: ahead.cents === null ? "No price" : wholeOrExact(ahead.cents),
    code: ahead.cents === null || currency === null ? null : currencyLabel(currency),
    visits: ahead.visits,
    count: appointmentsText(ahead.visits),
    noPrice: ahead.withoutPrice,
    hours: hoursOf(ahead.minutes, open),
    currency,
    days: [...pastDays(ahead.days[0]!.date).map(pastDay), ...ahead.days.map((d) => ({
      ...named(d.date),
      state: d.visits > 0 ? ("booked" as const) : closed.has(d.date) ? ("closed" as const) : ("free" as const),
      count: d.visits === 0 ? (closed.has(d.date) ? "Closed" : "No bookings") : [appointmentsText(d.visits), withoutPrice(d.withoutPrice)].filter(Boolean).join(", "),
      amount: d.visits === 0 ? null : d.cents === null ? "No price" : money(d.cents),
      above: d.visits === 0 ? (closed.has(d.date) ? "Closed" : "") : d.cents === null ? "No price" : formatWhole(d.cents),
      height: most === 0 ? 0 : (d.cents ?? 0) / most,
      visits: d.list.map((v) => ({
        id: v.id,
        time: formatTimeForStudio(new Date(v.startsAt), studio.timezone, clock),
        client: v.clientName,
        detail: [v.serviceName ?? "No service", v.minutes !== null && formatInsightHours(v.minutes), v.practitionerId && practitioners.get(v.practitionerId)].filter(Boolean).join(", "),
        amount: v.price.known ? money(v.price.cents) : NO_PRICE[v.price.why],
      })),
    }))],
  };
}

// Security: what the covered dashboard row may say. It carries no amount.
export async function loadAheadCover(studio: AheadStudio, viewer: AheadViewer): Promise<AheadCover | null> {
  if (viewer.role !== "owner") return null;
  const now = new Date();
  const days = aheadDays(localDateString(now, studio.timezone), "next");
  const [slots, open] = await Promise.all([
    loadNextWeekCount(studio, { viewerIsOwner: true }, now).catch(() => null),
    readHours(studio, viewer, now, days),
  ]);
  if (!slots) return null;
  return { range: range(days), visits: slots.visits, count: appointmentsText(slots.visits), hours: hoursOf(slots.minutes, open) };
}
