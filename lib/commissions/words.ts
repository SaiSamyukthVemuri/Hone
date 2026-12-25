import { money as formatMoney } from "@/lib/practice-finance/format";
import type { Entry } from "./book";
import type { ReviewReason } from "./engine";
import type { Currency } from "./money";
import type { AppliesTo, CommissionModality, Pay, Rule } from "./rules";

export const COMMISSIONS_PATH = "/financials/commissions";
export const COMMISSION_SETTINGS_PATH = "/settings/team/commissions";
export const EARNINGS_PATH = "/earnings";

export const money = (cents: number, currency: Currency) => formatMoney(cents, currency);
export const percent = (bps: number) => `${(bps / 100).toFixed(2).replace(/\.?0+$/, "")}%`;

export const MODALITY_LABEL: Record<CommissionModality, string> = { electrolysis: "Electrolysis", laser: "Laser", consultation: "Consultation" };
export const METHOD_LABEL = { card: "Card", cash: "Cash", e_transfer: "E-transfer", other: "Other payment" } as const;
export const PAID_BY_LABEL = { e_transfer: "E-transfer", cash: "Cash", cheque: "Cheque", payroll: "Payroll", other: "Other" } as const;
export const PERIOD_KIND_LABEL = { month: "Every month", half_month: "Twice a month (1st to 15th, 16th to the end)", two_weeks: "Every two weeks", week: "Every week" } as const;

export function describePay(pay: Pay, currency: Currency): string {
  if (pay.type === "percent") return percent(pay.bps);
  if (pay.type === "none") return "No commission";
  if (pay.type === "studio") return "Uses the rate for everyone";
  if (pay.type === "fixed") return `${money(pay.cents, currency)} per visit, ${pay.earned === "completed" ? "once it's finished" : "once it's paid"}`;
  return pay.tiers.map((t, i) => (i === 0 ? percent(t.bps) : `${percent(t.bps)} above ${money(t.from_cents, currency)} in a month`)).join(", then ");
}

export function describeFor(target: AppliesTo, serviceNames: ReadonlyMap<string, string>): string {
  if ("all" in target) return "Everything else";
  if ("modalities" in target) return target.modalities.map((m) => `All ${MODALITY_LABEL[m].toLowerCase()}`).join(", ");
  return target.services.map((s) => serviceNames.get(s) ?? "A removed service").join(", ");
}

export function describeRules(rules: readonly Rule[], serviceNames: ReadonlyMap<string, string>, currency: Currency): string[] {
  const special = rules.filter((r) => !("all" in r.for));
  const rest = rules.find((r) => "all" in r.for);
  return [
    ...special.map((r) => `${describeFor(r.for, serviceNames)}: ${describePay(r.pay, currency)}`),
    ...(rest ? [special.length ? `Everything else: ${describePay(rest.pay, currency)}` : describePay(rest.pay, currency)] : []),
  ];
}

export const REVIEW_COPY: Record<ReviewReason, { title: string; fix: "people" | "agreement" | "money" | "visit" }> = {
  no_chart: { title: "No chart says who did the treatment.", fix: "people" },
  confirm_people: { title: "The chart and the booking name different people.", fix: "people" },
  minutes_missing: { title: "More than one person charted, and some minutes are missing.", fix: "people" },
  no_currency: { title: "Choose your payment currency in Settings first, so this set amount has one.", fix: "money" },
  no_agreement: { title: "This person has no commission rate for the day of the visit.", fix: "agreement" },
  not_done: { title: "Money was collected, but the visit isn't marked as completed.", fix: "visit" },
  money_unclear: { title: "The payments and refunds on this visit don't add up.", fix: "money" },
  refund_unclear: { title: "Stripe shows a refund that hasn't been confirmed in Hone.", fix: "money" },
};

const signed = (cents: number, currency: Currency) => (cents < 0 ? `-${money(-cents, currency)}` : money(cents, currency));

export function entryTitle(e: Entry): string {
  const d = e.detail;
  if (e.kind === "bonus") return e.amount < 0 ? "Bonus undone" : "Bonus";
  if (e.visit === null) return "Adjustment";
  if (e.kind === "correction") return "Correction";
  if (d.type === "completed") return "Visit finished";
  const how = d.method ? METHOD_LABEL[d.method] : "Payment";
  return d.type === "refund" ? `${how} refund` : d.method === "other" ? how : `${how} payment`;
}

// Security: `own` leaves out what would show a colleague's pay.
export function entrySteps(e: Entry, own = false): string[] {
  const d = e.detail;
  const c = e.currency;
  const out: string[] = [];
  if (e.kind === "correction" && e.visit !== null) {
    if (!d.was) return [`Counted now: ${signed(d.now ?? 0, c)}`, ...(d.first_on ? [`For ${d.first_on}. The statement for that day was already final, so it goes in this one`] : [])];
    return [`First counted: ${signed(d.was, c)}`, `Counted now: ${signed(d.now ?? 0, c)}`, ...(d.first_on ? [`For ${d.first_on}, in a statement that was already final`] : [])];
  }
  if (e.visit === null) return d.reason ? [d.reason] : [];
  const shared = d.share !== undefined;
  if (d.gross !== undefined && !(own && shared)) {
    out.push(`${d.type === "refund" ? "Refunded" : "Paid"}: ${signed(Math.abs(d.gross), c)}`);
    if (d.tax) out.push(`Tax left out: ${signed(Math.abs(d.tax), c)}`);
  }
  if (d.share) {
    const { part, of, split, people, minutes } = d.share;
    out.push(own ? `Shared visit${split === "time" && minutes ? `, your ${minutes} min` : ""}`
      : split === "equal" ? `Shared equally by ${people}` : split === "custom" ? `Share of the visit: ${percent(part)}` : `Share of the time: ${minutes ?? part} of ${of} min`);
  }
  if (d.pool) {
    if (!own) out.push(`Shared pool: ${percent(d.pool.bps)}`);
  } else if (d.pay) {
    if (d.pay.type !== "fixed") out.push(`Counts toward commission: ${signed(e.qualifying, c)}`);
    if (d.pay.type === "percent") out.push(`Rate: ${percent(d.pay.bps)}`);
    if (d.pay.type === "fixed") out.push(`Set amount: ${describePay(d.pay, c)}`);
    if (d.pay.type === "tiers") out.push(`Rate: ${describePay(d.pay, c)}`, ...(d.month ? [`Month so far: ${signed(d.month.before, c)} to ${signed(d.month.after, c)}`] : []));
  }
  return out;
}
