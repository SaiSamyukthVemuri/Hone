import { taxOnPayments, type RevenueEntry } from "./revenue";
import { centsIn, type ServiceVisit } from "./service-book";

export type TotalKey = "booked" | "completed" | "collected";
export type StepKey =
  | "upcoming" | "past_open"
  | "price_changed" | "tax" | "waived" | "not_collected" | "unconfirmed" | "above_price" | "no_price_recorded"
  | "open_visits" | "fees" | "refunds" | "unmatched";
export type AsideKey = "cancelled" | "no_show";
export type MoneyStepKey = TotalKey | StepKey | AsideKey;

export type StepRow = { readonly visit: ServiceVisit | null; readonly appointmentId: string | null; readonly date: string | null; readonly cents: number; readonly from?: number; readonly to?: number };
export type MoneyStep = { readonly key: MoneyStepKey; readonly kind: "total" | "step" | "aside"; readonly cents: number; readonly runningCents: number; readonly rows: readonly StepRow[] };
export type MoneySteps = { readonly steps: readonly MoneyStep[]; readonly asides: readonly MoneyStep[]; readonly unexplained: { readonly cents: number; readonly rows: number } };

const TO_COMPLETED: readonly StepKey[] = ["upcoming", "past_open"];
const TO_COLLECTED: readonly StepKey[] = ["price_changed", "tax", "waived", "not_collected", "unconfirmed", "above_price", "no_price_recorded", "open_visits", "fees", "refunds", "unmatched"];
const ASIDES: readonly AsideKey[] = ["cancelled", "no_show"];
export const UNEXPLAINED: readonly MoneyStepKey[] = ["no_price_recorded", "unmatched"];

const sum = (rows: readonly StepRow[]) => rows.reduce((n, r) => n + r.cents, 0);
const feeGross = (e: RevenueEntry) => e.feeGrossCents ?? (e.feeOnly ? e.grossCollectedCents : 0);

type Price = { readonly priceCents: number; readonly taxCents: number; readonly known: boolean };

function priceAtVisit(v: ServiceVisit, e: RevenueEntry | undefined, paid: number): Price {
  if (v.recorded && v.recorded.basis !== null) return { priceCents: v.recorded.priceCents, taxCents: v.recorded.taxCents, known: true };
  const taxCents = (e && taxOnPayments(e)) ?? 0;
  if (e?.soleCard && paid > 0) return { priceCents: paid - taxCents, taxCents, known: true };
  return { priceCents: centsIn(v, "completed"), taxCents, known: paid === 0 };
}

// Constraint: each step is the sum of its rows, and whatever the steps do not explain is a step of its own.
export function buildMoneySteps(input: { visits: readonly ServiceVisit[]; entries: readonly RevenueEntry[]; netCollectedCents: number }): MoneySteps {
  const rows = new Map<MoneyStepKey, StepRow[]>();
  const add = (key: MoneyStepKey, row: StepRow) => { const list = rows.get(key); if (list) list.push(row); else rows.set(key, [row]); };
  const known = new Map(input.visits.map((v) => [v.id, v]));
  const paidFor = new Map<string, RevenueEntry>();
  for (const e of input.entries) {
    const visit = (e.appointmentId && known.get(e.appointmentId)) || null;
    if (e.netCollectedCents !== 0) add("collected", { visit, appointmentId: e.appointmentId ?? null, date: e.date, cents: e.netCollectedCents });
    if (visit && !paidFor.has(visit.id)) paidFor.set(visit.id, e);
    else if (e.netCollectedCents !== 0) add("unmatched", { visit: null, appointmentId: e.appointmentId ?? null, date: e.date, cents: e.netCollectedCents });
  }

  for (const v of input.visits) {
    const e = paidFor.get(v.id);
    const row = (cents: number, more: Pick<StepRow, "from" | "to"> = {}): StepRow => ({ visit: v, appointmentId: v.id, date: v.date, cents, ...more });
    const difference = (key: StepKey, cents: number, more?: Pick<StepRow, "from" | "to">) => { if (cents !== 0) add(key, row(cents, more)); };
    const fees = e ? feeGross(e) : 0;
    const paid = e ? e.grossCollectedCents - fees : 0;

    if (v.bucket === "cancelled" || v.bucket === "no_show") add(v.bucket, row(centsIn(v, v.bucket)));
    else {
      add("booked", row(centsIn(v, "booked")));
      add(v.bucket, row(v.bucket === "completed" ? centsIn(v, "completed") : 0 - centsIn(v, v.bucket)));
    }

    if (v.bucket === "completed") {
      const list = centsIn(v, "completed");
      const { priceCents, taxCents, known: priceKnown } = priceAtVisit(v, e, paid);
      const due = priceCents + taxCents;
      const waived = Math.min(e?.waivedCents ?? 0, Math.max(0, due - paid));
      const gap = paid - (due - waived);
      const unconfirmed = e !== undefined && (e.unresolvedCount > 0 || e.otherCurrency === true);
      difference("price_changed", priceCents - list, { from: list, to: priceCents });
      difference("tax", taxCents);
      difference("waived", 0 - waived);
      difference(!priceKnown ? "no_price_recorded" : gap > 0 ? "above_price" : unconfirmed ? "unconfirmed" : "not_collected", gap, { from: due - waived, to: paid });
    } else difference("open_visits", paid);
    difference("fees", fees);
    difference("refunds", 0 - (e?.refundsCents ?? 0));
  }

  const cents = (key: MoneyStepKey) => sum(rows.get(key) ?? []);
  const left = input.netCollectedCents - [...TO_COMPLETED, ...TO_COLLECTED].reduce((n, k) => n + cents(k), cents("booked"));
  if (left !== 0) add("unmatched", { visit: null, appointmentId: null, date: null, cents: left });

  const steps: MoneyStep[] = [];
  let running = 0;
  const total = (key: TotalKey, amount: number) => { running = amount; steps.push({ key, kind: "total", cents: amount, runningCents: amount, rows: rows.get(key) ?? [] }); };
  const walk = (keys: readonly StepKey[]) => keys.forEach((key) => {
    const mine = rows.get(key);
    if (!mine) return;
    running += sum(mine);
    steps.push({ key, kind: "step", cents: sum(mine), runningCents: running, rows: mine });
  });
  total("booked", cents("booked"));
  walk(TO_COMPLETED);
  total("completed", cents("completed"));
  walk(TO_COLLECTED);
  total("collected", input.netCollectedCents);

  const loose = UNEXPLAINED.flatMap((k) => rows.get(k) ?? []);
  return {
    steps,
    asides: ASIDES.flatMap((key) => { const mine = rows.get(key); return mine ? [{ key, kind: "aside" as const, cents: sum(mine), runningCents: 0, rows: mine }] : []; }),
    unexplained: { cents: sum(loose), rows: loose.length },
  };
}
