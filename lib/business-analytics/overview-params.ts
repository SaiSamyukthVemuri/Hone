import { CUSTOM_COMPARISONS, PERIOD_KINDS, type CustomComparison, type PeriodKind } from "./period";
import { ALL_PRACTITIONERS, type PractitionerFilter } from "./visit-metrics";

export type SeriesChoice = "money" | "visits";
export const SERIES_CHOICES: readonly SeriesChoice[] = ["money", "visits"];

export type OverviewParams = {
  periodKind: PeriodKind;
  from?: string;
  to?: string;
  compare: CustomComparison;
  practitioner: PractitionerFilter;
  series: SeriesChoice;
};

export const DEFAULT_PERIOD_KIND: PeriodKind = "month_to_date";

export type RawParams = Readonly<Record<string, string | readonly string[] | undefined>>;
export type ParamsResult = { ok: true; params: OverviewParams; notices: string[] } | { ok: false; error: "bad_request" };

const single = (raw: RawParams, key: string): { present: boolean; value: string | undefined; repeated: boolean } => {
  const v = raw[key];
  if (v === undefined) return { present: false, value: undefined, repeated: false };
  if (typeof v === "string") return { present: true, value: v, repeated: false };
  return { present: true, value: v[0], repeated: v.length !== 1 };
};

export function parseOverviewParams(raw: RawParams, opts: { strict: boolean; practitionerIds: ReadonlySet<string> }): ParamsResult {
  const notices: string[] = [];
  let bad = false;
  const fallback = (what: string) => {
    bad = true;
    notices.push(`The ${what} in the address was not recognised, so the default is shown.`);
  };
  const pick = <T extends string>(key: string, allowed: readonly T[], dflt: T, what: string): T => {
    const s = single(raw, key);
    if (!s.present) return dflt;
    if (s.repeated || s.value === undefined || !(allowed as readonly string[]).includes(s.value)) {
      fallback(what);
      return dflt;
    }
    return s.value as T;
  };

  const periodKind = pick<PeriodKind>("period", PERIOD_KINDS, DEFAULT_PERIOD_KIND, "period");
  const compare = pick<CustomComparison>("compare", CUSTOM_COMPARISONS, "preceding", "comparison");
  const series = pick<SeriesChoice>("series", SERIES_CHOICES, "money", "chart choice");

  let practitioner: PractitionerFilter = ALL_PRACTITIONERS;
  const p = single(raw, "practitioner");
  if (p.present) {
    if (p.repeated || p.value === undefined) fallback("practitioner");
    else if (p.value === "all") practitioner = ALL_PRACTITIONERS;
    else if (p.value === "unattributed") practitioner = { kind: "unattributed" };
    else if (opts.practitionerIds.has(p.value)) practitioner = { kind: "one", practitionerId: p.value };
    else fallback("practitioner");
  }

  const f = single(raw, "from");
  const t = single(raw, "to");
  if ((f.present && f.repeated) || (t.present && t.repeated)) fallback("dates");
  const from = f.present && !f.repeated ? f.value : undefined;
  const to = t.present && !t.repeated ? t.value : undefined;

  if (bad && opts.strict) return { ok: false, error: "bad_request" };
  return { ok: true, params: { periodKind, from, to, compare, practitioner, series }, notices };
}

export function overviewQuery(params: OverviewParams, patch: Partial<OverviewParams> = {}): string {
  const p = { ...params, ...patch };
  const q = new URLSearchParams();
  if (p.periodKind !== DEFAULT_PERIOD_KIND) q.set("period", p.periodKind);
  if (p.periodKind === "custom") {
    if (p.from) q.set("from", p.from);
    if (p.to) q.set("to", p.to);
    if (p.compare !== "preceding") q.set("compare", p.compare);
  }
  if (p.practitioner.kind === "one") q.set("practitioner", p.practitioner.practitionerId);
  else if (p.practitioner.kind === "unattributed") q.set("practitioner", "unattributed");
  if (p.series !== "money") q.set("series", p.series);
  const s = q.toString();
  return s ? `?${s}` : "";
}
