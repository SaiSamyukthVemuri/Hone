import { describe, expect, it } from "vitest";
import { utcInstantFromLocal } from "@/lib/booking/tz";
import { monthRange, shiftYearMonth } from "@/lib/finance/statement-period";
import { statementMoneySummary } from "@/lib/billing/visit-money";

// Phase 20: one simulated year per studio profile. Monthly statement windows (local month -> UTC window, as
// statement-directory-read and financial-briefing build them) must place every visit in exactly one month,
// the month of its local date, across both DST changes; and twelve monthly money summaries must add up to the year.
type Profile = { name: string; tz: string; practitioners: number; visitsPerMonth: (m: number) => number };
const PROFILES: Profile[] = [
  { name: "CA solo", tz: "America/Toronto", practitioners: 1, visitsPerMonth: () => 60 },
  { name: "US solo", tz: "America/Los_Angeles", practitioners: 1, visitsPerMonth: () => 60 },
  { name: "multi-practitioner with receptionist", tz: "America/Vancouver", practitioners: 4, visitsPerMonth: () => 240 },
  { name: "growing studio", tz: "America/Halifax", practitioners: 1, visitsPerMonth: (m) => 20 + m * 25 },
  { name: "edge: half-hour zone", tz: "America/St_Johns", practitioners: 2, visitsPerMonth: () => 80 },
  { name: "edge: no DST", tz: "America/Phoenix", practitioners: 1, visitsPerMonth: () => 60 },
];
const YEAR_START = "2027-01";

function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}
const intlMonth = (d: Date, tz: string) => {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit" }).formatToParts(d);
  return `${parts.find((x) => x.type === "year")!.value}-${parts.find((x) => x.type === "month")!.value}`;
};
const pad = (n: number) => String(n).padStart(2, "0");
const daysIn = (ym: string) => new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).getUTCDate();

type Visit = { at: Date; localMonth: string; practitioner: number; collected: number; refunded: number; partial: number };

function simulate(p: Profile, seed: number): Visit[] {
  const r = rng(seed);
  const out: Visit[] = [];
  for (let m = 0; m < 12; m++) {
    const ym = shiftYearMonth(YEAR_START, m);
    for (let i = 0; i < p.visitsPerMonth(m); i++) {
      const forced = i < 6;
      const day = forced ? [1, 1, daysIn(ym), daysIn(ym), 1 + Math.floor(daysIn(ym) / 2), 1 + Math.floor(daysIn(ym) / 2)][i] : 1 + Math.floor(r() * daysIn(ym));
      const minutes = forced ? [0, 30, 23 * 60 + 59, 23 * 60 + 30, 2 * 60 + 30, 1 * 60 + 30][i] : 7 * 60 + Math.floor(r() * 15 * 60);
      const localDate = `${ym}-${pad(day)}`;
      const at = utcInstantFromLocal(localDate, `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`, p.tz);
      const amt = 5000 + Math.floor(r() * 30) * 500;
      const shape = r();
      const refunded = shape < 0.05 ? amt : 0;
      const partial = shape >= 0.05 && shape < 0.12 ? 500 * (1 + Math.floor(r() * 4)) : 0;
      out.push({ at, localMonth: intlMonth(at, p.tz), practitioner: Math.floor(r() * p.practitioners), collected: refunded ? 0 : amt, refunded, partial });
    }
  }
  return out;
}

function monthWindow(ym: string, tz: string) {
  const range = monthRange(ym);
  return { start: utcInstantFromLocal(range.startLocal, "00:00", tz).getTime(), end: utcInstantFromLocal(range.endLocalExclusive, "00:00", tz).getTime() };
}

describe.each(PROFILES)("Phase 20 year simulation: $name ($tz)", (p) => {
  const visits = simulate(p, 2027 + p.tz.length);
  const months = Array.from({ length: 12 }, (_, m) => shiftYearMonth(YEAR_START, m));
  const windows = new Map(months.map((ym) => [ym, monthWindow(ym, p.tz)]));

  it("consecutive monthly windows tile the year with no gap and no overlap", () => {
    for (let m = 0; m < 11; m++) expect(monthWindow(months[m], p.tz).end).toBe(monthWindow(months[m + 1], p.tz).start);
  });

  it("every visit falls in exactly one monthly window, the month of its local date", () => {
    for (const v of visits) {
      const hits = months.filter((ym) => { const w = windows.get(ym)!; return v.at.getTime() >= w.start && v.at.getTime() < w.end; });
      expect(hits, `${v.at.toISOString()} local month ${v.localMonth}`).toEqual([v.localMonth]);
    }
  });

  it("twelve monthly money summaries add up to the annual summary, overall and per practitioner", () => {
    const sum = (vs: Visit[]) => {
      const paid = vs.reduce((n, v) => n + v.collected, 0);
      const refunded = vs.reduce((n, v) => n + v.refunded, 0);
      const partial = vs.reduce((n, v) => n + v.partial, 0);
      return statementMoneySummary({ paidCents: paid, refundedCents: refunded }, partial, 0);
    };
    const inMonth = (ym: string) => { const w = windows.get(ym)!; return visits.filter((v) => v.at.getTime() >= w.start && v.at.getTime() < w.end); };
    const year = sum(visits);
    const monthly = months.map((ym) => sum(inMonth(ym)));
    for (const k of Object.keys(year) as (keyof typeof year)[]) {
      if (typeof year[k] !== "number") continue;
      expect(monthly.reduce((n, s) => n + (s[k] as number), 0), String(k)).toBe(year[k]);
    }
    for (let pr = 0; pr < p.practitioners; pr++) {
      const mine = visits.filter((v) => v.practitioner === pr);
      const monthlyMine = months.map((ym) => inMonth(ym).filter((v) => v.practitioner === pr).length).reduce((a, b) => a + b, 0);
      expect(monthlyMine).toBe(mine.length);
    }
    expect(months.map((ym) => inMonth(ym).length).reduce((a, b) => a + b, 0)).toBe(visits.length);
  });
});
