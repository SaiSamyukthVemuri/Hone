import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { adminQuery, asUser, closePool } from "./helpers/harness";
import { dropSynthStudio, seedStudioWideOpenAllWeek, seedSynthStudioB, type SynthStudio } from "./helpers/synth-fleet";

// HON-48 / HON-44 (Sam, 5 Dec 2026), migration 0415. Behaviour on a real migrated database:
//   * handover authorization matrix (assignee or owner; active, same-studio, eligible, free target);
//   * the log row, audit row and owner notification are written atomically with the reassignment, and
//     nothing is written on a refusal or when the log/notification insert fails;
//   * a retry with the same request key answers the original and writes nothing new;
//   * two concurrent handovers: exactly one wins;
//   * completion: the covering practitioner may, an unrelated practitioner may not;
//   * prior chart authorship is kept;
//   * Ready for checkout.

const tokenHash = () => createHash("sha256").update(randomUUID()).digest("hex");
const created: SynthStudio[] = [];
let S: SynthStudio;
let other: SynthStudio;
let serviceId: string;
const owner = () => S.practitioners[0];
const p1 = () => S.practitioners[1];
const p2 = () => S.practitioners[2];

// A fixed-offset zone in which it is about midday now, so a visit that started a minute ago never crosses the
// studio's local midnight (working hours are checked per local day).
function middayZone(): string {
  const k = 12 - new Date().getUTCHours(); // local = UTC + k, k in [-11, 12]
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

// An appointment at a local time tomorrow (studio zone), or one that started a minute ago. A capacity-ON studio
// cannot hold a confirmed UNASSIGNED appointment, so pass capacityOff for that case.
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

const complete = (appt: string, actor: string) =>
  adminQuery(`select public.mark_appointment_complete($1,$2,$3)`, [appt, S.studioId, actor]);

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
    expect(n[0].body).toMatch(/^Pat One handed over .* from Pat One to Quinn Two\.$/);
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
    // A practitioner of another studio names this studio: they hold no membership here.
    expect((await handOver(other.practitioners[1].userId, a, p2().practitionerId, p1().practitionerId)).result).toBe("not_authorized");
    // ...or names their own studio: the appointment is not there.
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
      // The per-resource exclusion constraint is the final authority; it aborts the whole transaction.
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

describe("handover: atomicity, retries and concurrency", () => {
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

describe("completion after a handover (supersedes #1315's app-only gate)", () => {
  it("the covering practitioner completes; the previous and an unrelated practitioner are refused", async () => {
    const a = await seedAppt(p1().practitionerId, { startedMinutesAgo: 1 }, 15);
    // Before the handover, the not-yet-covering practitioner is unrelated.
    await expect(complete(a, p2().practitionerId)).rejects.toMatchObject({ code: "42501" });
    expect((await handOver(p1().userId, a, p2().practitionerId, p1().practitionerId)).result).toBe("handed_over");
    await expect(complete(a, p1().practitionerId)).rejects.toMatchObject({ code: "42501" });
    await complete(a, p2().practitionerId);
    const row = (await adminQuery(`select status, practitioner_id from public.appointments where id = $1`, [a])).rows[0];
    expect(row).toEqual({ status: "completed", practitioner_id: p2().practitionerId });
    const audit = await adminQuery(
      `select actor_id from public.appointment_audit where appointment_id = $1 and action = 'marked_complete'`,
      [a],
    );
    expect(audit.rows).toEqual([{ actor_id: p2().practitionerId }]);
  });

  it("the owner completes any appointment of the studio", async () => {
    const a = await seedAppt(p1().practitionerId, { startedMinutesAgo: 1 }, 15);
    await complete(a, owner().practitionerId);
  });

  // PINNED, pending Sam's decision (OPS 5 Dec): a practitioner cannot complete an appointment assigned to
  // the owner or to nobody. Flipping the rule is one clause in mark_appointment_complete and one line in
  // lib/appointments/completion-authority.ts; these two cases change with it.
  it("pinned: a practitioner cannot complete an UNASSIGNED appointment; the owner can", async () => {
    // Only a capacity-OFF studio can hold an unassigned confirmed appointment (appointments_capacity_requires_practitioner).
    await adminQuery(
      `update public.studios set practitioner_capacity_enabled = false, practitioner_capacity_booking_enabled = false where id = $1`,
      [S.studioId],
    );
    const a = await seedAppt(null, { startedMinutesAgo: 1 }, 15);
    await expect(complete(a, p1().practitionerId)).rejects.toMatchObject({ code: "42501" });
    await complete(a, owner().practitionerId);
  });

  it("pinned: a practitioner cannot complete an OWNER-assigned appointment", async () => {
    const a = await seedAppt(owner().practitionerId, { startedMinutesAgo: 1 }, 15);
    await expect(complete(a, p1().practitionerId)).rejects.toMatchObject({ code: "42501" });
  });
});

describe("authorship is preserved across a handover", () => {
  it("the original practitioner's session keeps its author; the covering practitioner gets their own session", async () => {
    const a = await seedAppt(p1().practitionerId, { startedMinutesAgo: 1 }, 15);
    const start = (userId: string) =>
      asUser(userId, (q) =>
        q(`select * from public.start_session($1,'electrolysis',$2,90,$3)`, [S.clientId, a, S.studioId]),
      ).then((r) => r.rows[0] as { session_id: string; reused: boolean });
    const first = await start(p1().userId);
    expect((await handOver(p1().userId, a, p2().practitionerId, p1().practitionerId)).result).toBe("handed_over");
    const second = await start(p2().userId);
    expect(second.session_id).not.toBe(first.session_id);
    const rows = await adminQuery(
      `select id, practitioner_id, performed_by_practitioner_id from public.sessions where appointment_id = $1 order by started_at`,
      [a],
    );
    const byId = new Map(rows.rows.map((r) => [r.id, r]));
    expect(byId.get(first.session_id)).toMatchObject({
      practitioner_id: p1().practitionerId,
      performed_by_practitioner_id: p1().practitionerId,
    });
    expect(byId.get(second.session_id)).toMatchObject({
      practitioner_id: p2().practitionerId,
      performed_by_practitioner_id: p2().practitionerId,
    });
  });
});

describe("Ready for checkout", () => {
  const markReady = (userId: string, appt: string) =>
    asUser(userId, (q) => q(`select public.mark_appointment_ready_for_checkout($1,$2) r`, [appt, S.studioId])).then(
      (r) => r.rows[0].r as string,
    );
  const readyNotifications = async (appt: string) =>
    (await adminQuery(
      `select * from public.practitioner_notifications where appointment_id = $1 and event_type = 'appointment_ready_for_checkout'`,
      [appt],
    )).rows;

  it("the assigned practitioner marks a completed visit ready once; the owner is notified once", async () => {
    const a = await seedAppt(p1().practitionerId, { startedMinutesAgo: 1 }, 15);
    expect(await markReady(p1().userId, a)).toBe("not_completed");
    await complete(a, p1().practitionerId);
    expect(await markReady(p2().userId, a)).toBe("not_authorized");
    expect(await markReady(p1().userId, a)).toBe("marked");
    expect(await markReady(p1().userId, a)).toBe("already_marked");
    const rows = (await adminQuery(`select * from public.appointment_checkout_ready where appointment_id = $1`, [a])).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ studio_id: S.studioId, marked_by_practitioner_id: p1().practitionerId });
    const n = await readyNotifications(a);
    expect(n).toHaveLength(1);
    expect(n[0]).toMatchObject({ practitioner_id: null, href: `/calendar/${a}`, title: "Ready for checkout" });
  });

  // 0415's rule in one place (OPS, 5 Dec): on a visit assigned to p1, a same-studio practitioner who is NOT
  // assigned (p2) is refused both completion and Ready for checkout; the assigned practitioner and an owner
  // are accepted. The authority is the database, not the app's gate.
  it("a same-studio practitioner who is not assigned is refused; the assigned practitioner and the owner are accepted", async () => {
    const byAssignee = await seedAppt(p1().practitionerId, { startedMinutesAgo: 1 }, 15);
    const byOwner = await seedAppt(p1().practitionerId, { startedMinutesAgo: 20 }, 15);
    // Completion: mark_appointment_complete.
    for (const a of [byAssignee, byOwner]) {
      await expect(complete(a, p2().practitionerId)).rejects.toMatchObject({ code: "42501" });
    }
    await complete(byAssignee, p1().practitionerId);
    await complete(byOwner, owner().practitionerId);
    const completedBy = await adminQuery(
      `select appointment_id, actor_id from public.appointment_audit
        where appointment_id = any($1::uuid[]) and action = 'marked_complete'`,
      [[byAssignee, byOwner]],
    );
    expect(new Map(completedBy.rows.map((r) => [r.appointment_id, r.actor_id]))).toEqual(
      new Map([
        [byAssignee, p1().practitionerId],
        [byOwner, owner().practitionerId],
      ]),
    );
    // Ready for checkout: mark_appointment_ready_for_checkout.
    for (const a of [byAssignee, byOwner]) expect(await markReady(p2().userId, a)).toBe("not_authorized");
    expect(await markReady(p1().userId, byAssignee)).toBe("marked");
    expect(await markReady(owner().userId, byOwner)).toBe("marked");
    const marks = await adminQuery(
      `select appointment_id, marked_by_practitioner_id from public.appointment_checkout_ready
        where appointment_id = any($1::uuid[])`,
      [[byAssignee, byOwner]],
    );
    expect(new Map(marks.rows.map((r) => [r.appointment_id, r.marked_by_practitioner_id]))).toEqual(
      new Map([
        [byAssignee, p1().practitionerId],
        [byOwner, owner().practitionerId],
      ]),
    );
  });

  // Codex P2 on #1976: a reversed completion must not leave a stale "ready". The mark is removed in the same
  // transaction as any change that takes the appointment out of `completed` (the owner's revert is the one path).
  it("reverting the completion removes the Ready for checkout mark; a failed revert keeps it", async () => {
    const a = await seedAppt(p1().practitionerId, { startedMinutesAgo: 1 }, 15);
    await complete(a, p1().practitionerId);
    expect(await markReady(p1().userId, a)).toBe("marked");
    const marks = async () =>
      (await adminQuery(`select count(*)::int n from public.appointment_checkout_ready where appointment_id = $1`, [a])).rows[0].n;
    const revert = (actorUserId: string) =>
      adminQuery(`select public.revert_appointment_outcome($1,$2,$3,'completed',$4) code`, [
        a, S.studioId, actorUserId, "Marked complete by mistake, client rebooked",
      ]).then((r) => r.rows[0].code as string);
    // A refused revert (not the owner) changes nothing.
    expect(await revert(p1().userId)).toBe("not_owner");
    expect(await marks()).toBe(1);
    expect(await revert(owner().userId)).toBe("ok");
    expect((await adminQuery(`select status from public.appointments where id = $1`, [a])).rows[0].status).toBe("confirmed");
    expect(await marks()).toBe(0);
    // Completed again, it can be marked again (and the owner is not notified twice for the same appointment).
    await complete(a, p1().practitionerId);
    expect(await markReady(p1().userId, a)).toBe("marked");
    expect(await readyNotifications(a)).toHaveLength(1);
  });

  it("members read the mark (owner and a future desk see it); another studio does not", async () => {
    other = await seedSynthStudioB();
    created.push(other);
    const a = await seedAppt(p1().practitionerId, { startedMinutesAgo: 1 }, 15);
    await complete(a, p1().practitionerId);
    expect(await markReady(p1().userId, a)).toBe("marked");
    const read = (userId: string) =>
      asUser(userId, (q) => q(`select appointment_id from public.appointment_checkout_ready where appointment_id = $1`, [a]));
    expect((await read(owner().userId)).rows).toHaveLength(1);
    expect((await read(p2().userId)).rows).toHaveLength(1);
    expect((await read(other.practitioners[0].userId)).rows).toHaveLength(0);
  });
});

describe("privileges and the owner-only log", () => {
  it("another studio's owner reads none of the log, the Ready marks or the notifications", async () => {
    other = await seedSynthStudioB();
    created.push(other);
    const a = await seedAppt(p1().practitionerId, { startedMinutesAgo: 1 }, 15);
    expect((await handOver(p1().userId, a, p2().practitionerId, p1().practitionerId)).result).toBe("handed_over");
    await complete(a, p2().practitionerId);
    expect(
      (await asUser(p2().userId, (q) => q(`select public.mark_appointment_ready_for_checkout($1,$2) r`, [a, S.studioId]))).rows[0].r,
    ).toBe("marked");
    const outsider = other.practitioners[0].userId;
    const count = async (sql: string) => (await asUser(outsider, (q) => q(sql, [a]))).rows[0].n as number;
    expect(await count(`select count(*)::int n from public.appointment_handovers where appointment_id = $1`)).toBe(0);
    expect(await count(`select count(*)::int n from public.appointment_checkout_ready where appointment_id = $1`)).toBe(0);
    expect(await count(`select count(*)::int n from public.practitioner_notifications where appointment_id = $1`)).toBe(0);
    // ...while this studio's owner sees both notifications.
    const mine = await asUser(owner().userId, (q) =>
      q(`select event_type from public.practitioner_notifications where appointment_id = $1 order by event_type`, [a]),
    );
    expect(mine.rows.map((r) => r.event_type)).toEqual(["appointment_handed_over", "appointment_ready_for_checkout"]);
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

  it("the commands run for authenticated only; no role can write either table directly", async () => {
    const fn = async (role: string, sig: string) =>
      (await adminQuery(`select has_function_privilege($1, $2, 'execute') ok`, [role, sig])).rows[0].ok as boolean;
    for (const sig of [
      "public.hand_over_appointment(uuid,uuid,uuid,uuid,uuid)",
      "public.mark_appointment_ready_for_checkout(uuid,uuid)",
    ]) {
      expect(await fn("anon", sig)).toBe(false);
      expect(await fn("service_role", sig)).toBe(false);
      expect(await fn("authenticated", sig)).toBe(true);
    }
    expect(await fn("authenticated", "public.mark_appointment_complete(uuid,uuid,uuid)")).toBe(false);
    expect(await fn("anon", "public.mark_appointment_complete(uuid,uuid,uuid)")).toBe(false);
    for (const t of ["public.appointment_handovers", "public.appointment_checkout_ready"]) {
      for (const role of ["anon", "authenticated", "service_role"]) {
        for (const priv of ["insert", "update", "delete"]) {
          const ok = (await adminQuery(`select has_table_privilege($1, $2, $3) ok`, [role, t, priv])).rows[0].ok;
          expect({ t, role, priv, ok }).toEqual({ t, role, priv, ok: false });
        }
      }
    }
  });
});
