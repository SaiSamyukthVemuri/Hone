import { PLANS, type PlanKey } from "@/lib/subscriptions/plans";
import { addDays } from "@/lib/booking/tz";

export type Terms =
  | { kind: "standard" }
  | { kind: "free" }
  | { kind: "trial"; days: number; card: boolean }
  | { kind: "founding"; cents: number }
  | { kind: "intro"; cents: number; months: number }
  | { kind: "percent"; percent: number; months: number }
  | { kind: "fixed"; cents: number; months: number };
type Template = { label: string; plan?: PlanKey; terms: Terms };

export const OFFERS = {
  solo: { label: "Standard Solo", plan: "solo", terms: { kind: "standard" } },
  studio: { label: "Standard Studio", plan: "studio", terms: { kind: "standard" } },
  intro3: { label: "$1 total for three months", terms: { kind: "intro", cents: 100, months: 3 } },
  intro1: { label: "$1 for one month", terms: { kind: "intro", cents: 100, months: 1 } },
  trial30: { label: "30 days free with card", terms: { kind: "trial", card: true, days: 30 } },
  trial60: { label: "60 days free with card", terms: { kind: "trial", card: true, days: 60 } },
  trial90: { label: "90 days free with card", terms: { kind: "trial", card: true, days: 90 } },
  noCard30: { label: "30 days free without card", terms: { kind: "trial", card: false, days: 30 } },
  noCard90: { label: "90 days free without card", terms: { kind: "trial", card: false, days: 90 } },
  half: { label: "50% off for six months", terms: { kind: "percent", percent: 50, months: 6 } },
  foundingSolo: { label: "Founding Solo", plan: "solo", terms: { kind: "founding", cents: 2900 } },
  foundingStudio: { label: "Founding Studio", plan: "studio", terms: { kind: "founding", cents: 6900 } },
  complimentary: { label: "Complimentary", terms: { kind: "free" } },
  demo: { label: "Internal demonstration", terms: { kind: "free" } },
} as const satisfies Record<string, Template>;
export type OfferId = keyof typeof OFFERS;

function ensure(ok: unknown): asserts ok {
  if (!ok) throw new Error("Check the offer, plan, date and amount.");
}

function anniversary(day: string, months: number) {
  const date = new Date(day + "T12:00:00Z");
  const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months + 1, 0));
  target.setUTCDate(Math.min(date.getUTCDate(), target.getUTCDate()));
  return target.toISOString().slice(0, 10);
}

// Constraint: model local calendar days only. A preview can never schedule a charge or grant access.
export function previewOffer(plan: PlanKey, start: string, offer: OfferId | Terms) {
  ensure(plan === "solo" || plan === "studio");
  ensure(/^20\d\d-\d\d-\d\d$/.test(start) && addDays(start, 0) === start);
  let terms: Terms;
  if (typeof offer === "string") {
    ensure(Object.hasOwn(OFFERS, offer));
    const preset: Template = OFFERS[offer];
    ensure(!preset.plan || preset.plan === plan);
    terms = preset.terms;
  } else terms = offer;
  const standard = PLANS[plan].unitAmount;
  const fields = Object.keys(terms).sort().join(",");
  const whole = (n: number, max: number) => Number.isSafeInteger(n) && n >= 1 && n <= max;
  let regular = standard;
  let anchor = start;
  let intro = 0;
  let discountMonths = 0;
  let trialEnds: string | null = null;
  let cardRequired = true;
  switch (terms.kind) {
    case "standard":
      ensure(fields === "kind");
      break;
    case "free":
      ensure(fields === "kind");
      cardRequired = false;
      regular = 0;
      break;
    case "founding":
      ensure(fields === "cents,kind" && whole(terms.cents, standard));
      regular = terms.cents;
      break;
    case "trial":
      ensure(fields === "card,days,kind" && whole(terms.days, 365) && typeof terms.card === "boolean");
      cardRequired = terms.card;
      trialEnds = addDays(start, terms.days);
      anchor = trialEnds;
      break;
    case "intro":
      ensure(fields === "cents,kind,months" && whole(terms.cents, standard) && whole(terms.months, 24));
      intro = terms.cents;
      anchor = anniversary(start, terms.months);
      break;
    case "percent":
    case "fixed":
      ensure(whole(terms.months, 24));
      discountMonths = terms.months;
      if (terms.kind === "percent") {
        ensure(fields === "kind,months,percent" && whole(terms.percent, 99));
        regular = Math.round(standard * (100 - terms.percent) / 100);
      } else {
        ensure(fields === "cents,kind,months" && whole(terms.cents, standard - 1));
        regular = standard - terms.cents;
      }
      break;
    default: throw new Error("Unknown offer.");
  }
  const charges: { day: string; cents: number; phase: "intro" | "monthly" }[] = [];
  if (intro) charges.push({ day: start, cents: intro, phase: "intro" });
  if (cardRequired) {
    for (let i = 0; i < Math.max(12, discountMonths + 1); i++) {
      const cents = discountMonths && i >= discountMonths ? standard : regular;
      const day = terms.kind === "intro" ? anniversary(start, terms.months + i) : anniversary(anchor, i);
      charges.push({ day, cents, phase: "monthly" });
    }
  }
  const first = charges[0];
  const dueNow = first?.day === start ? first.cents : 0;
  return Object.freeze({ plan, start, standard, cardRequired, trialEnds, dueNow,
    recurringAtStart: first?.phase === "monthly" ? dueNow : 0,
    charges: Object.freeze(charges.map(row => Object.freeze(row))),
  });
}
