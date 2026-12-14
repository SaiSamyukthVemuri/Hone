import { afterAll, describe, expect, it } from "vitest";
import { PostgrestClient } from "@supabase/postgrest-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { adminQuery, closePool } from "./helpers/harness";
import { dropSynthStudio, seedSynthStudioB, type SynthStudio } from "./helpers/synth-fleet";
import { getAvailableSlots } from "@/lib/booking/slots";
import { E2E_SUPABASE_URL, E2E_SERVICE_ROLE_KEY } from "../../e2e/helpers/local-env";

const supabase = new PostgrestClient(`${E2E_SUPABASE_URL}/rest/v1`, {
  headers: { apikey: E2E_SERVICE_ROLE_KEY, Authorization: `Bearer ${E2E_SERVICE_ROLE_KEY}` },
}) as unknown as SupabaseClient;

const MIN = 60_000;
const SEED = Number(process.env.QA_P15_SEED ?? 20261214);
const CASES = Number(process.env.QA_P15_CASES ?? 18);

const ZONES = ["America/Toronto", "America/Los_Angeles", "America/Halifax", "Europe/London", "Australia/Sydney", "Asia/Kolkata"] as const;
const DATES = ["2027-03-14", "2027-11-07", "2027-03-28", "2027-10-31", "2027-04-04", "2027-10-03", "2027-06-16", "2027-01-20", "2027-08-02"] as const;
const BUFFERS = [0, 5, 10, 15, 30] as const;
const DURATIONS = [30, 45, 60, 90] as const;

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

function wallParts(ms: number, tz: string) {
  const f = new Intl.DateTimeFormat("en-GB", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const p: Record<string, string> = {};
  for (const x of f.formatToParts(new Date(ms))) p[x.type] = x.value;
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
}

function oracleLocalToUtc(date: string, minutes: number, tz: string): number {
  const naive = Date.parse(`${date}T00:00:00Z`) + minutes * MIN;
  const hits: number[] = [];
  for (let off = -14 * 60; off <= 14 * 60; off += 15) {
    const u = naive - off * MIN;
    const w = wallParts(u, tz);
    if (w.date === date && w.minutes === minutes) hits.push(u);
  }
  if (hits.length === 0) throw new Error(`oracle_nonexistent_local_time:${date}:${minutes}:${tz}`);
  return Math.min(...hits);
}

type Win = { open: boolean; openMin: number; closeMin: number };
type Interval = { s: number; e: number };
type DayModel = {
  win: Win;
  blockout: boolean;
  appts: Interval[];
  blocks: Interval[];
};

type Scenario = {
  tz: string;
  buffer: number;
  duration: number;
  dates: string[];
  studioDefault: Map<number, Win>;
  practDefault: Map<string, Map<number, Win>>;
  studioOverride: Map<string, Win>;
  practOverride: Map<string, Map<string, Win>>;
  blockoutDates: Set<string>;
  appts: Map<string, Interval[]>;
  blocks: Map<string | null, Interval[]>;
};

const dowOf = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();

function oracleWindow(sc: Scenario, p: string, date: string): Win {
  const closed: Win = { open: false, openMin: 0, closeMin: 0 };
  return (
    sc.practOverride.get(p)?.get(date) ??
    sc.studioOverride.get(date) ??
    sc.practDefault.get(p)?.get(dowOf(date)) ??
    sc.studioDefault.get(dowOf(date)) ??
    closed
  );
}

function dayModel(sc: Scenario, p: string, date: string): DayModel {
  return {
    win: oracleWindow(sc, p, date),
    blockout: sc.blockoutDates.has(date),
    appts: sc.appts.get(p) ?? [],
    blocks: [
      ...(sc.blocks.get(null) ?? []),
      ...(sc.blocks.get(p) ?? []),
      ...[...sc.blockoutDates].map((closedDate) => {
        const nextDate = new Date(Date.parse(`${closedDate}T00:00:00Z`) + 24 * 60 * MIN).toISOString().slice(0, 10);
        return { s: oracleLocalToUtc(closedDate, 0, sc.tz), e: oracleLocalToUtc(nextDate, 0, sc.tz) };
      }),
    ],
  };
}

const overlaps = (a: Interval, b: Interval) => a.s < b.e && b.s < a.e;

function hoursOk(sc: Scenario, m: DayModel, date: string, s: number): boolean {
  if (m.blockout || !m.win.open) return false;
  const open = oracleLocalToUtc(date, m.win.openMin, sc.tz);
  const close = oracleLocalToUtc(date, m.win.closeMin, sc.tz);
  const end = s + sc.duration * MIN;
  return s >= open && end <= close && wallParts(s, sc.tz).date === date;
}

function apptGapOk(sc: Scenario, m: DayModel, s: number): boolean {
  const mine = { s, e: s + (sc.duration + sc.buffer) * MIN };
  return m.appts.every((a) => !overlaps(mine, { s: a.s, e: a.e + sc.buffer * MIN }));
}

function softBufferOnlyConflict(sc: Scenario, m: DayModel, s: number): boolean {
  const mine = { s, e: s + (sc.duration + sc.buffer) * MIN };
  const actual = { s, e: s + sc.duration * MIN };
  return m.appts.some((a) => overlaps(mine, { s: a.s, e: a.e + sc.buffer * MIN }) && !overlaps(actual, a));
}

function blockOk(sc: Scenario, m: DayModel, s: number, withBuffer: boolean): boolean {
  const mine = { s, e: s + (sc.duration + (withBuffer ? sc.buffer : 0)) * MIN };
  return m.blocks.every((b) => !overlaps(mine, b));
}

function bufferBeforeBlock(sc: Scenario, m: DayModel, s: number): boolean {
  const actual = { s, e: s + sc.duration * MIN };
  const occupied = { s, e: actual.e + sc.buffer * MIN };
  return m.blocks.some((block) => overlaps(occupied, block) && !overlaps(actual, block));
}

function pickWin(r: () => number): Win {
  if (r() < 0.15) return { open: false, openMin: 0, closeMin: 0 };
  const openMin = 6 * 60 + Math.floor(r() * 21) * 15;
  const closeMin = Math.max(openMin + 120, 14 * 60 + Math.floor(r() * 29) * 15);
  return { open: true, openMin, closeMin: Math.min(closeMin, 22 * 60) };
}

type Seeded = { studio: SynthStudio; sc: Scenario; serviceId: string; practitioners: string[] };

async function seedScenario(r: () => number): Promise<Seeded> {
  const studio = await seedSynthStudioB();
  const practitioners = studio.practitioners.map((p) => p.practitionerId);
  const tz = ZONES[Math.floor(r() * ZONES.length)];
  const buffer = BUFFERS[Math.floor(r() * BUFFERS.length)];
  const duration = DURATIONS[Math.floor(r() * DURATIONS.length)];
  const pool = [...DATES];
  const dates: string[] = [];
  while (dates.length < 3) dates.push(pool.splice(Math.floor(r() * pool.length), 1)[0]);
  await adminQuery(
    `update public.studios set practitioner_capacity_enabled = true, practitioner_capacity_booking_enabled = true,
       public_practitioner_choice_enabled = true, timezone = $2, buffer_minutes = $3 where id = $1`,
    [studio.studioId, tz, buffer],
  );
  const svc = await adminQuery(
    `insert into public.services (id, studio_id, name, default_duration_minutes, price_cents, active)
     values ($1,$2,'Model service',$3,0,true) returning id`,
    [randomUUID(), studio.studioId, duration],
  );
  const serviceId = svc.rows[0].id as string;
  for (const p of practitioners) {
    await adminQuery(`insert into public.service_practitioners (studio_id, service_id, practitioner_id) values ($1,$2,$3) on conflict do nothing`, [studio.studioId, serviceId, p]);
  }

  const sc: Scenario = {
    tz, buffer, duration, dates,
    studioDefault: new Map(), practDefault: new Map(), studioOverride: new Map(), practOverride: new Map(),
    blockoutDates: new Set(), appts: new Map(), blocks: new Map(),
  };
  const putWin = (table: "default" | "override", p: string | null, key: number | string, w: Win) =>
    table === "default"
      ? adminQuery(
          `insert into public.studio_availability_default (id, studio_id, practitioner_id, day_of_week, is_open, open_time, close_time)
           values (gen_random_uuid(),$1,$2,$3,$4,$5,$6)`,
          [studio.studioId, p, key, w.open, w.open ? hhmm(w.openMin) : null, w.open ? hhmm(w.closeMin) : null],
        )
      : adminQuery(
          `insert into public.studio_availability_overrides (id, studio_id, practitioner_id, effective_date, is_open, open_time, close_time)
           values (gen_random_uuid(),$1,$2,$3,$4,$5,$6)`,
          [studio.studioId, p, key, w.open, w.open ? hhmm(w.openMin) : null, w.open ? hhmm(w.closeMin) : null],
        );

  for (let d = 0; d < 7; d++) {
    if (r() < 0.9) {
      const w = pickWin(r);
      sc.studioDefault.set(d, w);
      await putWin("default", null, d, w);
    }
    for (const p of practitioners.slice(1)) {
      if (r() < 0.3) {
        const w = pickWin(r);
        if (!sc.practDefault.has(p)) sc.practDefault.set(p, new Map());
        sc.practDefault.get(p)!.set(d, w);
        await putWin("default", p, d, w);
      }
    }
  }
  for (const date of dates) {
    if (r() < 0.3) {
      const w = pickWin(r);
      sc.studioOverride.set(date, w);
      await putWin("override", null, date, w);
    }
    for (const p of practitioners) {
      if (r() < 0.25) {
        const w = pickWin(r);
        if (!sc.practOverride.has(p)) sc.practOverride.set(p, new Map());
        sc.practOverride.get(p)!.set(date, w);
        await putWin("override", p, date, w);
      }
    }
    if (r() < 0.1) {
      sc.blockoutDates.add(date);
      await adminQuery(`insert into public.studio_blockouts (studio_id, starts_on, ends_on) values ($1,$2,$2)`, [studio.studioId, date]);
    }
  }

  const randomInstant = (date: string, minLen: number, maxLen: number): Interval => {
    const startMin = 7 * 60 + Math.floor(r() * 52) * 15 + (r() < 0.2 ? 7 : 0);
    const len = minLen + Math.floor(r() * ((maxLen - minLen) / 5 + 1)) * 5;
    const s = oracleLocalToUtc(date, startMin, tz);
    return { s, e: s + len * MIN };
  };

  for (const date of dates) {
    const blockCount = Math.floor(r() * 3);
    for (let i = 0; i < blockCount; i++) {
      const scoped = r() < 0.5 ? practitioners[Math.floor(r() * practitioners.length)] : null;
      const iv = randomInstant(date, 15, 120);
      try {
        await adminQuery(
          `insert into public.studio_timed_blocks (studio_id, practitioner_id, starts_at, ends_at, category) values ($1,$2,$3,$4,'break')`,
          [studio.studioId, scoped, new Date(iv.s).toISOString(), new Date(iv.e).toISOString()],
        );
        if (!sc.blocks.has(scoped)) sc.blocks.set(scoped, []);
        sc.blocks.get(scoped)!.push(iv);
      } catch {
        continue;
      }
    }
    for (const p of practitioners) {
      const n = Math.floor(r() * 4);
      for (let i = 0; i < n; i++) {
        const iv = randomInstant(date, 15, 120);
        try {
          await adminQuery(
            `insert into public.appointments (studio_id, client_id, service_id, practitioner_id, starts_at, ends_at, duration_minutes, status, booked_outside_availability)
             values ($1,$2,$3,$4,$5,$6,$7,'confirmed',true)`,
            [studio.studioId, studio.clientId, serviceId, p, new Date(iv.s).toISOString(), new Date(iv.e).toISOString(), (iv.e - iv.s) / MIN],
          );
          if (!sc.appts.has(p)) sc.appts.set(p, []);
          sc.appts.get(p)!.push(iv);
        } catch {
          continue;
        }
      }
    }
  }

  if (r() < 0.5) {
    const start = 11 * 60 + Math.floor(r() * 8) * 15;
    const scoped = r() < 0.5 ? practitioners[1] : null;
    const days = [0, 1, 2, 3, 4, 5, 6].filter(() => r() < 0.6);
    if (days.length > 0) {
      const rule = await adminQuery(
        `insert into public.studio_recurring_break_rules (studio_id, practitioner_id, label, days_of_week, start_local_time, end_local_time)
         values ($1,$2,'Lunch',$3,$4,$5) returning id`,
        [studio.studioId, scoped, days, hhmm(start), hhmm(start + 30)],
      ).catch(() => null);
      if (rule) {
        const horizon = [...dates].sort().at(-1)!;
        const ok = await adminQuery(`select public.materialize_recurring_break_rule($1,$2::date)`, [rule.rows[0].id, horizon])
          .then(() => true)
          .catch(() => false);
        if (ok) {
          const occ = await adminQuery(
            `select starts_at, ends_at from public.studio_recurring_break_occurrences where rule_id = $1`,
            [rule.rows[0].id],
          );
          if (!sc.blocks.has(scoped)) sc.blocks.set(scoped, []);
          for (const row of occ.rows) {
            sc.blocks.get(scoped)!.push({ s: new Date(row.starts_at).getTime(), e: new Date(row.ends_at).getTime() });
          }
          for (const date of dates) {
            if (!days.includes(dowOf(date))) continue;
            const expected = oracleLocalToUtc(date, start, tz);
            const has = occ.rows.some((row) => new Date(row.starts_at).getTime() === expected);
            expect(has, `recurring break occurrence for ${date} ${tz}`).toBe(true);
          }
        }
      }
    }
  }
  return { studio, sc, serviceId, practitioners };
}

async function validator(s: Seeded, p: string, start: number): Promise<string> {
  const res = await adminQuery(
    `select public.validate_appointment_availability($1,$2,$3,$4,$5,null,false) as v`,
    [s.studio.studioId, p, s.serviceId, new Date(start).toISOString(), new Date(start + s.sc.duration * MIN).toISOString()],
  );
  return res.rows[0].v as string;
}

async function writeProbe(s: Seeded, p: string, start: number): Promise<string> {
  try {
    await adminQuery(
      `do $probe$ begin
         insert into public.appointments (studio_id, client_id, service_id, practitioner_id, starts_at, ends_at, duration_minutes, status)
         values ('${s.studio.studioId}','${s.studio.clientId}','${s.serviceId}','${p}',
                 '${new Date(start).toISOString()}','${new Date(start + s.sc.duration * MIN).toISOString()}',${s.sc.duration},'confirmed');
         raise exception 'qa_probe_accepted' using errcode = 'P0001';
       end $probe$`,
    );
    return "no_rollback";
  } catch (e) {
    const err = e as { code?: string; message?: string };
    if (err.message?.includes("qa_probe_accepted")) return "accepted";
    return err.code ?? "error";
  }
}

async function sqlCandidates(s: Seeded, p: string, date: string): Promise<number[] | string> {
  try {
    const res = await adminQuery(
      `select c from public.public_booking_slot_candidates_for_practitioner($1,$2::date,$3,$4) c order by c`,
      [s.studio.studioId, date, s.sc.duration, p],
    );
    return res.rows.map((row) => new Date(row.c).getTime());
  } catch (e) {
    return (e as { code?: string }).code ?? "error";
  }
}

type Finding = { kind: string; detail: string };
const findings: Finding[] = [];
const stats = { cases: 0, days: 0, slots: 0, probes: 0, sqlCompared: 0, blockBufferProbes: 0 };

afterAll(async () => {
  const kinds: Record<string, number> = {};
  for (const f of findings) kinds[f.kind] = (kinds[f.kind] ?? 0) + 1;
  console.log(JSON.stringify({ qa_p15_kinds: kinds }));
  console.log(JSON.stringify({ qa_p15_model: { seed: SEED, stats, findings: findings.slice(0, 40), findingCount: findings.length } }, null, 1));
  await closePool();
});

describe("QA-P15: independent availability model vs slot engine, SQL candidates, validator and write authority", () => {
  for (let c = 0; c < CASES; c++) {
    it(`randomized studio case ${c}`, async () => {
      const r = rng(SEED + c * 7919);
      const s = await seedScenario(r);
      stats.cases++;
      const { sc } = s;
      try {
        for (const date of sc.dates) {
          for (const p of s.practitioners) {
            stats.days++;
            const m = dayModel(sc, p, date);
            const tag = `case=${c} tz=${sc.tz} date=${date} p=${s.practitioners.indexOf(p)} buf=${sc.buffer} dur=${sc.duration}`;
            const slots = await getAvailableSlots(
              supabase,
              { id: s.studio.studioId, timezone: sc.tz, default_appointment_duration_minutes: sc.duration, buffer_minutes: sc.buffer, practitioner_capacity_enabled: true } as Parameters<typeof getAvailableSlots>[1],
              date,
              sc.duration,
              undefined,
              p,
            );
            const offered = slots.map((x) => Date.parse(x.start));
            stats.slots += offered.length;

            for (const st of offered) {
              const iso = new Date(st).toISOString();
              if (!(hoursOk(sc, m, date, st) && apptGapOk(sc, m, st) && blockOk(sc, m, st, true))) {
                findings.push({ kind: "ts_offers_oracle_invalid", detail: `${tag} start=${iso}` });
              }
              const v = await validator(s, p, st);
              if (v !== "ok") findings.push({ kind: "ts_offer_rejected_by_validator", detail: `${tag} start=${iso} verdict=${v}` });
              const w = await writeProbe(s, p, st);
              if (w !== "accepted") findings.push({ kind: "ts_offer_rejected_by_write", detail: `${tag} start=${iso} code=${w}` });
            }

            if (!m.blockout && m.win.open) {
              for (let k = m.win.openMin; k + sc.duration <= m.win.closeMin; k += 60) {
                const st = oracleLocalToUtc(date, k, sc.tz);
                const tsRule = hoursOk(sc, m, date, st) && apptGapOk(sc, m, st) && blockOk(sc, m, st, true);
                if (tsRule && !offered.includes(st)) {
                  findings.push({ kind: "oracle_valid_grid_start_not_offered", detail: `${tag} start=${new Date(st).toISOString()}` });
                }
              }
            } else if (offered.length > 0) {
              findings.push({ kind: "closed_day_offers_slots", detail: `${tag} n=${offered.length}` });
            }

            const sql = await sqlCandidates(s, p, date);
            if (typeof sql !== "string") {
              stats.sqlCompared++;
              const a = [...offered].sort((x, y) => x - y).join(",");
              const b = [...sql].sort((x, y) => x - y).join(",");
              if (a !== b) findings.push({ kind: "sql_candidates_differ_from_ts", detail: `${tag} ts=${offered.length} sql=${sql.length}` });
            } else {
              findings.push({ kind: "sql_candidates_error", detail: `${tag} code=${sql}` });
            }

            const dayStart = oracleLocalToUtc(date, 5 * 60, sc.tz);
            for (let t = dayStart; t <= dayStart + 18 * 60 * MIN; t += 30 * MIN) {
              stats.probes++;
              const iso = new Date(t).toISOString();
              const hours = hoursOk(sc, m, date, t);
              const blockGap = bufferBeforeBlock(sc, m, t);
              if (blockGap) stats.blockBufferProbes++;
              const bufferConflict = softBufferOnlyConflict(sc, m, t) || blockGap;
              const expectValidator = m.blockout || !m.win.open
                ? "practitioner_closed"
                : !hours ? "outside_availability" : bufferConflict ? "buffer_conflict" : "ok";
              const v = await validator(s, p, t);
              if (v !== expectValidator) findings.push({ kind: "validator_vs_oracle", detail: `${tag} t=${iso} expected=${expectValidator} got=${v}` });
              const dbBlockOk = blockOk(sc, m, t, false);
              const actualApptOverlap = m.appts.some((a) => overlaps({ s: t, e: t + sc.duration * MIN }, a));
              const expectWrite = bufferConflict ? "HB001" : actualApptOverlap || !dbBlockOk || m.blockout ? "23P01" : "accepted";
              const w = await writeProbe(s, p, t);
              if (w !== expectWrite) findings.push({ kind: "write_vs_oracle", detail: `${tag} t=${iso} expected=${expectWrite} got=${w}` });
            }
          }
        }
      } finally {
        await dropSynthStudio(s.studio);
      }
    }, 240_000);
  }

  it("reports no model disagreement", () => {
    expect(findings, JSON.stringify(findings.slice(0, 10), null, 1)).toEqual([]);
  });
});
