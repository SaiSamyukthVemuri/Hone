import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { adminQuery, asUser, closePool } from "./helpers/harness";
import { dropSynthStudio, seedStudioWideOpenAllWeek, seedSynthStudioB, type SynthStudio } from "./helpers/synth-fleet";
const tokenHash = () => createHash("sha256").update(randomUUID()).digest("hex");
const created: SynthStudio[] = [];
let S: SynthStudio;
let other: SynthStudio;
let serviceId: string;
const owner = () => S.practitioners[0];
const p1 = () => S.practitioners[1];
const p2 = () => S.practitioners[2];
function middayZone(): string {
  const k = 12 - new Date().getUTCHours();
  return k === 0 ? "UTC" : `Etc/GMT${k > 0 ? "-" : "+"}${Math.abs(k)}`;
}
let TZ = "UTC";
async function fixture() {
  S = await seedSynthStudioB();
  created.push(S);
  TZ = middayZone();
  await adminQuery(
    `update public.studios set practitioner_capacity_enabled = true, practitioner_capacity_booking_enabled = true,
       timezone = $2, buffer_minutes = 0 where id = $1`,
    [S.studioId, TZ],
  );
  await adminQuery(`update public.practitioners set display_name = $2 where id = $1`, [owner().practitionerId, "Olive Owner"]);
  await adminQuery(`update public.practitioners set display_name = $2 where id = $1`, [p1().practitionerId, "Pat One"]);
  await adminQuery(`update public.practitioners set display_name = $2 where id = $1`, [p2().practitionerId, "Quinn Two"]);
  await seedStudioWideOpenAllWeek(S.studioId);
  const svc = await adminQuery(
    `insert into public.services (id, studio_id, name, default_duration_minutes, price_cents, active)
     values ($1,$2,'Electrolysis',60,0,true) returning id`,
    [randomUUID(), S.studioId],
  );
  serviceId = svc.rows[0].id as string;
  for (const p of S.practitioners) {
    await adminQuery(
      `insert into public.service_practitioners (studio_id, service_id, practitioner_id) values ($1,$2,$3) on conflict do nothing`,
      [S.studioId, serviceId, p.practitionerId],
    );
  }
}
async function seedAppt(
  practitionerId: string | null,
  when: { tomorrowAt?: string; startedMinutesAgo?: number } = { tomorrowAt: "10:00" },
  durationMinutes = 60,
  status = "confirmed",
): Promise<string> {
  const startSql = `case when $9::int is not null then now() - make_interval(mins => $9::int)
                         else (date_trunc('day', now() at time zone $10) + interval '1 day' + $7::time) at time zone $10 end`;
  const r = await adminQuery(
    `insert into public.appointments
       (id, studio_id, practitioner_id, client_id, service_id, starts_at, ends_at, duration_minutes, status,
        cancellation_token_hash, buffer_minutes_snapshot, blocked_ends_at)
     select gen_random_uuid(), $1, $2, $3, $4, s, s + make_interval(mins => $5::int), $5::int, $6, $8, 0,
            s + make_interval(mins => $5::int)
       from (select ${startSql} as s) t
     returning id`,
    [S.studioId, practitionerId, S.clientId, serviceId, durationMinutes, status, when.tomorrowAt ?? "10:00", tokenHash(), when.startedMinutesAgo ?? null, TZ],
  );
  return r.rows[0].id as string;
}
type HandoverRow = { result: string; handover_id: string | null };
const handOver = (userId: string, appt: string, target: string, expected: string | null, key = randomUUID(), studioId = S.studioId) =>
  asUser(userId, (q) =>
    q(`select * from public.hand_over_appointment($1,$2,$3,$4,$5)`, [appt, studioId, target, expected, key]),
  ).then((r) => r.rows[0] as HandoverRow);
const assigneeOf = async (id: string) =>
  (await adminQuery(`select practitioner_id from public.appointments where id = $1`, [id])).rows[0].practitioner_id as string | null;
const logRows = async (appt: string) =>
  (await adminQuery(`select * from public.appointment_handovers where appointment_id = $1 order by created_at`, [appt])).rows;
const handoverNotifications = async (appt: string) =>
  (await adminQuery(
    `select * from public.practitioner_notifications where appointment_id = $1 and event_type = 'appointment_handed_over'`,
    [appt],
  )).rows;
const handoverAudit = async (appt: string) =>
  (await adminQuery(
    `select * from public.appointment_audit where appointment_id = $1 and details->>'source' = 'practitioner_handover_command'`,
    [appt],
  )).rows;
async function expectNothingWritten(appt: string, assignee: string | null) {
  expect(await assigneeOf(appt)).toBe(assignee);
  expect(await logRows(appt)).toHaveLength(0);
  expect(await handoverNotifications(appt)).toHaveLength(0);
  expect(await handoverAudit(appt)).toHaveLength(0);
}
beforeEach(fixture);
afterAll(async () => {
  for (const s of created) await dropSynthStudio(s).catch(() => undefined);
  await closePool();
});
describe("handover: who may hand over, and to whom", () => {
  it("the assigned practitioner hands over to an active, eligible, free teammate; log, audit and owner notification are written", async () => {
    const a = await seedAppt(p1().practitionerId);
    const r = await handOver(p1().userId, a, p2().practitionerId, p1().practitionerId);
    expect(r.result).toBe("handed_over");
    expect(await assigneeOf(a)).toBe(p2().practitionerId);
    const log = await logRows(a);
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({
      id: r.handover_id,
      studio_id: S.studioId,
      appointment_id: a,
      actor_practitioner_id: p1().practitionerId,
      previous_practitioner_id: p1().practitionerId,
      new_practitioner_id: p2().practitionerId,
    });
    expect(log[0].created_at).toBeInstanceOf(Date);
    const audit = await handoverAudit(a);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ action: "reassigned", actor_type: "practitioner", actor_id: p1().practitionerId });
    const n = await handoverNotifications(a);
    expect(n).toHaveLength(1);
    expect(n[0]).toMatchObject({
      studio_id: S.studioId,
      practitioner_id: null,
      title: "Appointment handed over",
      href: `/calendar/${a}`,
      dedupe_key: `appointment-handover:${r.handover_id}`,
    });
    expect(n[0].body).toMatch(/^Pat One handed over an appointment on .+ from Pat One to Quinn Two\.$/);
    expect(n[0].client_id).toBe(S.clientId);
    expect(n[0].body).not.toMatch(/@/);
  });
  it("the booking time is unchanged by a handover", async () => {
    const a = await seedAppt(p1().practitionerId);
    const before = (await adminQuery(`select starts_at, ends_at, duration_minutes from public.appointments where id = $1`, [a])).rows[0];
    expect((await handOver(p1().userId, a, p2().practitionerId, p1().practitionerId)).result).toBe("handed_over");
    const after = (await adminQuery(`select starts_at, ends_at, duration_minutes from public.appointments where id = $1`, [a])).rows[0];
    expect(after).toEqual(before);
  });
  it("before any chart exists, and with the original practitioner's chart open, both hand over", async () => {
    const noChart = await seedAppt(p1().practitionerId, { tomorrowAt: "09:00" });
    expect((await handOver(p1().userId, noChart, p2().practitionerId, p1().practitionerId)).result).toBe("handed_over");
    const started = await seedAppt(p1().practitionerId, { startedMinutesAgo: 1 }, 15);
    await asUser(p1().userId, (q) => q(`select * from public.start_session($1,'electrolysis',$2,90,$3)`, [S.clientId, started, S.studioId]));
    expect((await handOver(p1().userId, started, p2().practitionerId, p1().practitionerId)).result).toBe("handed_over");
  });
  it("an owner may hand over a teammate's appointment", async () => {
    const a = await seedAppt(p1().practitionerId);
    expect((await handOver(owner().userId, a, p2().practitionerId, p1().practitionerId)).result).toBe("handed_over");
    expect(await assigneeOf(a)).toBe(p2().practitionerId);
  });
  it("an unrelated practitioner is refused and nothing is written", async () => {
    const a = await seedAppt(p1().practitionerId);
    expect((await handOver(p2().userId, a, p2().practitionerId, p1().practitionerId)).result).toBe("not_authorized");
    await expectNothingWritten(a, p1().practitionerId);
  });
  it("an inactive actor is refused", async () => {
    const a = await seedAppt(p1().practitionerId);
    await adminQuery(`update public.practitioners set active = false where id = $1`, [p1().practitionerId]);
    expect((await handOver(p1().userId, a, p2().practitionerId, p1().practitionerId)).result).toBe("not_authorized");
    await expectNothingWritten(a, p1().practitionerId);
  });
  it("an inactive target is refused", async () => {
    const a = await seedAppt(p1().practitionerId);
    await adminQuery(`update public.practitioners set active = false where id = $1`, [p2().practitionerId]);
    expect((await handOver(p1().userId, a, p2().practitionerId, p1().practitionerId)).result).toBe("invalid_practitioner");
    await expectNothingWritten(a, p1().practitionerId);
  });
  it("an ineligible target is refused", async () => {
    const a = await seedAppt(p1().practitionerId);
    await adminQuery(`delete from public.service_practitioners where service_id = $1 and practitioner_id = $2`, [serviceId, p2().practitionerId]);
    expect((await handOver(p1().userId, a, p2().practitionerId, p1().practitionerId)).result).toBe("not_eligible");
    await expectNothingWritten(a, p1().practitionerId);
  });
  it("an other-studio target, or an other-studio actor, is refused", async () => {
    other = await seedSynthStudioB();
    created.push(other);
    const a = await seedAppt(p1().practitionerId);
    expect((await handOver(p1().userId, a, other.practitioners[1].practitionerId, p1().practitionerId)).result).toBe("invalid_practitioner");
    expect((await handOver(other.practitioners[1].userId, a, p2().practitionerId, p1().practitionerId)).result).toBe("not_authorized");
    expect(
      (await handOver(other.practitioners[1].userId, a, other.practitioners[2].practitionerId, p1().practitionerId, randomUUID(), other.studioId)).result,
    ).toBe("appointment_not_found");
    await expectNothingWritten(a, p1().practitionerId);
  });
  it("enforces the target's working hours", async () => {
    const a = await seedAppt(p1().practitionerId);
    const dow = (await adminQuery(`select extract(dow from starts_at at time zone $2)::int d from public.appointments where id = $1`, [a, TZ])).rows[0].d;
    await adminQuery(
      `insert into public.studio_availability_default (id, studio_id, practitioner_id, day_of_week, is_open, open_time, close_time)
       values (gen_random_uuid(), $1, $2, $3, false, null, null)`,
      [S.studioId, p2().practitionerId, dow],
    );
    expect((await handOver(p1().userId, a, p2().practitionerId, p1().practitionerId)).result).toBe("practitioner_closed");
    await expectNothingWritten(a, p1().practitionerId);
  });
  it("enforces conflicts: a target already booked at that time is refused and nothing is written", async () => {
    const a = await seedAppt(p1().practitionerId);
    await seedAppt(p2().practitionerId);
    let outcome: string;
    try {
      outcome = (await handOver(p1().userId, a, p2().practitionerId, p1().practitionerId)).result;
    } catch (e) {
      outcome = `raised:${(e as { code?: string }).code}`;
    }
    expect(["buffer_conflict", "raised:23P01"]).toContain(outcome);
    await expectNothingWritten(a, p1().practitionerId);
  });
  it("refuses while capacity booking is paused, and a cancelled appointment", async () => {
    const a = await seedAppt(p1().practitionerId);
    const c = await seedAppt(p1().practitionerId, { tomorrowAt: "14:00" }, 60, "cancelled");
    expect((await handOver(p1().userId, c, p2().practitionerId, p1().practitionerId)).result).toBe("appointment_not_open");
    await adminQuery(`update public.studios set practitioner_capacity_booking_enabled = false where id = $1`, [S.studioId]);
    expect((await handOver(p1().userId, a, p2().practitionerId, p1().practitionerId)).result).toBe("booking_paused");
    await expectNothingWritten(a, p1().practitionerId);
  });
  it("a visit already under way can be handed over the same day", async () => {
    const a = await seedAppt(p1().practitionerId, { startedMinutesAgo: 1 }, 15);
    expect((await handOver(p1().userId, a, p2().practitionerId, p1().practitionerId)).result).toBe("handed_over");
  });
  it("capacity OFF: the same rules apply and the reassignment is recorded", async () => {
    await adminQuery(
      `update public.studios set practitioner_capacity_enabled = false, practitioner_capacity_booking_enabled = false where id = $1`,
      [S.studioId],
    );
    const a = await seedAppt(p1().practitionerId);
    expect((await handOver(p2().userId, a, p2().practitionerId, p1().practitionerId)).result).toBe("not_authorized");
    expect((await handOver(p1().userId, a, p2().practitionerId, p1().practitionerId)).result).toBe("handed_over");
    expect(await logRows(a)).toHaveLength(1);
  });
});
describe("handover: a service that lists no practitioners follows the shared validator", () => {
  async function emptyServiceAppt(): Promise<string> {
    const svc = await adminQuery(
      `insert into public.services (id, studio_id, name, default_duration_minutes, price_cents, active)
       values ($1,$2,'Unlisted',60,0,true) returning id`,
      [randomUUID(), S.studioId],
    );
    // services_default_eligibility_trg lists every active practitioner on a new service; empty it.
    await adminQuery(`delete from public.service_practitioners where service_id = $1`, [svc.rows[0].id]);
    expect((await adminQuery(`select count(*)::int n from public.service_practitioners where service_id = $1`, [svc.rows[0].id])).rows[0].n).toBe(0);
    const a = await seedAppt(p1().practitionerId);
    await adminQuery(`update public.appointments set service_id = $2 where id = $1`, [a, svc.rows[0].id]);
    return a;
  }
  it("capacity on: nobody is eligible, so the handover is refused as not_eligible and nothing changes", async () => {
    const a = await emptyServiceAppt();
    expect((await handOver(p1().userId, a, p2().practitionerId, p1().practitionerId)).result).toBe("not_eligible");
    await expectNothingWritten(a, p1().practitionerId);
  });
  it("capacity off: no service restriction, so the handover goes through", async () => {
    await adminQuery(`update public.studios set practitioner_capacity_enabled = false, practitioner_capacity_booking_enabled = false where id = $1`, [S.studioId]);
    const a = await emptyServiceAppt();
    expect((await handOver(p1().userId, a, p2().practitionerId, p1().practitionerId)).result).toBe("handed_over");
    expect(await assigneeOf(a)).toBe(p2().practitionerId);
  });
});
describe("handover: atomicity, retries and concurrency", () => {
  it("two handovers of different appointments onto one teammate at the same time: the capacity lock and the validator let exactly one through", async () => {
    const a = await seedAppt(p1().practitionerId);
    const b = await seedAppt(owner().practitionerId);
    const run = (userId: string, appt: string, expected: string) =>
      handOver(userId, appt, p2().practitionerId, expected).then(
        (r) => r.result,
        (e: { code?: string }) => `raised:${e.code}`,
      );
    const outcomes = await Promise.all([run(p1().userId, a, p1().practitionerId), run(owner().userId, b, owner().practitionerId)]);
    expect(outcomes.filter((o) => o === "handed_over")).toHaveLength(1);
    expect(outcomes.filter((o) => o !== "handed_over").every((o) => ["buffer_conflict", "raised:23P01"].includes(o))).toBe(true);
    const assignees = [await assigneeOf(a), await assigneeOf(b)];
    expect(assignees.filter((x) => x === p2().practitionerId)).toHaveLength(1);
    const p2Overlaps = await adminQuery(
      `select count(*)::int n from public.appointments where practitioner_id = $1 and id = any($2::uuid[])`,
      [p2().practitionerId, [a, b]],
    );
    expect(p2Overlaps.rows[0].n).toBe(1);
  });
  it("if the log row cannot be written, the handover is refused and nothing changes", async () => {
    const a = await seedAppt(p1().practitionerId);
    const name = `t_fail_log_${S.studioId.slice(0, 8)}`;
    await adminQuery(`alter table public.appointment_handovers add constraint ${name} check (studio_id <> '${S.studioId}') not valid`);
    try {
      await expect(handOver(p1().userId, a, p2().practitionerId, p1().practitionerId)).rejects.toThrow(new RegExp(name));
    } finally {
      await adminQuery(`alter table public.appointment_handovers drop constraint ${name}`);
    }
    await expectNothingWritten(a, p1().practitionerId);
  });
  it("if the owner notification cannot be written, the handover is refused and nothing changes", async () => {
    const a = await seedAppt(p1().practitionerId);
    const name = `t_fail_ntf_${S.studioId.slice(0, 8)}`;
    await adminQuery(
      `alter table public.practitioner_notifications add constraint ${name}
         check (studio_id <> '${S.studioId}' or event_type <> 'appointment_handed_over') not valid`,
    );
    try {
      await expect(handOver(p1().userId, a, p2().practitionerId, p1().practitionerId)).rejects.toThrow(new RegExp(name));
    } finally {
      await adminQuery(`alter table public.practitioner_notifications drop constraint ${name}`);
    }
    await expectNothingWritten(a, p1().practitionerId);
  });
  it("a retry with the same request key answers the original and writes no second log row or notification", async () => {
    const a = await seedAppt(p1().practitionerId);
    const key = randomUUID();
    const first = await handOver(p1().userId, a, p2().practitionerId, p1().practitionerId, key);
    const again = await handOver(p1().userId, a, p2().practitionerId, p1().practitionerId, key);
    expect(first.result).toBe("handed_over");
    expect(again).toEqual({ result: "already_handed_over", handover_id: first.handover_id });
    expect(await logRows(a)).toHaveLength(1);
    expect(await handoverNotifications(a)).toHaveLength(1);
    expect(await handoverAudit(a)).toHaveLength(1);
  });
  it("a request key reused for a different change is refused", async () => {
    const a = await seedAppt(p1().practitionerId);
    const b = await seedAppt(p1().practitionerId, { tomorrowAt: "14:00" });
    const key = randomUUID();
    expect((await handOver(p1().userId, a, p2().practitionerId, p1().practitionerId, key)).result).toBe("handed_over");
    expect((await handOver(p1().userId, b, p2().practitionerId, p1().practitionerId, key)).result).toBe("request_key_reused");
    await expectNothingWritten(b, p1().practitionerId);
  });
  it("two concurrent handovers of the same appointment: exactly one wins, the other is stale", async () => {
    const a = await seedAppt(p1().practitionerId);
    const results = await Promise.all([
      handOver(p1().userId, a, p2().practitionerId, p1().practitionerId),
      handOver(owner().userId, a, owner().practitionerId, p1().practitionerId),
    ]);
    const outcomes = results.map((r) => r.result).sort();
    expect(outcomes).toEqual(["handed_over", "stale_appointment"]);
    expect(await logRows(a)).toHaveLength(1);
    expect(await handoverNotifications(a)).toHaveLength(1);
    const winner = results.find((r) => r.result === "handed_over")!;
    const log = await logRows(a);
    expect(await assigneeOf(a)).toBe(log[0].new_practitioner_id);
    expect(log[0].id).toBe(winner.handover_id);
  });
});
describe("privileges and the owner-only log", () => {
  it("another studio's owner reads none of the log or the notification; this studio's owner reads both", async () => {
    other = await seedSynthStudioB();
    created.push(other);
    const a = await seedAppt(p1().practitionerId);
    expect((await handOver(p1().userId, a, p2().practitionerId, p1().practitionerId)).result).toBe("handed_over");
    const count = async (userId: string, sql: string) => (await asUser(userId, (q) => q(sql, [a]))).rows[0].n as number;
    const LOG = `select count(*)::int n from public.appointment_handovers where appointment_id = $1`;
    const NOTE = `select count(*)::int n from public.practitioner_notifications where appointment_id = $1 and event_type = 'appointment_handed_over'`;
    expect(await count(other.practitioners[0].userId, LOG)).toBe(0);
    expect(await count(other.practitioners[0].userId, NOTE)).toBe(0);
    expect(await count(owner().userId, LOG)).toBe(1);
    expect(await count(owner().userId, NOTE)).toBe(1);
  });
  it("same-studio teammates who are not owners cannot read or mark read the owner's handover notification", async () => {
    const a = await seedAppt(p1().practitionerId);
    expect((await handOver(p1().userId, a, p2().practitionerId, p1().practitionerId)).result).toBe("handed_over");
    const NOTE = `select count(*)::int n from public.practitioner_notifications where appointment_id = $1 and event_type = 'appointment_handed_over'`;
    const MARK = `with u as (update public.practitioner_notifications set read_at = now()
                   where appointment_id = $1 and event_type = 'appointment_handed_over' returning 1) select count(*)::int n from u`;
    const count = async (userId: string, sql: string) => (await asUser(userId, (q) => q(sql, [a]))).rows[0].n as number;
    for (const u of [p1().userId, p2().userId]) {
      expect(await count(u, NOTE)).toBe(0);
      expect(await count(u, MARK)).toBe(0);
    }
    expect((await handoverNotifications(a))[0].read_at).toBeNull();
    expect(await count(owner().userId, NOTE)).toBe(1);
    expect(await count(owner().userId, MARK)).toBe(1);
  });
  it("other notifications stay readable by every studio member", async () => {
    await adminQuery(
      `insert into public.practitioner_notifications (studio_id, practitioner_id, event_type, title, body, href, dedupe_key)
       values ($1, null, 'new_booking', 'New booking', 'A synthetic booking.', '/calendar', $2)`,
      [S.studioId, `handover-test:${randomUUID()}`],
    );
    const n = (await asUser(p2().userId, (q) =>
      q(`select count(*)::int n from public.practitioner_notifications where studio_id = $1 and event_type = 'new_booking'`, [S.studioId]),
    )).rows[0].n as number;
    expect(n).toBeGreaterThanOrEqual(1);
  });
  it("only owners read the handover log", async () => {
    const a = await seedAppt(p1().practitionerId);
    expect((await handOver(p1().userId, a, p2().practitionerId, p1().practitionerId)).result).toBe("handed_over");
    const read = (userId: string) =>
      asUser(userId, (q) => q(`select id from public.appointment_handovers where appointment_id = $1`, [a]));
    expect((await read(owner().userId)).rows).toHaveLength(1);
    expect((await read(p1().userId)).rows).toHaveLength(0);
    expect((await read(p2().userId)).rows).toHaveLength(0);
  });
  it("the command runs for authenticated only; no role can write the log directly", async () => {
    const fn = async (role: string) =>
      (await adminQuery(`select has_function_privilege($1, 'public.hand_over_appointment(uuid,uuid,uuid,uuid,uuid)', 'execute') ok`, [role])).rows[0].ok as boolean;
    expect(await fn("anon")).toBe(false);
    expect(await fn("service_role")).toBe(false);
    expect(await fn("authenticated")).toBe(true);
    for (const role of ["anon", "authenticated", "service_role"]) {
      for (const priv of ["insert", "update", "delete"]) {
        const ok = (await adminQuery(`select has_table_privilege($1, 'public.appointment_handovers', $2) ok`, [role, priv])).rows[0].ok;
        expect({ role, priv, ok }).toEqual({ role, priv, ok: false });
      }
    }
  });
});
