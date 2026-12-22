import type { QuickbooksRow } from "@/lib/finance/quickbooks-export";
import { DEFAULT_EXPENSE_CATEGORIES } from "@/lib/practice-finance/categories";
import type { PracticeFinanceData } from "@/lib/practice-finance/data";
import type { PracticeExpense } from "@/lib/practice-finance/expense";
import type { ExternalIncome } from "@/lib/practice-finance/income";
import type { AppointmentFact, EntryMode } from "@/lib/practice-finance/profitability";
import type { RecurringExpense } from "@/lib/practice-finance/recurring";
import type { RevenueBook, RevenueEntry } from "@/lib/practice-finance/revenue";
import { sumEntries } from "@/lib/practice-finance/revenue";
import { inclusiveTaxMinor } from "@/lib/vendor/freshbos/money";

export const TODAY = "2026-12-18";
export const ALL_MONTHS = Array.from({ length: 24 }, (_, i) => `${2025 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`);
const MONTHS = ALL_MONTHS;
export const HONE_FROM = "2025-03-01";
const lastDay = (m: string) => (m === "2026-12" ? 18 : new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).getUTCDate());

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const SERVICES = [
  { name: "Electrolysis 15 min", cents: 4500, minutes: 15 },
  { name: "Electrolysis 30 min", cents: 7500, minutes: 30 },
  { name: "Electrolysis 45 min", cents: 10500, minutes: 45 },
  { name: "Electrolysis 60 min", cents: 13500, minutes: 60 },
  { name: "Consultation", cents: 0, minutes: 20 },
];

export type SyntheticVisit = { id: string; date: string; practitioner: string; service: string; minutes: number; cents: number; method: QuickbooksRow["method"]; refund: number; startsAt: string; endsAt: string; modes: Array<{ mode: EntryMode; modality: string | null }> };

function visits(multi: boolean): SyntheticVisit[] {
  const r = rng(multi ? 77 : 42);
  const out: SyntheticVisit[] = [];
  const team = multi ? ["Avery", "Jordan"] : ["Avery"];
  let n = 0;
  MONTHS.forEach((m, mi) => {
    if (`${m}-01` < HONE_FROM) return;
    const last = lastDay(m);
    const perPractitioner = Math.round(78 + r() * 30 + mi * 1.6);
    for (const p of team) {
      const count = p === "Jordan" ? Math.round(perPractitioner * 0.55) : perPractitioner;
      const scaled = m === "2026-12" ? Math.round((count * 18) / 31) : count;
      const slots = new Map<string, number>();
      for (let i = 0; i < scaled; i += 1) {
        const day = 1 + Math.floor(r() * last);
        const roll = r();
        const svc = SERVICES[roll < 0.06 ? 4 : roll < 0.3 ? 0 : roll < 0.62 ? 1 : roll < 0.86 ? 2 : 3]!;
        if (svc.cents === 0) continue;
        const mr = r();
        const method: QuickbooksRow["method"] = mr < 0.72 ? "card" : mr < 0.9 ? "e_transfer" : "cash";
        const refundRoll = r();
        const refund = refundRoll < 0.008 ? svc.cents : refundRoll < 0.014 ? Math.round(svc.cents / 3) : 0;
        const date = `${m}-${String(day).padStart(2, "0")}`;
        const k = slots.get(date) ?? 0;
        slots.set(date, k + 1);
        const start = new Date(Date.parse(`${date}T14:00:00Z`) + k * 60 * 60_000);
        const modeRoll = r();
        const modes: SyntheticVisit["modes"] = modeRoll < 0.05
          ? [{ mode: "thermo", modality: "Picoflash" }, { mode: "blend", modality: "Omniblend" }]
          : modeRoll < 0.62 ? [{ mode: "thermo", modality: r() < 0.4 ? "Multiplex" : "Picoflash" }]
            : modeRoll < 0.9 ? [{ mode: "blend", modality: "Picoblend" }]
              : modeRoll < 0.97 ? [{ mode: "galv", modality: null }] : [];
        n += 1;
        out.push({ id: `appt-${multi ? "m" : "s"}-${n}`, date, practitioner: p, service: svc.name, minutes: svc.minutes, cents: svc.cents, method, refund, startsAt: start.toISOString(), endsAt: new Date(start.getTime() + svc.minutes * 60_000).toISOString(), modes });
      }
    }
  });
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

const pid = (name: string) => `prac-${name.toLowerCase().replace(/[^a-z]+/g, "-")}`;

export function activityFrom(list: readonly SyntheticVisit[]): AppointmentFact[] {
  const r = rng(11);
  const done: AppointmentFact[] = list.map((v) => ({ id: v.id, localDate: v.date, status: "completed", practitionerId: pid(v.practitioner), practitioner: v.practitioner, startsAt: v.startsAt, endsAt: v.endsAt, createdAt: new Date(Date.parse(v.startsAt) - 9 * 86_400_000).toISOString(), cancelledAt: null, treatments: v.modes, feeChargedCents: 0 }));
  const missed: AppointmentFact[] = [];
  MONTHS.forEach((m) => {
    if (`${m}-01` < HONE_FROM) return;
    const inMonth = list.filter((v) => v.date.startsWith(m));
    for (let i = 0; i < 5 && inMonth.length; i += 1) {
      const host = inMonth[Math.floor(r() * inMonth.length)]!;
      const kind = i === 0 ? "no_show" : "cancelled";
      const refilled = i === 1 || i === 2;
      const startsAt = refilled ? host.startsAt : new Date(Date.parse(`${host.date}T23:00:00Z`)).toISOString();
      const cancelledAt = kind === "cancelled" ? new Date(Date.parse(startsAt) - (i === 4 ? 6 * 86_400_000 : 20 * 3_600_000)).toISOString() : null;
      if (refilled) {
        const h = done.find((d) => d.id === host.id)!;
        Object.assign(h, { createdAt: new Date(Date.parse(startsAt) - 10 * 3_600_000).toISOString() });
      }
      missed.push({ id: `miss-${m}-${i}`, localDate: host.date, status: kind, practitionerId: pid(host.practitioner), practitioner: host.practitioner, startsAt, endsAt: new Date(Date.parse(startsAt) + 30 * 60_000).toISOString(), createdAt: new Date(Date.parse(startsAt) - 14 * 86_400_000).toISOString(), cancelledAt, treatments: [], feeChargedCents: kind === "no_show" ? 3750 : 0 });
    }
  });
  return [...done, ...missed];
}

export function revenueFrom(list: readonly SyntheticVisit[], taxKnown: boolean, activity: readonly AppointmentFact[] = []): RevenueBook {
  const fees: RevenueEntry[] = activity.filter((a) => a.feeChargedCents > 0).map((a) => ({
    appointmentId: a.id, practitionerId: a.practitionerId, feeOnly: true, date: a.localDate, practitioner: a.practitioner, grossCollectedCents: a.feeChargedCents, refundsCents: 0, netCollectedCents: a.feeChargedCents,
    waivedCents: 0, unresolvedCount: 0, treatmentMinutes: null, taxCollectedCents: taxKnown ? 0 : null, methods: { card: a.feeChargedCents }, feeGrossCents: a.feeChargedCents,
  }));
  const visits: RevenueEntry[] = list.map((v) => {
    const net = v.cents - v.refund;
    return {
      appointmentId: v.id, practitionerId: pid(v.practitioner), date: v.date, practitioner: v.practitioner, grossCollectedCents: v.cents, refundsCents: v.refund, listedApartCents: v.refund < v.cents ? v.refund : 0, netCollectedCents: net,
      waivedCents: 0, unresolvedCount: 0, treatmentMinutes: v.minutes, methods: { [v.method]: v.cents },
      taxCollectedCents: taxKnown ? inclusiveTaxMinor(v.cents, 13) - inclusiveTaxMinor(v.refund, 13) : null,
    };
  });
  const entries = [...visits, ...fees].sort((a, b) => a.date.localeCompare(b.date));
  return {
    entries,
    months: MONTHS.map((month) => ({ month, status: "exact" as const, totals: sumEntries(entries.filter((e) => e.date.startsWith(month))) })),
  };
}

export function paymentsFrom(list: readonly SyntheticVisit[], from: string, to: string, activity: readonly AppointmentFact[] = []): QuickbooksRow[] {
  const rows: QuickbooksRow[] = [];
  activity.filter((a) => a.feeChargedCents > 0 && a.localDate >= from && a.localDate <= to).forEach((a, i) => {
    rows.push({ localDate: a.localDate, type: "Payment", cents: a.feeChargedCents, clientName: `Client F${i + 1}`, serviceName: a.status === "no_show" ? "No-show fee" : "Late cancellation fee", method: "card", reference: `pi_demo_fee_${i}` });
  });
  list.filter((v) => v.date >= from && v.date <= to).forEach((v, i) => {
    rows.push({ localDate: v.date, type: "Payment", cents: v.cents, clientName: `Client ${i + 1}`, serviceName: v.service, method: v.method, reference: v.method === "card" ? `pi_demo_${i}` : null });
    if (v.refund) rows.push({ localDate: v.date, type: "Refund", cents: -v.refund, clientName: `Client ${i + 1}`, serviceName: v.service, method: v.method, reference: null });
  });
  return rows;
}

let seq = 0;
function e(date: string, categoryKey: string, vendor: string, total: number, tax: number, over: Partial<PracticeExpense> = {}): PracticeExpense {
  seq += 1;
  return {
    id: `demo-${String(seq).padStart(4, "0")}-0000-4000-8000-000000000000`, studioId: "demo", incurredOn: date, vendor, categoryKey,
    totalCents: total, taxCents: tax, taxRecoverable: tax > 0, businessUsePercent: 100, currency: "CAD", paymentMethod: "card",
    notes: null, description: null, lines: null, importBatchId: null, receiptReference: null,
    receiptId: seq % 4 === 0 ? null : `rcpt-${seq}`, receiptSha256: seq % 4 === 0 ? null : String(seq).padEnd(64, "b"), recurringTemplateId: null, voidedAt: null, createdAt: `${date}T15:00:00Z`, ...over,
  };
}
const hst = (net: number) => [net + Math.round(net * 0.13), Math.round(net * 0.13)] as const;

function expenses(list: readonly SyntheticVisit[], multi: boolean): PracticeExpense[] {
  const r = rng(multi ? 9 : 5);
  const out: PracticeExpense[] = [];
  MONTHS.forEach((m, mi) => {
    const last = lastDay(m);
    const d = (day: number) => `${m}-${String(Math.min(day, last)).padStart(2, "0")}`;
    const [rent, rentTax] = hst(multi ? 245000 : 185000);
    out.push(e(d(1), "rent", "Ossington Holdings", rent, rentTax, { paymentMethod: "bank", recurringTemplateId: "rec-rent", description: "Studio rent" }));
    out.push(e(d(2), "insurance", "Beauty Pro Insurance", 8500, 0, { paymentMethod: "card", recurringTemplateId: "rec-ins", taxRecoverable: false }));
    out.push(e(d(3), "software", "Hone", multi ? 13600 : 6800, 0, { notes: "Subscription", recurringTemplateId: "rec-sw" }));
    const [util, utilTax] = hst(9000 + Math.round(r() * 6000));
    out.push(e(d(14), "utilities", "Toronto Hydro", util, utilTax, { paymentMethod: "bank" }));
    const probeOrders = multi ? 2 : 1 + (r() < 0.5 ? 1 : 0);
    for (let i = 0; i < probeOrders; i += 1) {
      const [p, pt] = hst(16000 + Math.round(r() * 9000));
      out.push(e(d(6 + i * 11), "probes", r() < 0.5 ? "Ballet Probes Canada" : "Dectro International", p, pt, { description: "F2 and F3 probes" }));
    }
    const [disp, dispTax] = hst(7000 + Math.round(r() * 4000));
    out.push(e(d(9), "disposables", "Sanis Health", disp, dispTax, { description: "Cotton, tape, aftercare samples" }));
    const [gl, glTax] = hst(3800 + Math.round(r() * 1500));
    const [st, stTax] = hst(4500 + Math.round(r() * 2500));
    out.push(e(d(16), "ppe", "Medline Canada", gl + st, glTax + stTax, { description: "Gloves and disinfectant on one receipt", lines: [{ categoryKey: "ppe", amountCents: gl, taxCents: glTax }, { categoryKey: "sterilization", amountCents: st, taxCents: stTax }] }));
    const [sup, supTax] = hst(5000 + Math.round(r() * 4000));
    out.push(e(d(12), "supplies", "Amazon", sup, supTax, { description: "Towels and studio supplies" }));
    if (mi % 2 === 0) { const [mk, mkt] = hst(15000); out.push(e(d(20), "marketing", "Instagram", mk, mkt, { description: "Boosted post" })); }
    if (mi % 3 === 1) { const [rf, rft] = hst(4200); out.push(e(d(18), "refreshments", "Pilot Coffee", rf, rft)); }
    if (mi % 6 === 2) { out.push(e(d(10), "dues", "Electrolysis Association of Canada", 22500, 0, { taxRecoverable: false })); }
    if (mi % 4 === 3) { const [tr, trt] = hst(18000); out.push(e(d(22), "travel", "VIA Rail", tr, trt, { description: "Conference travel" })); }
    if (mi % 5 === 0) { const [pf, pft] = hst(2500); out.push(e(d(5), "platform_fees", "Squarespace", pf, pft)); }
    const card = list.filter((v) => v.date.startsWith(m) && v.method === "card");
    if (card.length) out.push(e(d(28), "processing_fees", "Stripe", Math.round(card.reduce((a, v) => a + v.cents, 0) * 0.029) + 30 * card.length, 0, { taxRecoverable: false, paymentMethod: "other", notes: "Monthly total from the Stripe payout report", receiptId: null, receiptSha256: null }));
  });
  out.push(e("2025-02-20", "deposits", "Ossington Holdings", 370000, 0, { taxRecoverable: false, paymentMethod: "bank", description: "Last month's rent deposit" }));
  const [bed, bedTax] = hst(120000);
  out.push(e("2025-02-11", "furniture", "Pivotal Health", bed, bedTax, { description: "Hydraulic treatment bed" }));
  const [mach, machTax] = hst(495000);
  out.push(e("2026-03-19", "machines", "Dectro International", mach, machTax, { description: "Apilus xCell Pur" }));
  out.push(e("2026-01-15", "licensing", "City of Toronto", 35000, 0, { taxRecoverable: false, description: "Personal services setting licence" }));
  const [acc, accTax] = hst(60000);
  out.push(e("2026-04-22", "professional_services", "Hughes CPA", acc, accTax));
  const [edu, eduTax] = hst(45000);
  out.push(e("2026-09-12", "education", "Canadian Electrolysis College", edu, eduTax));
  const [mm, mmTax] = hst(18500);
  out.push(e("2026-07-08", "machine_maintenance", "Dectro International", mm, mmTax));
  const [ph, phTax] = hst(9000);
  out.push(e("2026-05-04", "utilities", "Rogers", ph, phTax, { businessUsePercent: 60, notes: "Phone, part personal" }));
  out.push(e("2026-10-14", "probes", "Ballet Needles (US)", 30142, 0, { originalCurrency: "USD", originalAmountCents: 21570, description: "Probes bought in US dollars; amount is what the bank charged" }));
  out.push(e("2026-11-03", "supplies", "Medline Canada", -4520, -520, { description: "Refund for returned gloves" }));
  return out;
}

function income(): ExternalIncome[] {
  const out: ExternalIncome[] = [];
  let k = 0;
  const add = (receivedOn: string, categoryKey: string, amountCents: number, description: string) => {
    k += 1;
    out.push({ id: `inc-${String(k).padStart(4, "0")}-0000-4000-8000-000000000000`, receivedOn, categoryKey, amountCents, taxCents: Math.round((amountCents * 13) / 113), currency: "CAD", description, importBatchId: receivedOn < HONE_FROM ? IMPORT_ID : null, voidedAt: null });
  };
  add("2025-01-31", "electrolysis", 812000, "January treatments, before Hone (from Notion)");
  add("2025-02-28", "electrolysis", 866500, "February treatments, before Hone (from Notion)");
  MONTHS.forEach((m, i) => { if (i % 2 === 1) add(`${m}-${String(Math.min(25, lastDay(m))).padStart(2, "0")}`, "retail", 14000 + i * 500, "Aftercare products"); });
  return out;
}
export const IMPORT_ID = "0b5e6f1a-2c3d-4e5f-8a9b-0c1d2e3f4a5b";

function recurring(multi: boolean): RecurringExpense[] {
  const [rent, rentTax] = hst(multi ? 245000 : 185000);
  const base = { studioId: "demo", anchorDay: 1, endDate: null, occurrences: 12, paused: false };
  return [
    { ...base, id: "rec-rent", frequency: "m", nextDate: "2027-01-01", template: { vendor: "Ossington Holdings", categoryKey: "rent", totalCents: rent, taxCents: rentTax, taxRecoverable: true, businessUsePercent: 100, currency: "CAD", paymentMethod: "bank", notes: null } },
    { ...base, id: "rec-ins", frequency: "m", nextDate: "2027-01-02", anchorDay: 2, template: { vendor: "Beauty Pro Insurance", categoryKey: "insurance", totalCents: 8500, taxCents: 0, taxRecoverable: false, businessUsePercent: 100, currency: "CAD", paymentMethod: "card", notes: null } },
    { ...base, id: "rec-sw", frequency: "m", nextDate: "2027-01-03", anchorDay: 3, template: { vendor: "Hone", categoryKey: "software", totalCents: multi ? 13600 : 6800, taxCents: 0, taxRecoverable: false, businessUsePercent: 100, currency: "CAD", paymentMethod: "card", notes: null } },
  ];
}

export function syntheticStudio(opts: { multi: boolean; taxKnown: boolean }): { data: PracticeFinanceData; visits: SyntheticVisit[] } {
  seq = opts.multi ? 5000 : 0;
  const v = visits(opts.multi);
  const appointments = activityFrom(v);
  const revenue = revenueFrom(v, opts.taxKnown, appointments);
  return {
    visits: v,
    data: {
      studio: { name: opts.multi ? "Maple Street Electrolysis (2 practitioners)" : "Maple Street Electrolysis", currency: "CAD", country: "CA", timezone: "America/Toronto", taxLabel: "HST", taxRegistered: true, practitionerCount: opts.multi ? 2 : 1 },
      todayLocal: TODAY,
      expenses: expenses(v, opts.multi),
      recurring: recurring(opts.multi),
      revenue,
      months: MONTHS.slice(-12),
      receiptReadingEnabled: true,
      outstandingHref: null,
      categories: DEFAULT_EXPENSE_CATEGORIES,
      income: income(),
      budgets: { monthly: [{ categoryKey: "probes", cents: 30000 }, { categoryKey: "utilities", cents: 14000 }, { categoryKey: "software", cents: 6000 }, { categoryKey: "supplies", cents: 15000 }, { categoryKey: "marketing", cents: 20000 }], revenueTargetMonthlyCents: opts.multi ? 1600000 : 1100000, currency: "CAD" },
      activity: { status: "available", appointments },
      honeRevenueFrom: HONE_FROM,
      inbox: [{ id: "inbox-0001-0000-4000-8000-000000000000", uploadedAt: "2026-12-16T18:20:00Z", contentType: "image/jpeg", byteSize: 182_000 }, { id: "inbox-0002-0000-4000-8000-000000000000", uploadedAt: "2026-12-17T21:05:00Z", contentType: "application/pdf", byteSize: 64_000 }],
      importBatches: [{ id: IMPORT_ID, createdAt: "2026-12-10T20:00:00Z", source: "Notion: Willow Bookkeeping (synthetic sample).csv", expenseCount: 0, incomeCount: 2, reversedAt: null }],
    },
  };
}

export function emptyStudio(): { data: PracticeFinanceData; visits: SyntheticVisit[] } {
  const { data } = syntheticStudio({ multi: false, taxKnown: false });
  return { visits: [], data: { ...data, expenses: [], recurring: [], income: [], inbox: [], importBatches: [], budgets: { monthly: [], revenueTargetMonthlyCents: null, currency: null }, activity: { status: "available", appointments: [] }, revenue: revenueFrom([], false) } };
}
