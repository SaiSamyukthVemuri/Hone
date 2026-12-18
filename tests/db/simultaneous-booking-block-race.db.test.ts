import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { adminQuery, asUser, closePool, enableFrontDesk } from "./helpers/harness";
import { dropSynthStudio, seedSynthStudioB, type SynthStudio } from "./helpers/synth-fleet";
let B: SynthStudio;
let serviceId: string;
let deskUserId: string;
const owner = () => B.practitioners[0].practitionerId;
const member = () => B.practitioners[1].practitionerId;
const DATE = "2031-09-16";
const DOW = new Date(`${DATE}T12:00:00Z`).getUTCDay();
const T = (hhmm: string) => `${DATE}T${hhmm}:00.000Z`;
const plus = (hhmm: string, minutes: number) => {
  const [h, m] = hhmm.split(":").map(Number);
  const t = h * 60 + m + minutes;
  return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
};
const hash64 = () => (randomUUID() + randomUUID()).replace(/-/g, "");
type Outcome = { kind: "created" | "refused" | "error"; detail: string; ctx?: string };
const HONEST_REFUSALS = new Set(["23P01", "buffer_conflict"]);
const classify = (e: unknown): Outcome => {
  const code = (e as { code?: string }).code ?? "unknown";
  const pg = e as { detail?: string; where?: string };
  return { kind: HONEST_REFUSALS.has(code) ? "refused" : "error", detail: code, ctx: `${pg.detail ?? ""} | ${pg.where ?? ""}`.replace(/\s+/g, " ").trim() };
};
async function setup(capacity: boolean) {
  B = await seedSynthStudioB();
  await adminQuery(
    `update public.studios set practitioner_capacity_enabled = $2, practitioner_capacity_booking_enabled = $2, timezone = 'UTC', buffer_minutes = 30 where id = $1`,
    [B.studioId, capacity],
  );
  const svc = await adminQuery(
    `insert into public.services (id, studio_id, name, default_duration_minutes, price_cents, active) values ($1,$2,'Consult',60,0,true) returning id`,
    [randomUUID(), B.studioId],
  );
  serviceId = svc.rows[0].id as string;
  await adminQuery(
    `insert into public.studio_availability_default (id, studio_id, day_of_week, is_open, open_time, close_time) values (gen_random_uuid(),$1,$2,true,'00:00','23:59')`,
    [B.studioId, DOW],
  );
  for (const p of B.practitioners) {
    await adminQuery(`insert into public.service_practitioners (studio_id, service_id, practitioner_id) values ($1,$2,$3) on conflict do nothing`, [B.studioId, serviceId, p.practitionerId]);
  }
  deskUserId = randomUUID();
  await adminQuery("insert into auth.users(id,email) values ($1,$2)", [deskUserId, `desk-${deskUserId.slice(0, 8)}@harness.local`]);
  await enableFrontDesk(B.studioId); // since 0390 a receptionist needs the studio's Front Desk switched on and a seat
  await adminQuery("insert into public.studio_receptionists(studio_id,user_id,display_name,active) values ($1,$2,'Synthetic Front Desk',true)", [B.studioId, deskUserId]);
}
const blocker = (start: string, practitionerId: string | null) => async (): Promise<Outcome> => {
  try {
    await adminQuery(
      `insert into public.studio_timed_blocks (id, studio_id, starts_at, ends_at, category, practitioner_id) values ($1,$2,$3::timestamptz,$3::timestamptz + interval '60 minutes','break',$4)`,
      [randomUUID(), B.studioId, start, practitionerId],
    );
    return { kind: "created", detail: "block created" };
  } catch (e) {
    return classify(e);
  }
};
const bookerService = (target: () => string, start: string) => async (): Promise<Outcome> => {
  try {
    const r = await adminQuery(
      `select * from public.create_internal_appointment_v2($1,$2,$3,$4,$5,$6::timestamptz,$7,null,null,false)`,
      [B.studioId, owner(), target(), B.clientId, serviceId, start, hash64()],
    );
    const result = (r.rows[0] as { result: string }).result;
    return result === "created" ? { kind: "created", detail: "created" } : { kind: HONEST_REFUSALS.has(result) ? "refused" : "error", detail: result };
  } catch (e) {
    return classify(e);
  }
};
const bookerDesk = (target: () => string, start: string) => async (): Promise<Outcome> => {
  try {
    const r = await asUser(deskUserId, (x) => x(`select * from public.receptionist_create_appointment($1,$2,$3,$4,$5::timestamptz)`, [B.studioId, target(), B.clientId, serviceId, start]));
    const result = (r.rows[0] as { result: string }).result;
    return result === "created" ? { kind: "created", detail: "created" } : { kind: HONEST_REFUSALS.has(result) ? "refused" : "error", detail: result };
  } catch (e) {
    return classify(e);
  }
};
const bookingsInsideBlocks = async () =>
  (await adminQuery(
    `select count(*)::int n from public.appointments a
       join public.studio_timed_blocks b on b.studio_id = a.studio_id
        and (b.practitioner_id is null or b.practitioner_id = a.practitioner_id)
        and tstzrange(a.starts_at, a.ends_at) && tstzrange(b.starts_at, b.ends_at)
      where a.studio_id = $1 and a.status = 'confirmed'`,
    [B.studioId],
  )).rows[0].n as number;
const counts = async () => ({
  blocks: (await adminQuery(`select count(*)::int n from public.studio_timed_blocks where studio_id=$1`, [B.studioId])).rows[0].n as number,
  bookings: (await adminQuery(`select count(*)::int n from public.appointments where studio_id=$1 and status='confirmed'`, [B.studioId])).rows[0].n as number,
});
afterEach(async () => { if (B) await dropSynthStudio(B); });
afterAll(async () => { await closePool(); });
const ROUNDS = 6;
const HOURS = ["00", "03", "06", "09", "12", "15"];
const KNOWN_DEADLOCK = "40P01";
const KNOWN_DEFECT_HON48_DEADLOCK = false;
const KNOWN_DEFECT_EXPIRES = "2026-11-24";
const KNOWN_DEADLOCK_CONTEXT = /^(?=.*ExclusiveLock on advisory lock)(?=.*ShareLock on transaction)(?=(?:.*?Process \d+ waits for){2})(?!(?:.*?Process \d+ waits for){3})(?=.*(acquire_studio_capacity_lock|relation "studios"))/;
const KNOWN_DEADLOCK_SCENARIOS = new Set<string>([
  "off|studio-wide block|same-time", "off|studio-wide block|partial",
  "on|block scoped to the owner|same-time", "on|block scoped to the owner|partial",
  "on|studio-wide block|same-time", "on|studio-wide block|partial",
  "on|owner-block-vs-second-practitioner|unrelated",
]);
const recorded: string[] = [];
const MAX_ALLOWED_DEADLOCK_OUTCOMES = 30;
afterAll(() => {
  if (recorded.length) {
    try {
      const dir = process.env.HON48_DEADLOCK_RECORD_DIR ?? path.join(process.cwd(), "test-results");
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, "hon48-deadlock-record.json"), JSON.stringify({ known_defect: "HON-48-DEADLOCK", allowed_outcomes: recorded.length, ceiling: MAX_ALLOWED_DEADLOCK_OUTCOMES, rounds: recorded }, null, 1));
    } catch { }
  }
  if (recorded.length) console.info(`HON-48-DEADLOCK recorded ${recorded.length} allowed 40P01 outcome(s) (KNOWN_DEFECT_HON48_DEADLOCK=${KNOWN_DEFECT_HON48_DEADLOCK}):\n${recorded.join("\n")}`);
});
type Round = { tag: string; results: Outcome[]; blockDelta: number; bookingDelta: number };
async function checkRound(i: number, results: Outcome[], before: { blocks: number; bookings: number }, blockIndex: number | null, scenario: string): Promise<Round> {
  const tag = `round ${i}: ${JSON.stringify(results)}`;
  expect(await bookingsInsideBlocks(), tag).toBe(0);
  const allowed = (o: Outcome) =>
    KNOWN_DEFECT_HON48_DEADLOCK && o.detail === KNOWN_DEADLOCK && blockIndex !== null && KNOWN_DEADLOCK_SCENARIOS.has(scenario) && KNOWN_DEADLOCK_CONTEXT.test(o.ctx ?? "");
  expect(results.filter((o) => o.kind === "error" && !allowed(o)), tag).toHaveLength(0);
  for (const o of results) if (o.kind === "error") recorded.push(`${scenario} ${tag} ctx=${o.ctx}`);
  const after = await counts();
  const blockWon = blockIndex !== null && results[blockIndex].kind === "created";
  const bookingsWon = results.filter((o, k) => k !== blockIndex && o.kind === "created").length;
  expect(after.blocks - before.blocks, tag).toBe(blockWon ? 1 : 0);
  expect(after.bookings - before.bookings, tag).toBe(bookingsWon);
  expect(results.filter((o) => o.kind === "created").length, tag).toBeGreaterThanOrEqual(1);
  return { tag, results, blockDelta: after.blocks - before.blocks, bookingDelta: after.bookings - before.bookings };
}
async function positiveControl() {
  expect(await bookerService(owner, T("18:00"))(), "control: service booking with no block must land").toEqual({ kind: "created", detail: "created" });
  expect(await bookerDesk(owner, T("21:00"))(), "control: front-desk booking with no block must land").toEqual({ kind: "created", detail: "created" });
  expect(await bookerService(member, T("19:30"))(), "control: the second practitioner's booking with no block must land").toEqual({ kind: "created", detail: "created" });
  expect(await blocker(T("23:00"), null)(), "control: a block in an empty hour must land").toEqual({ kind: "created", detail: "block created" });
}
describe("HON-48-DEADLOCK signature", () => {
  const bookingVictim = 'Process 1 waits for ExclusiveLock on advisory lock [5,1,2,1]; blocked by process 2. Process 2 waits for ShareLock on transaction 9; blocked by process 1. | SQL function "acquire_studio_capacity_lock" statement 1 SQL statement "SELECT public.acquire_studio_capacity_lock(p_studio_id)" PL/pgSQL function public.create_appointment_core(text) line 23 at PERFORM';
  const blockVictim = 'Process 1 waits for ShareLock on transaction 9; blocked by process 2. Process 2 waits for ExclusiveLock on advisory lock [5,1,2,1]; blocked by process 1. | while locking tuple (0,16) in relation "studios" SQL statement "SELECT 1 FROM ONLY "public"."studios" x WHERE "id" OPERATOR(pg_catalog.=) $1 FOR KEY SHARE OF x"';
  it("accepts the two captured shapes", () => {
    expect(KNOWN_DEADLOCK_CONTEXT.test(bookingVictim)).toBe(true);
    expect(KNOWN_DEADLOCK_CONTEXT.test(blockVictim)).toBe(true);
  });
  it("rejects a three-process cycle even when the locks and function match", () => {
    expect(KNOWN_DEADLOCK_CONTEXT.test(`${bookingVictim} Process 3 waits for ShareLock on transaction 7; blocked by process 1.`)).toBe(false);
  });
  it("rejects a different deadlock (other locks, other tables or functions) and an empty context", () => {
    expect(KNOWN_DEADLOCK_CONTEXT.test('Process 1 waits for ShareLock on transaction 9; blocked by process 2. Process 2 waits for ShareLock on transaction 8; blocked by process 1. | while updating tuple (0,3) in relation "appointments"')).toBe(false);
    expect(KNOWN_DEADLOCK_CONTEXT.test('Process 1 waits for ExclusiveLock on advisory lock [5,1,2,1]; blocked by process 2. | PL/pgSQL function public.some_other_function() line 4')).toBe(false);
    expect(KNOWN_DEADLOCK_CONTEXT.test("")).toBe(false);
  });
});
describe("HON-48-DEADLOCK known-defect expiry", () => {
  it(`the allowance for the known deadlock is not past its expiry (${KNOWN_DEFECT_EXPIRES}, owner Willow)`, () => {
    const expiresAt = Date.parse(`${KNOWN_DEFECT_EXPIRES}T23:59:59Z`);
    const expired = Date.now() > expiresAt;
    if (KNOWN_DEFECT_HON48_DEADLOCK && !expired && expiresAt - Date.now() < 7 * 24 * 3600 * 1000) {
      console.warn(`KNOWN_DEFECT_HON48_DEADLOCK expires ${KNOWN_DEFECT_EXPIRES}: decide now (fix landed? flip to false; otherwise OPS and Sam extend it).`);
    }
    expect(
      KNOWN_DEFECT_HON48_DEADLOCK && expired,
      `KNOWN_DEFECT_HON48_DEADLOCK is still true after ${KNOWN_DEFECT_EXPIRES}. If Willow's HON-48-DEADLOCK fix has merged set it to false; otherwise OPS and Sam must accept the defect for longer and move KNOWN_DEFECT_EXPIRES.`,
    ).toBe(false);
  });
});
for (const capacity of [false, true]) {
  const mode = capacity ? "capacity ON (one resource per practitioner)" : "capacity OFF (the studio is one resource)";
  const scopes: Array<{ name: string; practitioner: () => string | null }> = capacity
    ? [{ name: "block scoped to the owner", practitioner: owner }, { name: "studio-wide block", practitioner: () => null }]
    : [{ name: "studio-wide block", practitioner: () => null }];
  describe(`HON-48 booking versus block: ${mode}`, () => {
    beforeEach(async () => { await setup(capacity); });
    for (const scope of scopes) {
      const sameTime = async (): Promise<Round[]> => {
        await positiveControl();
        const rounds: Round[] = [];
        for (let i = 0; i < ROUNDS; i += 1) {
          const start = T(`${HOURS[i]}:00`);
          const before = await counts();
          const results = await Promise.all([blocker(start, scope.practitioner())(), bookerService(owner, start)(), bookerDesk(owner, start)()]);
          const round = await checkRound(i, results, before, 0, `${capacity ? "on" : "off"}|${scope.name}|same-time`);
          expect(round.blockDelta + round.bookingDelta, round.tag).toBeLessThanOrEqual(1);
          rounds.push(round);
        }
        return rounds;
      };
      const partial = async (): Promise<Round[]> => {
        await positiveControl();
        const rounds: Round[] = [];
        for (let i = 0; i < ROUNDS; i += 1) {
          const hh = HOURS[i];
          const before = await counts();
          const results = await Promise.all([blocker(T(`${hh}:00`), scope.practitioner())(), bookerService(owner, T(plus(`${hh}:00`, 30)))()]);
          const round = await checkRound(i, results, before, 0, `${capacity ? "on" : "off"}|${scope.name}|partial`);
          expect(round.blockDelta + round.bookingDelta, round.tag).toBeLessThanOrEqual(1);
          rounds.push(round);
        }
        return rounds;
      };
      it(`${scope.name} and a booking for the owner at the SAME time (service and front desk): never a booking inside a block, whatever the racers return`, async () => {
        await sameTime();
      });
      it(`${scope.name} and a booking that only PARTLY overlaps it: never a booking inside a block, whatever the racers return`, async () => {
        await partial();
      });
    }
    if (capacity) {
      const unrelated = async (): Promise<Round[]> => {
        await positiveControl();
        const rounds: Round[] = [];
        for (let i = 0; i < ROUNDS; i += 1) {
          const start = T(`${HOURS[i]}:00`);
          const before = await counts();
          const results = await Promise.all([blocker(start, owner())(), bookerService(member, start)()]);
          rounds.push(await checkRound(i, results, before, 0, "on|owner-block-vs-second-practitioner|unrelated"));
        }
        return rounds;
      };
      it("a block scoped to the OWNER and a booking for the SECOND practitioner at the same time: the owner's block is never refused, nothing is inside a block (both-land is asserted only once the known defect is cleared)", async () => {
        const rounds = await unrelated();
        for (const r of rounds) {
          expect(r.results[0].kind, r.tag).not.toBe("refused");
          expect(r.results[1].kind === "created" || r.results[1].kind === "error", `second practitioner's booking was refused: ${r.tag}`).toBe(true);
          if (!KNOWN_DEFECT_HON48_DEADLOCK) expect(r.results.map((o) => o.kind), r.tag).toEqual(["created", "created"]);
        }
      });
    } else {
      it("a SCOPED block cannot be created while capacity is OFF (refused with 42501, not silently widened)", async () => {
        const o = await blocker(T("00:00"), owner())();
        expect(o.kind).toBe("error");
        expect(o.detail).toBe("42501");
        expect((await counts()).blocks).toBe(0);
      });
    }
  });
}
describe("HON-48-DEADLOCK ceiling", () => {
  it(`allowed deadlock outcomes stay at or under ${MAX_ALLOWED_DEADLOCK_OUTCOMES} per run`, () => {
    expect(recorded.length, `the known deadlock hit ${recorded.length} outcomes; the ceiling is ${MAX_ALLOWED_DEADLOCK_OUTCOMES}. It is getting worse: tell Willow.`).toBeLessThanOrEqual(MAX_ALLOWED_DEADLOCK_OUTCOMES);
  });
});
