import { addDays, utcInstantFromLocal } from "@/lib/booking/tz";
import type { Offer } from "@/lib/commercial/offer";
import type { Book, BookStudio, MoneyEntry, Person, PlanName, StripeCost, SubscriptionChange } from "./definitions";
import { REPORT_TIME_ZONE, shiftMonths } from "./period";
import type { InvoiceReview, RegistrationReview } from "./tax-reviews";

export const SAMPLE_NOW = "2026-12-24T21:00:00.000Z";
export type SampleReceipt = { id: string; studioId: string; attempts: string[] };
export type SampleInvoiceReview = InvoiceReview & { invoice: string };
export type SampleInvitation = { id: string; studioName: string; email: string; expiresAt: string };
export type SampleClosure = { kind: "suspended" | "archived"; billing: "pause" | "continue" | "none"; reason: string; at: string; by: string };
export type SampleStudioState = {
  closure?: SampleClosure | null; removed?: string[]; pause?: { reason: string; at: string } | null;
  offer?: (Offer & { reason: string; at: string; by: string }) | null;
  deletion?: { state: "requested" | "approved"; reason: string; keepUntil: string; note: string; at: string; by: string } | null;
};
export type SampleAlert = { id: string; event: string; severity: "warning" | "critical"; studioId: string; record: string; at: string };
export type SampleIssueState = { sent?: string[]; closed?: { note: string; at: string; by: string } | null; history?: { action: "resolved" | "reopened"; note: string; at: string; by: string }[] };
export type Sample = { states: Record<string, SampleStudioState>; issues: Record<string, SampleIssueState>; alerts: SampleAlert[]; book: Book; receipts: SampleReceipt[]; invitations: SampleInvitation[]; invoiceReviews: SampleInvoiceReview[]; registrations: RegistrationReview[] };

type Spec = { name: string; plan: PlanName; cents: number; day: number; since: string; region: Region; taxOff?: boolean; endsOn?: string; endedOn?: string; pastDueOn?: string; pausedOn?: string };
type Region = "Region A" | "Region B" | "Region C" | null;

const FIRST = ["Linden", "Cedar", "Juniper", "Harbour", "Aster", "Willowbrook", "Marlow", "Fernhill", "Quarry", "Saltmarsh", "Orchard", "Birchwood", "Larkspur", "Thistle", "Copper", "Meadow", "Pebble", "Alder", "Sorrel", "Heron", "Clover", "Maple", "Tansy", "Bramble", "Osprey", "Hazel", "Lantern", "Drift", "Yarrow", "Slate"];
const SECOND = ["Rooms", "Works", "House", "Collective"];
const FIXED = new Set(["Linden Studio", "Cedar Room", "Juniper Studio", "Harbour Room", "Northline", "Aster Studio"]);
function* names(): Generator<string> { for (const b of SECOND) for (const a of FIRST) if (!FIXED.has(`${a} ${b}`)) yield `${a} ${b}`; }

const RATE: Record<Exclude<Region, null>, number> = { "Region A": 10, "Region B": 10, "Region C": 9 };
const at = (day: string, time = "10:00") => utcInstantFromLocal(day, time, REPORT_TIME_ZONE).toISOString();
const DEC = (d: number) => `2026-12-${String(d).padStart(2, "0")}`;
const LAST = "2026-12-24";
const PAY = { studio: [5, 7, 7, 13], solo: [7, 7, 9, 0], offer: [1, 1, 1, 3] };
const FEES_BY_BLOCK = [10100, 18300, 23600, 26000];
const FEES_NOVEMBER = 38400;

function specs(): Spec[] {
  const name = names();
  const next = () => name.next().value as string;
  const list: Spec[] = [];
  const starts = (i: number, day: number) => shiftMonths(`2026-11-${String(day).padStart(2, "0")}`, -(i * 5) % 14);
  const add = (plan: PlanName, cents: number, counts: number[], special: Record<number, Partial<Spec>>) => {
    let i = 0;
    counts.forEach((count, block) => {
      for (let n = 0; n < count; n++, i++) {
        const day = block === 0 ? 3 + (n % 4) : block * 6 + 1 + (n % 6);
        const own = special[i] ?? {};
        const on = own.day ?? day;
        list.push({ name: own.name ?? next(), plan, cents, day: on, since: starts(i, on), region: null, ...own });
      }
    });
  };
  add("studio", 9900, PAY.studio, {
    5: { name: "Linden Studio", day: 8 }, 6: { name: "Juniper Studio", day: 11 }, 7: { name: "Cedar Room", day: 9 },
    10: { endsOn: "2027-01-10" }, 21: { endsOn: "2027-01-21" }, 30: { since: DEC(23), day: 23 }, 31: { since: DEC(24), day: 24 },
  });
  list.push({ name: "Harbour Room", plan: "studio", cents: 9900, day: 27, since: "2026-02-27", region: null, endsOn: "2026-12-27" });
  add("solo", 4900, PAY.solo, { 7: { name: "Aster Studio", day: 12 }, 16: { endsOn: "2027-01-15", day: 15 }, 22: { since: DEC(18), day: 18 } });
  add("custom", 100, PAY.offer, { 0: { name: "Northline", day: 2, since: "2026-10-02" }, 1: { since: "2026-09-09", day: 9 }, 5: { since: DEC(21), day: 21 } });
  list.push(
    { name: next(), plan: "studio", cents: 9900, day: 14, since: "2026-05-14", region: "Region B", endedOn: DEC(17) },
    { name: next(), plan: "solo", cents: 4900, day: 26, since: "2026-07-26", region: null, endedOn: DEC(9) },
    { name: next(), plan: "studio", cents: 9900, day: 22, since: "2026-03-22", region: "Region A", pastDueOn: "2026-11-22" },
    { name: next(), plan: "solo", cents: 4900, day: 28, since: "2026-04-28", region: "Region A", pastDueOn: "2026-11-28" },
    { name: next(), plan: "studio", cents: 9900, day: 5, since: "2026-01-05", region: "Region A", pausedOn: "2026-10-02" },
    { name: next(), plan: "studio", cents: 9900, day: 11, since: "2026-02-11", region: "Region B", pausedOn: "2026-10-09" },
    { name: next(), plan: "studio", cents: 9900, day: 19, since: "2026-03-19", region: "Region C", pausedOn: "2026-11-03" },
    { name: next(), plan: "solo", cents: 4900, day: 8, since: "2025-12-08", region: "Region A", endedOn: "2026-08-08" },
    { name: next(), plan: "studio", cents: 9900, day: 16, since: "2026-01-16", region: "Region B", endedOn: "2026-10-16" },
  );
  const paysInDecember = (s: Spec) => !s.pastDueOn && !s.pausedOn && s.name !== "Harbour Room" && (!s.endedOn || s.endedOn === DEC(17));
  const place = (cents: number, counts: [Region, number][]) => {
    const open = list.filter((s) => s.cents === cents && paysInDecember(s) && s.region === null);
    for (const [region, count] of counts) for (const s of open.splice(0, count)) s.region = region;
    for (const s of open) s.taxOff = true;
  };
  place(9900, [["Region A", 16], ["Region B", 7], ["Region C", 9]]);
  place(4900, [["Region A", 10], ["Region B", 8], ["Region C", 1]]);
  place(100, [["Region B", 6]]);
  return list;
}

function spread(total: number, parts: number): number[] {
  const weights = Array.from({ length: parts }, (_, i) => 2 + ((i * 7) % 5));
  const all = weights.reduce((a, b) => a + b, 0);
  const out = weights.map((w) => Math.floor((total * w) / all));
  out[parts - 1]! += total - out.reduce((a, b) => a + b, 0);
  return out;
}

export function buildSample(): Sample {
  const entries: MoneyEntry[] = [];
  const changes: SubscriptionChange[] = [];
  const studios: BookStudio[] = [];
  const people: Person[] = [];
  const costs: StripeCost[] = [];
  const list = specs();
  const money = (e: Omit<MoneyEntry, "currency" | "settled" | "taxOff"> & { taxOff?: boolean }) => entries.push({ currency: "USD", settled: true, taxOff: false, ...e });

  list.forEach((s, i) => {
    const id = `sample-studio-${String(i + 1).padStart(3, "0")}`;
    const stops = [s.endedOn === DEC(9) ? DEC(1) : s.endedOn, s.pastDueOn, s.pausedOn].find(Boolean) ?? "2026-12-25";
    const change = (day: string, state: SubscriptionChange["state"], endsAt: string | null = null) =>
      changes.push({ studioId: id, at: at(day, "09:00"), state, plan: s.plan === "custom" ? "solo" : s.plan, monthlyCents: s.cents, currency: "USD", endsAt });
    change(s.since, "active");
    if (s.endsOn) change(DEC(5), "active", at(s.endsOn));
    if (s.pastDueOn) change(s.pastDueOn, "past_due");
    if (s.pausedOn) change(s.pausedOn, "paused");
    if (s.endedOn) change(s.endedOn, "ended");
    let n = 0;
    for (let day = s.since; day < stops; day = shiftMonths(s.since, ++n)) {
      const off = s.taxOff === true && day >= "2026-12-01";
      const tax = s.region && !off ? Math.round((s.cents * RATE[s.region]) / 100) : 0;
      const invoice = `sample-invoice-${id.slice(-3)}-${day}`;
      money({
        id: invoice, kind: "payment", source: "subscription", studioId: id, at: at(day), totalCents: s.cents + tax, taxCents: tax,
        taxes: tax > 0 ? [{ place: s.region!, tax: "Sales tax", cents: tax }] : [], taxOff: off, record: invoice,
      });
      costs.push({ at: at(day), currency: "USD", cents: Math.round((s.cents + tax) * 0.029) + 30 });
    }
    studios.push({
      id, name: s.name, access: s.endedOn ? "none" : "subscription", grandfathered: false, trialUntil: null, country: null, region: s.region,
      createdAt: at(s.since), renewsAt: s.endedOn || s.endsOn || s.pastDueOn || s.pausedOn ? null : at(shiftMonths(DEC(s.day), 1)), subscription: id.replace("studio", "subscription"),
    });
  });

  const byName = (name: string) => studios.find((s) => s.name === name)!.id;
  const local = entries.find((e) => e.at >= at(DEC(1), "00:00") && e.taxes[0]?.place === "Region B")!;
  local.totalCents += 100;
  local.taxCents! += 100;
  local.taxes.push({ place: "Region B", tax: "Local tax", cents: 100 });
  const lateTax = entries.filter((e) => e.kind === "payment" && e.taxOff).length;
  if (lateTax < 5) entries.filter((e) => e.source === "subscription" && e.at < at("2026-11-30") && e.at > at("2026-11-26")).slice(0, 5 - lateTax)
    .forEach((e) => { e.totalCents -= e.taxCents!; e.taxCents = 0; e.taxes = []; e.taxOff = true; });
  const left = list.findIndex((s) => s.endedOn === DEC(17));
  const giveBack = (n: number, studioId: string, day: string, total: number, tax: number, place: string) => {
    const paid = entries.find((e) => e.studioId === studioId && e.kind === "payment" && e.at >= at(DEC(1), "00:00"))!;
    money({ id: `sample-refund-${n}`, kind: "refund", source: "subscription", studioId, at: at(day, "15:00"), totalCents: total, taxCents: tax, taxes: [{ place, tax: "Sales tax", cents: tax }], record: paid.record });
  };
  const paidIn = (region: Region, day: number) => studios[list.findIndex((s) => s.region === region && s.cents === 9900 && s.day <= day && !s.endedOn && !s.pastDueOn && !s.pausedOn)]!.id;
  giveBack(1, studios[left]!.id, DEC(17), 8800, 800, "Region B");
  giveBack(2, paidIn("Region A", 12), DEC(20), 1040, 1040, "Region A");
  giveBack(3, paidIn("Region C", 24), DEC(24), 760, 760, "Region C");

  let fee = 0;
  const fees = (from: string, cents: number, days: number) => spread(cents, days).forEach((part, i) => {
    const day = addDays(from, i);
    money({ id: `sample-fee-${++fee}`, kind: "payment", source: "platform_fee", studioId: studios[(fee * 11) % 30]!.id, at: at(day, "13:00"), totalCents: part, taxCents: 0, taxes: [], record: `sample-payment-${fee}` });
  });
  [29000, 30500, 31000, 33000, 35500, 36000, 38000, 40500, 41000, 43500, 44000].forEach((cents, i) => fees(shiftMonths("2025-12-01", i), cents, 28));
  fees("2026-11-01", FEES_NOVEMBER, 24);
  fees("2026-11-25", 10200, 6);
  FEES_BY_BLOCK.forEach((cents, block) => fees(DEC(1 + block * 6), cents, 6));
  money({ id: "sample-fee-back-1", kind: "refund", source: "platform_fee", studioId: studios[3]!.id, at: at(DEC(15), "16:00"), totalCents: 2000, taxCents: 0, taxes: [], record: "sample-payment-back" });

  const free = names();
  const rest = [...free].reverse();
  for (let i = 0; i < 18; i++) {
    const own = i === 17;
    studios.push({
      id: `sample-studio-f${String(i + 1).padStart(2, "0")}`, name: own ? "Hone Training" : rest[i]!, access: own ? "internal" : "free", grandfathered: !own && i < 4,
      trialUntil: !own && i >= 4 && i < 7 ? at(addDays("2027-01-12", i * 3)) : null, country: null, region: null, createdAt: at(shiftMonths("2026-11-06", -(i % 11))), renewsAt: null, subscription: null,
    });
  }

  let person = 0;
  const seat = (studioId: string, role: Person["role"], joined: string) => {
    person += 1;
    people.push({ key: `sample-person-${person}`, studioId, role, joinedAt: joined, lastUsedAt: person % 11 === 3 || person % 11 === 8 ? null : at(addDays(LAST, -(person % 26))) });
  };
  studios.forEach((s) => {
    const spec = list[studios.indexOf(s)];
    if (s.access === "internal" || spec?.endedOn) return;
    seat(s.id, "owner", s.createdAt);
    if (spec && spec.plan !== "studio") return;
    const joined = new Date(Math.min(Date.parse(s.createdAt) + 9 * 86_400_000, Date.parse(SAMPLE_NOW))).toISOString();
    for (let i = 0; i < (!spec && s.id.endsWith("01") ? 4 : 2); i++) seat(s.id, "practitioner", joined);
    seat(s.id, "receptionist", joined);
  });

  const extra = people.findLast((p) => p.studioId === byName("Linden Studio") && p.role === "practitioner")!;
  extra.studioId = "sample-studio-f01";
  const past = (day: string, kind: SampleClosure["kind"], reason: string): SampleStudioState => ({ closure: { kind, billing: "none", reason, at: at(day), by: "operator@example.test" } });

  const receipt = (studio: string, n: number, hours: string[]): SampleReceipt => ({ id: `sample-receipt-${n}`, studioId: byName(studio), attempts: hours.map((h) => at(LAST, h)) });
  const invited = names();
  const book: Book = {
    now: SAMPLE_NOW, mode: "sample", entries: entries.sort((a, b) => a.at.localeCompare(b.at)), changes: changes.sort((a, b) => a.at.localeCompare(b.at)), studios, people, costs,
    compared: { state: "ok", at: at(LAST, "15:30"), coversFrom: "2025-10-01T04:00:00.000Z" }, unread: [],
  };
  const states = {
    "sample-studio-f12": past(DEC(11), "suspended", "Owner asked for a stop while the lease is settled."),
    [studios[list.findIndex((s) => s.endedOn === DEC(9))]!.id]: past(DEC(12), "archived", "Studio closed its doors. Records are kept."),
  };
  return {
    book: { ...book, studios: withClosures(studios, states) }, invoiceReviews: [], registrations: [], states,
    receipts: [
      receipt("Linden Studio", 1, ["10:12", "12:05"]), receipt("Linden Studio", 2, ["12:20"]), receipt("Linden Studio", 3, ["12:41", "15:02"]), receipt("Linden Studio", 4, ["13:10"]),
      receipt("Cedar Room", 5, ["13:33", "15:09"]), receipt("Cedar Room", 6, ["14:04"]), receipt("Cedar Room", 7, ["14:26"]),
      receipt("Juniper Studio", 8, ["15:18"]), receipt("Juniper Studio", 9, ["15:52"]),
    ],
    alerts: [17, 18, 19].map((day) => ({ id: `sample-alert-${day}`, event: "calendar_outbox_dead_rows", severity: "warning" as const, studioId: byName("Aster Studio"), record: "sample-calendar", at: at(DEC(day), "08:10") })),
    issues: { calendar: { closed: { note: "The studio connected its calendar again.", at: at(DEC(19), "11:30"), by: "operator@example.test" }, history: [{ action: "resolved", note: "The studio connected its calendar again.", at: at(DEC(19), "11:30"), by: "operator@example.test" }] } },
    invitations: Array.from({ length: 5 }, (_, i) => ({ id: `sample-invitation-${i + 1}`, studioName: `${invited.next().value!.split(" ")[0]} Annex`, email: `owner${i + 1}@example.test`, expiresAt: at("2026-12-26", "16:00") })),
  };
}

export type SampleRow = { kind: "entry" | "change" | "studio" | "person" | "cost" | "receipt" | "invitation" | "invoice_review" | "registration_review" | "studio_state" | "alert" | "issue_state"; id: string; body: unknown };
export function sampleRows({ book, receipts, invitations, states, alerts, issues }: Sample): SampleRow[] {
  const rows = (kind: SampleRow["kind"], list: readonly unknown[]) => list.map((body, i) => ({ kind, id: String(i).padStart(5, "0"), body }));
  return [
    ...rows("entry", book.entries), ...rows("change", book.changes), ...rows("studio", book.studios), ...rows("person", book.people ?? []), ...rows("cost", book.costs),
    ...rows("receipt", receipts), ...rows("invitation", invitations), ...rows("alert", alerts),
    ...Object.entries(issues).map(([id, body]) => ({ kind: "issue_state" as const, id, body })),
    ...Object.entries(states).map(([id, body]) => ({ kind: "studio_state" as const, id, body })),
  ];
}
const withClosures = (studios: BookStudio[], states: Sample["states"]) => studios.map(({ ground: _, ...studio }): BookStudio => { const closure = states[studio.id]?.closure; return closure ? { ...studio, ground: closure.kind } : studio; });
export function sampleFromRows(rows: readonly SampleRow[]): Sample | null {
  const of = <T>(kind: SampleRow["kind"]) => rows.filter((r) => r.kind === kind).map((r) => r.body as T);
  const studios = of<BookStudio>("studio");
  if (studios.length === 0) return null;
  const states = Object.fromEntries(rows.filter((r) => r.kind === "studio_state").map((r) => [r.id, r.body as SampleStudioState]));
  const changes = of<SubscriptionChange>("change");
  const last = (id: string) => changes.filter((c) => c.studioId === id).sort((a, b) => a.at.localeCompare(b.at)).at(-1);
  const pauses = Object.entries(states).flatMap(([id, state]) => { const c = state.pause ? last(id) : undefined; return c ? [{ ...c, state: "paused" as const, at: "2026-12-24T20:59:00.000Z" }] : []; });
  const removed = new Set(Object.values(states).flatMap((state) => state.removed ?? []));
  return {
    states, alerts: of("alert"), issues: Object.fromEntries(rows.filter((r) => r.kind === "issue_state").map((r) => [r.id, r.body as SampleIssueState])),
    book: {
      now: SAMPLE_NOW, mode: "sample", entries: of("entry"), changes: [...changes, ...pauses], studios: withClosures(studios, states), people: of<Person>("person").filter((p) => !removed.has(p.key)), costs: of("cost"),
      compared: { state: "ok", at: at(LAST, "15:30"), coversFrom: "2025-10-01T04:00:00.000Z" }, unread: [],
    },
    receipts: of("receipt"), invitations: of("invitation"), invoiceReviews: of("invoice_review"), registrations: of("registration_review"),
  };
}
