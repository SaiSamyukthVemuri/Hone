// QA Phase 14 (independent QA, synthetic studio, no provider calls): a cancelled or moved appointment must leave
// no reminder for a time that is no longer true, and the time that is true must still get its reminders.
// The it.fails cases are the SMS-03 acceptance criteria (docs/13_BACKLOG_AND_DECISIONS.md): they pass while the known gap is
// open and turn red when SMS-03 lands, which is the signal to change them to it(). Reminders are not queued ahead: the cron picks confirmed appointments whose start falls in a window and whose
// per-channel *_sent_at column is still empty, and claims each one with claim_email_send / claim_reminder_sms_send.

import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { adminQuery, closePool } from "./helpers/harness";
import { dropSynthStudio, seedStudioWideOpenAllWeek, seedSynthStudioB, type SynthStudio } from "./helpers/synth-fleet";

let B: SynthStudio;
let serviceId: string;
const owner = () => B.practitioners.find((p) => p.role === "owner")!;
const P = (i: number) => B.practitioners[i].practitionerId;
const hash64 = () => (randomUUID() + randomUUID()).replace(/-/g, "");
const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();
const SENT_COLUMNS = [
  "reminder_24h_sent_at", "reminder_2h_sent_at", "sms_reminder_24h_sent_at", "sms_reminder_2h_sent_at",
] as const;

beforeEach(async () => {
  B = await seedSynthStudioB();
  await adminQuery(
    `update public.studios set practitioner_capacity_enabled = true, practitioner_capacity_booking_enabled = true,
       timezone = 'UTC', buffer_minutes = 0 where id = $1`,
    [B.studioId],
  );
  await seedStudioWideOpenAllWeek(B.studioId);
  serviceId = (await adminQuery(
    `insert into public.services (id, studio_id, name, default_duration_minutes, price_cents, active)
     values ($1,$2,'Consult',30,0,true) returning id`,
    [randomUUID(), B.studioId],
  )).rows[0].id as string;
});
afterEach(async () => {
  if (B) await dropSynthStudio(B);
});
afterAll(closePool);

async function seedAppt(startMs: number, practitioner = P(1)) {
  const r = await adminQuery(
    `insert into public.appointments
       (id, studio_id, practitioner_id, client_id, service_id, starts_at, ends_at, duration_minutes, status, cancellation_token_hash)
     values (gen_random_uuid(),$1,$2,$3,$4,$5::timestamptz,$6::timestamptz,30,'confirmed',$7)
     returning id, starts_at::text s, ends_at::text e`,
    [B.studioId, practitioner, B.clientId, serviceId, iso(startMs), iso(startMs + 30 * 60_000), hash64()],
  );
  return { id: r.rows[0].id as string, s: r.rows[0].s as string, e: r.rows[0].e as string };
}

/** What the cron leaves behind after a reminder went out on both channels for the given window. */
async function markSent(id: string, kind: "24h" | "2h") {
  await adminQuery(
    `update public.appointments set reminder_${kind}_sent_at = now(), reminder_${kind}_send_attempts = 1,
       sms_reminder_${kind}_sent_at = now(), sms_reminder_${kind}_send_attempts = 1 where id = $1`,
    [id],
  );
}

const move = (a: { id: string; s: string; e: string }, newStartMs: number, target: string | null = null) =>
  adminQuery(
    `select * from public.move_or_reassign_appointment($1,$2,$3,$4,$5::timestamptz,$6::timestamptz,$7::timestamptz)`,
    [a.id, B.studioId, owner().practitionerId, target, a.s, a.e, iso(newStartMs)],
  ).then((r) => r.rows[0].result as string);

const smsClaim = async (id: string, kind: "24h" | "2h", startMs: number) =>
  (await adminQuery(
    `select result from public.claim_reminder_sms_send($1,$2,$3::timestamptz,$4::timestamptz)`,
    [id, `reminder_${kind}`, iso(startMs - HOUR), iso(startMs + HOUR)],
  )).rows[0].result as string;

const emailClaim = async (id: string, kind: "24h" | "2h") =>
  (await adminQuery(`select public.claim_email_send($1,$2) as ok`, [id, `reminder_${kind}`])).rows[0].ok as boolean;

const sentState = async (id: string) =>
  (await adminQuery(`select ${SENT_COLUMNS.join(",")} from public.appointments where id=$1`, [id])).rows[0];

describe("Phase 14: reminders after a cancel or a move", () => {
  it("CONTROL: a cancelled appointment can no longer be claimed for an SMS reminder", async () => {
    const start = Date.parse("2031-09-16T10:00:00Z");
    const a = await seedAppt(start);
    await adminQuery(`update public.appointments set status='cancelled', cancelled_at=now(), cancellation_reason='qa' where id=$1`, [a.id]);
    expect(await smsClaim(a.id, "24h", start)).toBe("not_confirmed");
  });

  it("CONTROL: an SMS claim for the old time of a moved appointment is outside the window, so no obsolete text goes out", async () => {
    const start = Date.parse("2031-09-16T10:00:00Z");
    const a = await seedAppt(start);
    expect(await move(a, start + 48 * HOUR)).toBe("moved");
    expect(await smsClaim(a.id, "24h", start)).toBe("outside_window");
  });

  it.fails("SMS-03 (open, accepted for P0 on 2026-10-08): moved after its 24h reminders went out, the new time can be reminded again on both channels", async () => {
    const start = Date.parse("2031-09-16T10:00:00Z");
    const a = await seedAppt(start);
    await markSent(a.id, "24h");
    const newStart = start + 72 * HOUR;
    expect(await move(a, newStart)).toBe("moved");
    const after = await sentState(a.id);
    expect(after.reminder_24h_sent_at).toBeNull();
    expect(after.sms_reminder_24h_sent_at).toBeNull();
    expect(await smsClaim(a.id, "24h", newStart)).toBe("claimed");
    expect(await emailClaim(a.id, "24h")).toBe(true);
  });

  it.fails("SMS-03 (open, accepted for P0 on 2026-10-08): moved after both 24h and 2h reminders, the 2h reminder for the new time is not lost either", async () => {
    const start = Date.parse("2031-09-16T10:00:00Z");
    const a = await seedAppt(start);
    await markSent(a.id, "24h");
    await markSent(a.id, "2h");
    const newStart = start + 26 * HOUR;
    expect(await move(a, newStart)).toBe("moved");
    expect(await sentState(a.id)).toEqual({
      reminder_24h_sent_at: null, reminder_2h_sent_at: null, sms_reminder_24h_sent_at: null, sms_reminder_2h_sent_at: null,
    });
    expect(await smsClaim(a.id, "2h", newStart)).toBe("claimed");
  });

  it.fails("SMS-03 (open, accepted for P0 on 2026-10-08): three failed attempts at the old time do not block the reminder for the new time", async () => {
    const start = Date.parse("2031-09-16T10:00:00Z");
    const a = await seedAppt(start);
    await adminQuery(`update public.appointments set sms_reminder_24h_send_attempts = 3, reminder_24h_send_attempts = 3 where id=$1`, [a.id]);
    const newStart = start + 72 * HOUR;
    expect(await move(a, newStart)).toBe("moved");
    expect(await smsClaim(a.id, "24h", newStart)).toBe("claimed");
    expect(await emailClaim(a.id, "24h")).toBe(true);
  });

  it("SMS-03 required test: claim, move, second claim is refused while the first claim is fresh (no two sends for one slot)", async () => {
    const start = Date.parse("2031-09-16T10:00:00Z");
    const a = await seedAppt(start);
    expect(await smsClaim(a.id, "24h", start)).toBe("claimed");
    const newStart = start + 72 * HOUR;
    expect(await move(a, newStart)).toBe("moved");
    expect(await smsClaim(a.id, "24h", newStart)).not.toBe("claimed");
  });

  it("CONTROL: a change of practitioner at the same time keeps the sent reminders, so the client is not reminded twice", async () => {
    const start = Date.parse("2031-09-16T10:00:00Z");
    const a = await seedAppt(start);
    await markSent(a.id, "24h");
    expect(await move(a, start, P(2))).toBe("reassigned");
    const after = await sentState(a.id);
    expect(after.reminder_24h_sent_at).not.toBeNull();
    expect(after.sms_reminder_24h_sent_at).not.toBeNull();
    expect(await smsClaim(a.id, "24h", start)).toBe("not_claimed");
  });

  it("CONTROL: an edit that leaves the time alone keeps the sent reminders", async () => {
    const start = Date.parse("2031-09-16T10:00:00Z");
    const a = await seedAppt(start);
    await markSent(a.id, "24h");
    await adminQuery(`update public.appointments set notes = 'qa note' where id=$1`, [a.id]);
    expect((await sentState(a.id)).sms_reminder_24h_sent_at).not.toBeNull();
  });
});
