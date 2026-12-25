import { allocate, assertCents, divideHalfUp, percentOf, type Currency } from "./money";
import { agreementOn, commissionOn, ruleFor, type Agreement, type Pay, type Rule } from "./rules";

export type Method = "card" | "cash" | "e_transfer" | "other";
export type MoneyEvent = {
  key: string;
  type: "payment" | "refund";
  method: Method;
  of: string | null;
  at: string;
  on: string;
  gross: number;
  tax: number | null;
  bill: { total: number; tax: number } | null;
  currency: Currency;
  confirmed: boolean;
};
export type Person = { who: string; minutes: number | null; share_bps?: number | null };
export type ContributionSet = { version: number; mode: "own_rates" | "pool"; pool_bps: number | null; split: "time" | "equal" | "custom"; people: Person[] };
export type Visit = {
  id: string;
  on: string;
  at: string;
  status: string;
  elapsed: number;
  booked: string | null;
  service_id: string | null;
  service: string | null;
  modality: string | null;
  client_id: string | null;
  chart: Person[];
  set: ContributionSet | null;
  events: MoneyEvent[];
  refund_unclear?: boolean;
};

export type LineDetail = {
  service: string | null;
  method?: Method;
  type: "payment" | "refund" | "completed";
  gross?: number;
  tax?: number;
  net?: number;
  pay?: Pay;
  month?: { key: string; before: number; after: number };
  share?: { part: number; of: number; split: ContributionSet["split"]; people: number; minutes: number | null };
  pool?: { bps: number; cents: number };
};
export type Line = {
  key: string;
  practitioner: string;
  visit: string;
  on: string;
  at: string;
  currency: Currency;
  kind: "earned" | "refund";
  agreement: string | null;
  qualifying: number;
  amount: number;
  pending: boolean;
  detail: LineDetail;
};
export type ReviewReason = "no_chart" | "minutes_missing" | "no_agreement" | "not_done" | "money_unclear" | "refund_unclear" | "confirm_people" | "no_currency";
export type Review = { visit: string; reason: ReviewReason; practitioner?: string };
export type Result = { lines: Line[]; reviews: Review[] };
export type Kept = { key: string; who: string; currency: Currency; on: string; qualifying: number };

type Crew = { people: Person[]; weights: number[]; split: ContributionSet["split"]; pool: number | null };

// Security: practitioners edit charts, so a chart naming anyone but the person booked waits for the owner.
export function crewOf(v: Visit): Crew | ReviewReason {
  const s = v.set;
  if (s) {
    const weights = s.split === "custom" ? s.people.map((p) => p.share_bps ?? 0) : s.split === "equal" || s.people.length === 1 ? s.people.map(() => 1) : s.people.map((p) => p.minutes ?? 0);
    if (s.split === "custom" && weights.reduce((a, b) => a + b, 0) !== 10000) return "minutes_missing";
    if (s.split === "time" && weights.some((w) => w < 1)) return "minutes_missing";
    if (s.mode === "pool" && (s.pool_bps === null || !Number.isSafeInteger(s.pool_bps) || s.pool_bps < 0 || s.pool_bps > 10000)) return "money_unclear";
    return { people: s.people, weights, split: s.split, pool: s.mode === "pool" ? s.pool_bps : null };
  }
  if (v.chart.length === 0) return "no_chart";
  if (v.chart.length > 1 && v.chart.some((p) => !p.minutes || p.minutes < 1)) return "minutes_missing";
  if (v.chart.length > 1 || v.chart[0].who !== v.booked) return "confirm_people";
  return { people: v.chart, weights: [1], split: "time", pool: null };
}

type Net = { event: MoneyEvent; net: number };

// Constraint: a refund names one eligible payment of the same visit; anything contradictory returns null.
export function netEvents(events: readonly MoneyEvent[]): Net[] | null {
  const paid = new Map<string, { event: MoneyEvent; net: number; back: number; netBack: number }>();
  const out: Net[] = [];
  const seen = new Set<string>();
  let billGross = 0;
  let billNet = 0;
  for (const e of inOrder(events)) {
    if (seen.has(e.key)) continue;
    seen.add(e.key);
    assertCents(e.gross, "gross");
    if (e.gross <= 0 || (e.tax !== null && (!Number.isSafeInteger(e.tax) || e.tax < 0 || e.tax > e.gross))) return null;
    if (e.type === "payment") {
      if (e.of !== null) return null;
      let net = e.gross - (e.tax ?? 0);
      if (e.tax === null && e.bill && e.bill.tax > 0) {
        billGross += e.gross;
        const after = divideHalfUp(billGross * (e.bill.total - e.bill.tax), e.bill.total);
        net = Math.min(e.gross, Math.max(0, after - billNet));
        billNet += net;
      }
      paid.set(e.key, { event: e, net, back: 0, netBack: 0 });
      out.push({ event: e, net });
      continue;
    }
    const p = e.of === null ? undefined : paid.get(e.of);
    if (!p || p.event.currency !== e.currency || !p.event.confirmed || p.back + e.gross > p.event.gross) return null;
    p.back += e.gross;
    const total = p.back === p.event.gross ? p.net : e.tax !== null ? Math.min(p.net, p.netBack + e.gross - e.tax) : divideHalfUp(p.back * p.net, p.event.gross);
    out.push({ event: e, net: -(total - p.netBack) || 0 });
    p.netBack = total;
  }
  return out;
}

// Constraint: a refund stamped before its payment still counts after it.
function inOrder(events: readonly MoneyEvent[]): MoneyEvent[] {
  const paid = new Map(events.filter((e) => e.type === "payment").map((e) => [e.key, e]));
  return events
    .map((e) => {
      const p = e.of === null ? undefined : paid.get(e.of);
      return p ? { ...e, at: e.at < p.at ? p.at : e.at, on: e.on < p.on ? p.on : e.on } : e;
    })
    .sort(byTime);
}

const byTime = (a: { at: string; key: string; type: string }, b: { at: string; key: string; type: string }) =>
  a.at < b.at ? -1 : a.at > b.at ? 1 : a.type !== b.type ? (a.type === "payment" ? -1 : 1) : a.key < b.key ? -1 : a.key > b.key ? 1 : 0;

const monthOf = (day: string) => day.slice(0, 7);

// Constraint: a refund returns to the month of its payment, so a step unwinds exactly.
const monthFor = (v: Visit, e: MoneyEvent) => monthOf(v.events.find((x) => x.key === e.of)?.on ?? e.on);

// Constraint: the month's running total belongs to the person and the steps, not to one version of the agreement.
const stepsBucket = (who: string, rule: Rule, month: string, currency: Currency) =>
  rule.pay.type === "tiers" ? `tier|${who}|${rule.id}|${JSON.stringify(rule.pay.tiers.map((x) => [x.from_cents, x.bps]))}|${month}|${currency}` : null;

export function workOut(input: { visits: readonly Visit[]; agreements: readonly Agreement[]; currency: Currency | null; today?: string; kept?: ReadonlyMap<string, readonly Kept[]> }): Result {
  const reviews: Review[] = [];
  const lines: Line[] = [];
  type Step = { at: string; key: string; type: "payment" | "refund" | "completed"; pending?: boolean; run: () => unknown };
  const steps: Step[] = [];
  const counted = new Map<string, number>();
  const add = (bucket: string, cents: number) => {
    const before = counted.get(bucket) ?? 0;
    counted.set(bucket, before + cents);
    return [before, before + cents] as const;
  };

  for (const v of input.visits) {
    // Constraint: finalized money in a visit under review keeps its place in the month's steps.
    const kept = input.kept?.get(v.id);
    if (kept) {
      const events = inOrder(v.events);
      for (const k of kept) {
        const agreement = agreementOn(input.agreements, k.who, v.on);
        const e = events.find((x) => `${x.key}|${k.who}` === k.key);
        const bucket = agreement && stepsBucket(k.who, ruleFor(agreement.rules, { serviceId: v.service_id, modality: v.modality }), e ? monthFor(v, e) : monthOf(k.on), k.currency);
        if (bucket) steps.push({ at: e?.at ?? k.on, key: e?.key ?? k.key, type: e?.type ?? "payment", run: () => add(bucket, k.qualifying) });
      }
      continue;
    }
    const crew = crewOf(v);
    const done = v.status === "completed";
    const nets = netEvents(v.events);
    const mixed = new Set(v.events.map((e) => e.currency)).size > 1;
    if (nets === null || mixed || v.refund_unclear) {
      reviews.push({ visit: v.id, reason: nets === null || mixed ? "money_unclear" : "refund_unclear" });
      continue;
    }
    if (v.status === "cancelled" || v.status === "no_show") {
      if (nets.some((n) => n.event.confirmed) && nets.reduce((n, x) => n + (x.event.confirmed ? x.net : 0), 0) > 0) reviews.push({ visit: v.id, reason: "not_done" });
      continue;
    }
    if (typeof crew === "string") {
      if (v.events.length > 0 || crew === "money_unclear" || v.set || done) reviews.push({ visit: v.id, reason: crew });
      continue;
    }
    if (!done && input.today && v.on < input.today && nets.some((n) => n.event.confirmed)) reviews.push({ visit: v.id, reason: "not_done" });
    const of = crew.weights.reduce((a, b) => a + b, 0);
    const share = (i: number) =>
      crew.people.length > 1 ? { share: { part: crew.weights[i], of, split: crew.split, people: crew.people.length, minutes: crew.people[i].minutes } } : {};

    if (crew.pool !== null) {
      const bps = crew.pool;
      const poolFor = (pending: boolean) => `${v.id}|${pending ? "waiting" : "in"}`;
      for (const { event: e, net } of nets) {
        steps.push({
          at: e.at, key: e.key, type: e.type, pending: !done || !e.confirmed,
          run: () => {
            const pending = !done || !e.confirmed;
            const [before, after] = add(poolFor(!e.confirmed), net);
            const was = allocate(percentOf(before, bps), crew.weights);
            const now = allocate(percentOf(after, bps), crew.weights);
            const base = [allocate(before, crew.weights), allocate(after, crew.weights)];
            crew.people.forEach((p, i) =>
              push(v, e, p.who, null, base[1][i] - base[0][i], now[i] - was[i], pending, { ...money(e, net), ...share(i), pool: { bps, cents: percentOf(after, bps) - percentOf(before, bps) } }));
          },
        });
      }
      continue;
    }

    const terms = crew.people.map((p) => {
      const agreement = agreementOn(input.agreements, p.who, v.on);
      return agreement ? { agreement, rule: ruleFor(agreement.rules, { serviceId: v.service_id, modality: v.modality }) } : null;
    });
    terms.forEach((t, i) => {
      if (!t && (done || v.events.length > 0)) reviews.push({ visit: v.id, reason: "no_agreement", practitioner: crew.people[i].who });
    });
    if (done)
      terms.forEach((t, i) => {
        if (t?.rule.pay.type !== "fixed" || t.rule.pay.earned !== "completed") return;
        const pay = t.rule.pay;
        const currency = v.events[0]?.currency ?? input.currency;
        if (crew.weights[i] === 0) return;
        if (!currency) { reviews.push({ visit: v.id, reason: "no_currency" }); return; }
        steps.push({
          at: v.at, key: `done:${v.id}`, type: "completed",
          run: () => {
            if (pay.cents !== 0)
              lines.push({ key: `done:${v.id}|${crew.people[i].who}`, practitioner: crew.people[i].who, visit: v.id, on: v.on, at: v.at, currency, kind: "earned",
                agreement: t.agreement.id, qualifying: 0, amount: pay.cents, pending: false, detail: { service: v.service, type: "completed", pay, ...share(i) } });
          },
        });
      });
    for (const { event: e, net } of nets) {
      steps.push({
        at: e.at, key: e.key, type: e.type, pending: !done || !e.confirmed,
        run: () => {
          const waiting = !e.confirmed;
          const [before, after] = add(`${v.id}|share|${waiting}`, net);
          const was = allocate(before, crew.weights);
          const now = allocate(after, crew.weights);
          const pending = !done || waiting;
          terms.forEach((t, i) => {
            if (!t) return;
            const { agreement, rule } = t;
            const part = now[i] - was[i];
            if (rule.pay.type === "none" || rule.pay.type === "studio" || (rule.pay.type === "fixed" && rule.pay.earned === "completed")) return;
            const month = monthFor(v, e);
            const bucket = stepsBucket(crew.people[i].who, rule, month, e.currency) ?? `visit|${v.id}|${crew.people[i].who}`;
            // Constraint: waiting money is an estimate on top; it never moves a step for real money.
            const base = counted.get(bucket) ?? 0;
            const [b0, b1] = pending ? add(`${bucket}|waiting`, part).map((n) => base + n) : add(bucket, part);
            push(v, e, crew.people[i].who, agreement.id, part, commissionOn(rule.pay, b1) - commissionOn(rule.pay, b0), pending,
              { ...money(e, net), ...share(i), pay: rule.pay, ...(rule.pay.type === "tiers" ? { month: { key: month, before: b0, after: b1 } } : {}) });
          });
        },
      });
    }

    function money(e: MoneyEvent, net: number): Pick<LineDetail, "method" | "gross" | "tax" | "net"> {
      return { method: e.method, gross: e.type === "refund" ? -e.gross : e.gross, tax: (e.type === "refund" ? -e.gross : e.gross) - net, net };
    }
  }

  function push(v: Visit, e: MoneyEvent, who: string, agreement: string | null, qualifying: number, amount: number, pending: boolean, detail: Omit<LineDetail, "service" | "type">) {
    if (amount === 0 && qualifying === 0) return;
    lines.push({ key: `${e.key}|${who}`, practitioner: who, visit: v.id, on: e.on, at: e.at, currency: e.currency, kind: e.type === "refund" ? "refund" : "earned", agreement, qualifying, amount, pending,
      detail: { service: v.service, type: e.type, ...detail } });
  }

  // Constraint: waiting money comes last, so its estimate sits on everything that has arrived.
  steps.sort((a, b) => Number(a.pending ?? false) - Number(b.pending ?? false) || byTime(a, b));
  for (const s of steps) s.run();
  return { lines, reviews };
}
