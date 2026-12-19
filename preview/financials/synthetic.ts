import type { QuickbooksRow } from "@/lib/finance/quickbooks-export";
import type { PracticeFinanceData } from "@/lib/practice-finance/data";
import type { PracticeExpense } from "@/lib/practice-finance/expense";
import type { RecurringExpense } from "@/lib/practice-finance/recurring";
import type { MonthRevenue } from "@/lib/practice-finance/revenue";
import { inclusiveTaxMinor } from "@/lib/vendor/freshbos/money";

export const TODAY = "2026-12-18";
const MONTHS = Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, "0")}`);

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

export type SyntheticVisit = { date: string; practitioner: string; service: string; minutes: number; cents: number; method: QuickbooksRow["method"]; refund: number };

function visits(multi: boolean): SyntheticVisit[] {
  const r = rng(multi ? 77 : 42);
  const out: SyntheticVisit[] = [];
  const team = multi ? ["Avery", "Jordan"] : ["Avery"];
  MONTHS.forEach((m, mi) => {
    const last = m === "2026-12" ? 18 : new Date(Date.UTC(2026, mi + 1, 0)).getUTCDate();
    const perPractitioner = Math.round(92 + r() * 34 + mi * 1.5);
    for (const p of team) {
      const count = p === "Jordan" ? Math.round(perPractitioner * 0.55) : perPractitioner;
      const scaled = m === "2026-12" ? Math.round((count * 18) / 31) : count;
      for (let i = 0; i < scaled; i += 1) {
        const day = 1 + Math.floor(r() * last);
        const roll = r();
        const svc = SERVICES[roll < 0.06 ? 4 : roll < 0.3 ? 0 : roll < 0.62 ? 1 : roll < 0.86 ? 2 : 3]!;
        if (svc.cents === 0) continue;
        const mr = r();
        const method: QuickbooksRow["method"] = mr < 0.72 ? "card" : mr < 0.9 ? "e_transfer" : "cash";
        const refundRoll = r();
        const refund = refundRoll < 0.008 ? svc.cents : refundRoll < 0.014 ? Math.round(svc.cents / 3) : 0;
        out.push({ date: `${m}-${String(day).padStart(2, "0")}`, practitioner: p, service: svc.name, minutes: svc.minutes, cents: svc.cents, method, refund });
      }
    }
  });
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

export function revenueFrom(list: readonly SyntheticVisit[], taxKnown: boolean): MonthRevenue[] {
  return MONTHS.map((month) => {
    const v = list.filter((x) => x.date.startsWith(month));
    const gross = v.reduce((a, x) => a + x.cents, 0);
    const refunds = v.reduce((a, x) => a + x.refund, 0);
    const net = gross - refunds;
    const by = new Map<string, number>();
    for (const x of v) by.set(x.practitioner, (by.get(x.practitioner) ?? 0) + x.cents - x.refund);
    return {
      month, grossCollectedCents: gross, refundsCents: refunds, netCollectedCents: net, waivedCents: 0,
      unresolvedCount: month === "2026-12" ? 1 : 0,
      taxCollectedCents: taxKnown ? inclusiveTaxMinor(net, 13) : null,
      visits: v.length, treatmentMinutes: v.reduce((a, x) => a + x.minutes, 0),
      byPractitioner: [...by.entries()].map(([name, netCollectedCents]) => ({ name, netCollectedCents })),
    };
  });
}

export function paymentsFrom(list: readonly SyntheticVisit[], from: string, to: string): QuickbooksRow[] {
  const rows: QuickbooksRow[] = [];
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
    notes: null, receiptId: null, receiptSha256: null, recurringTemplateId: null, voidedAt: null, createdAt: `${date}T15:00:00Z`, ...over,
  };
}
const hst = (net: number) => [net + Math.round(net * 0.13), Math.round(net * 0.13)] as const;

function expenses(list: readonly SyntheticVisit[], multi: boolean): PracticeExpense[] {
  const r = rng(multi ? 9 : 5);
  const out: PracticeExpense[] = [];
  MONTHS.forEach((m, mi) => {
    const d = (day: number) => `${m}-${String(Math.min(day, m === "2026-12" ? 18 : 28)).padStart(2, "0")}`;
    const [rent, rentTax] = hst(multi ? 245000 : 185000);
    out.push(e(d(1), "rent", "Ossington Holdings", rent, rentTax, { paymentMethod: "bank", recurringTemplateId: "rec-rent" }));
    out.push(e(d(2), "insurance", "Beauty Pro Insurance", 8500, 0, { paymentMethod: "card", recurringTemplateId: "rec-ins", taxRecoverable: false }));
    out.push(e(d(3), "software", "Hone", multi ? 13600 : 6800, 0, { notes: "Subscription, charged in USD, CAD shown", recurringTemplateId: "rec-sw" }));
    const [util, utilTax] = hst(9000 + Math.round(r() * 6000));
    out.push(e(d(14), "utilities", "Toronto Hydro", util, utilTax, { paymentMethod: "bank" }));
    const probeOrders = multi ? 2 : 1 + (r() < 0.5 ? 1 : 0);
    for (let i = 0; i < probeOrders; i += 1) {
      const [p, pt] = hst(16000 + Math.round(r() * 9000));
      out.push(e(d(6 + i * 11), "probes", r() < 0.5 ? "Ballet Probes Canada" : "Dectro International", p, pt, { receiptId: `rcpt-${m}-${i}`, receiptSha256: `${String(mi).padStart(2, "0")}${i}`.padEnd(64, "a") }));
    }
    const [disp, dispTax] = hst(7000 + Math.round(r() * 4000));
    out.push(e(d(9), "disposables", "Sanis Health", disp, dispTax));
    const [gl, glTax] = hst(3800 + Math.round(r() * 1500));
    out.push(e(d(9), "ppe", "Medline Canada", gl, glTax));
    const [st, stTax] = hst(4500 + Math.round(r() * 2500));
    out.push(e(d(16), "sterilization", "Medline Canada", st, stTax));
    if (mi % 2 === 0) { const [mk, mkt] = hst(15000); out.push(e(d(20), "marketing", "Instagram ads", mk, mkt)); }
    const card = list.filter((v) => v.date.startsWith(m) && v.method === "card").reduce((a, v) => a + v.cents, 0);
    out.push(e(d(28), "processing_fees", "Stripe", Math.round(card * 0.029) + 30 * list.filter((v) => v.date.startsWith(m) && v.method === "card").length, 0, { taxRecoverable: false, paymentMethod: "other", notes: "Monthly total from the Stripe payout report" }));
  });
  const [bed, bedTax] = hst(120000);
  out.push(e("2026-02-11", "furniture", "Pivotal Health", bed, bedTax, { notes: "Hydraulic treatment bed" }));
  const [mach, machTax] = hst(495000);
  out.push(e("2026-03-19", "machines", "Dectro International", mach, machTax, { notes: "Apilus xCell Pur", receiptId: "rcpt-machine", receiptSha256: "c".repeat(64) }));
  const [lic, licTax] = [35000, 0];
  out.push(e("2026-01-15", "licensing", "City of Toronto", lic, licTax, { taxRecoverable: false, notes: "Personal services setting licence" }));
  const [acc, accTax] = hst(60000);
  out.push(e("2026-04-22", "professional_services", "Hughes CPA", acc, accTax));
  const [edu, eduTax] = hst(45000);
  out.push(e("2026-09-12", "education", "Canadian Electrolysis College", edu, eduTax));
  const [mm, mmTax] = hst(18500);
  out.push(e("2026-07-08", "machine_maintenance", "Dectro International", mm, mmTax));
  const [ph, phTax] = hst(9000);
  out.push(e("2026-05-04", "utilities", "Rogers", ph, phTax, { businessUsePercent: 60, notes: "Phone, part personal" }));
  return out;
}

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
  return {
    visits: v,
    data: {
      studio: { name: opts.multi ? "Maple Street Electrolysis (2 practitioners)" : "Maple Street Electrolysis", currency: "CAD", country: "CA", timezone: "America/Toronto", taxLabel: "HST", practitionerCount: opts.multi ? 2 : 1 },
      todayLocal: TODAY,
      expenses: expenses(v, opts.multi),
      recurring: recurring(opts.multi),
      revenue: revenueFrom(v, opts.taxKnown),
      months: MONTHS,
      receiptReadingEnabled: true,
      outstandingHref: "#outstanding",
    },
  };
}
