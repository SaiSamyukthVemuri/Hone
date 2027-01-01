import { describe, expect, it } from "vitest";
import { runReminderScanBatch, type ReminderScanLimits, type ReminderScanPass } from "@/lib/cron/reminder-scan-coordinator";
import { SMALL_SCAN_LIMITS } from "./helpers/small-scan-limits";
import { reminderWindowIso } from "@/lib/cron/reminder-schedule";
import { dueRangeFilter } from "@/lib/cron/reminder-candidate-query";
import { decideReminderSend, dueStartRanges, unionDueStartRanges, type DueStartRange } from "@/lib/sms/reminder-quiet-hours";

const MIN = 60_000;
const HOUR = 60 * MIN;
const ZONES = ["America/Toronto", "Asia/Kolkata"] as const;
const T0 = Date.parse("2026-12-14T05:00:00Z");
const SIM_HOURS = 30;
const PASSES: ReminderScanPass[] = ["email24h", "email2h", "sms24h", "sms2h"];

type Row = { id: string; starts_at: string; tz: string };

function postgrestOr(expr: string, row: Row) {
  const t = Date.parse(row.starts_at);
  return [...expr.matchAll(/and\(([^()]*)\)/g)].some(([, body]) => body.split(/,(?=(?:starts_at|id)\.)/).every((cond) => {
    const m = /^(starts_at|id)\.(gte|gt|lt|eq)\.(.*)$/.exec(cond);
    if (!m) throw new Error(`unexpected filter ${cond}`);
    const v = JSON.parse(m[3]) as string;
    if (m[1] === "id") { if (m[2] !== "gt") throw new Error(cond); return row.id > v; }
    const u = Date.parse(v);
    return m[2] === "gte" ? t >= u : m[2] === "gt" ? t > u : m[2] === "lt" ? t < u : t === u;
  }));
}
function fakeCoordinator() {
  const checkpoints = new Map<string, unknown>();
  let rotation: { version: 1; next: ReminderScanPass; known: ReminderScanPass[] } = { version: 1, next: "email24h", known: [] };
  return {
    acquire: async () => "token",
    rotation: async () => ({ ...rotation, known: [...rotation.known] }),
    checkpoint: async (_t: string, pass: ReminderScanPass) => (checkpoints.has(pass) ? structuredClone(checkpoints.get(pass)) : null),
    renew: async () => true,
    save: async (_t: string, pass: ReminderScanPass, state: unknown, rot: typeof rotation) => {
      checkpoints.set(pass, structuredClone(state));
      rotation = { ...rot, known: [...rot.known] };
      return true;
    },
    release: async () => undefined,
  } as unknown as Parameters<typeof runReminderScanBatch>[0]["coordinator"];
}

const kindOf = (pass: ReminderScanPass) => (pass.endsWith("24h") ? "24h" : "2h");

async function simulate(perHour: number, filterDue: boolean, zones: readonly string[] = ZONES, limits?: Partial<ReminderScanLimits>) {
  const rows: Row[] = Array.from({ length: Math.round(48 * perHour) }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
    starts_at: new Date(T0 + Math.round((i * HOUR) / perHour)).toISOString(),
    tz: zones[i % zones.length],
  }));
  const sends = new Map<string, number>();
  const coordinator = fakeCoordinator();
  const ticks: number[] = [];
  for (let t = T0; t < T0 + SIM_HOURS * HOUR; t += 15 * MIN) ticks.push(t);
  for (const now of ticks) {
    const memo = new Map<string, DueStartRange[]>();
    await runReminderScanBatch<Row>({
      coordinator,
      limits,
      now: () => now,
      sleep: async () => undefined,
      readPage: async (pass, q) => {
        const from = Date.parse(q.startIso), to = Date.parse(q.endIso);
        let ranges: DueStartRange[] | null = null;
        if (filterDue && pass.startsWith("sms")) {
          const key = `${pass}|${from}|${to}`;
          if (!memo.has(key)) memo.set(key, unionDueStartRanges(zones.map((tz) => dueStartRanges(kindOf(pass), tz, now, from, to)!)));
          ranges = memo.get(key)!;
        }
        const or = ranges ? dueRangeFilter(ranges, q.after) : null;
        if (ranges && !or) return [];
        return rows
          .filter((r) => !sends.has(`${pass}:${r.id}`))
          .filter((r) => { const s = Date.parse(r.starts_at); return s >= from && s <= to; })
          .filter((r) => (or ? postgrestOr(or, r) : !q.after || r.starts_at > q.after.startsAt || (r.starts_at === q.after.startsAt && r.id > q.after.id)))
          .slice(0, q.limit);
      },
      handle: async (pass, row) => {
        if (pass.startsWith("sms") && decideReminderSend(kindOf(pass), Date.parse(row.starts_at), row.tz, now).action !== "send") return { kind: "skipped", attempted: false };
        const key = `${pass}:${row.id}`;
        sends.set(key, (sends.get(key) ?? 0) + 1);
        return { kind: "processed", attempted: true };
      },
    });
  }
  const dropped: Record<ReminderScanPass, string[]> = { email24h: [], email2h: [], sms24h: [], sms2h: [] };
  const due: Record<ReminderScanPass, number> = { email24h: 0, email2h: 0, sms24h: 0, sms2h: 0 };
  const settled = (t: number) => t >= T0 + HOUR && t < T0 + SIM_HOURS * HOUR - HOUR;
  for (const r of rows) {
    const start = Date.parse(r.starts_at);
    for (const pass of PASSES) {
      let first: number | undefined;
      if (pass.startsWith("sms")) first = ticks.find((t) => decideReminderSend(kindOf(pass), start, r.tz, t).action === "send");
      else { const lead = (kindOf(pass) === "24h" ? 24 : 2) * HOUR; first = ticks.find((t) => { const w = reminderWindowIso(kindOf(pass), t); return start >= Date.parse(w.startIso) && start <= Date.parse(w.endIso); }); if (first !== undefined && start - first < lead - HOUR) first = undefined; }
      if (first === undefined || !settled(first)) continue;
      due[pass]++;
      if (!sends.has(`${pass}:${r.id}`)) dropped[pass].push(`${r.tz} ${r.starts_at}`);
    }
  }
  const duplicates = [...sends].filter(([, n]) => n > 1).map(([k]) => k);
  return { due, dropped, duplicates };
}

const counts = (d: Record<ReminderScanPass, string[]>) => Object.fromEntries(PASSES.map((p) => [p, d[p].length]));

describe("the due-start filter as sent to the database", () => {
  const at = (iso: string) => Date.parse(iso);
  it("combines the ranges with the scan cursor so a page resumes inside a range and skips earlier ranges", () => {
    const ranges = [{ fromMs: at("2026-12-14T13:00:00Z"), untilMs: at("2026-12-14T14:00:00Z") }, { fromMs: at("2026-12-14T16:00:00Z"), untilMs: at("2026-12-14T16:30:00Z") }];
    expect(dueRangeFilter(ranges, null)).toBe('and(starts_at.gte."2026-12-14T13:00:00.000Z",starts_at.lt."2026-12-14T14:00:00.000Z"),and(starts_at.gte."2026-12-14T16:00:00.000Z",starts_at.lt."2026-12-14T16:30:00.000Z")');
    expect(dueRangeFilter(ranges, { startsAt: "2026-12-14T13:30:00+00:00", id: "b" })).toBe('and(starts_at.eq."2026-12-14T13:30:00+00:00",id.gt."b"),and(starts_at.gt."2026-12-14T13:30:00+00:00",starts_at.lt."2026-12-14T14:00:00.000Z"),and(starts_at.gte."2026-12-14T16:00:00.000Z",starts_at.lt."2026-12-14T16:30:00.000Z")');
    expect(dueRangeFilter(ranges, { startsAt: "2026-12-14T16:30:00+00:00", id: "b" })).toBeNull();
  });
});

describe("reminder scan under load, all four passes through the real coordinator (24/7 bookings, two studio time zones)", () => {
  it("control: at the original per-run limits, reading every row in the wider SMS windows drops due SMS reminders at 50 appointments an hour", async () => {
    const { dropped } = await simulate(50, false, ZONES, SMALL_SCAN_LIMITS);
    expect(dropped.sms2h.length + dropped.sms24h.length).toBeGreaterThan(20);
  }, 120_000);
  it.each([["two zones", ZONES], ["one zone, so every morning and evening burst lands at once", ["America/Toronto"]]] as const)("with the due-start filter, at 50 appointments an hour (%s) no due reminder in any pass is lost and none is sent twice", async (_label, zones) => {
    const { due, dropped, duplicates } = await simulate(50, true, zones);
    for (const pass of PASSES) expect(due[pass], pass).toBeGreaterThan(300);
    expect({ counts: counts(dropped), first: PASSES.flatMap((p) => dropped[p].slice(0, 2).map((x) => `${p} ${x}`)) }).toEqual({ counts: { email24h: 0, email2h: 0, sms24h: 0, sms2h: 0 }, first: [] });
    expect(duplicates).toEqual([]);
  }, 120_000);
});
