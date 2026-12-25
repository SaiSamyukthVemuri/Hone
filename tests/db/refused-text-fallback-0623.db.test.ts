import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, expect, it } from "vitest";
import { adminQuery, asRole, asUser, closePool, seedStudio, type SeededStudio } from "./helpers/harness";

const made: string[] = [];
let s: SeededStudio;
let slot = 0;
beforeEach(async () => { s = await seedStudio(`refused-${slot}`); made.push(s.studioId); });
afterAll(async () => { for (const id of made) await adminQuery(`delete from public.studios where id = $1`, [id]); await closePool(); });

const choose = () => adminQuery(`update public.studios set send_confirmation_emails = true, send_confirmation_sms = true, confirmation_email_fallback = true,
  send_24h_reminders = true, send_24h_sms_reminders = true, reminder_24h_email_fallback = true where id = $1`, [s.studioId]);
async function visit(starts = "1 day") {
  const id = randomUUID();
  slot += 2;
  await adminQuery(`insert into public.appointments (id, studio_id, practitioner_id, client_id, starts_at, ends_at, duration_minutes, status, cancellation_token_hash)
    values ($1,$2,$3,$4, now() + $5::interval + make_interval(hours => $6), now() + $5::interval + make_interval(hours => $6 + 1), 60, 'confirmed', encode(sha256(gen_random_uuid()::text::bytea), 'hex'))`,
    [id, s.studioId, s.practitionerId, s.clientId, starts, slot]);
  return id;
}
// The text goes through the ledger's own commands, as the sender and the provider's report do it.
async function text(appt: string, purpose: string, end: { status: "undelivered" | "delivered" | "failed" | "sent"; code?: number } | { refused: number }) {
  await adminQuery(`update public.appointments set sms_reminder_24h_send_attempts = 1 where id = $1 and $2 = 'appointment_reminder_24h'`, [appt, purpose]);
  {
    const q = adminQuery;
    const id = (await q(`select public.begin_appointment_sms_message($1,$2,$3) as id`, [s.studioId, appt, purpose])).rows[0].id;
    const sid = `SM${randomUUID().replaceAll("-", "")}`;
    if ("refused" in end) await q(`select public.settle_sms_message($1,'refused',null,$2,null)`, [id, end.refused]);
    else {
      await q(`select public.settle_sms_message($1,'accepted',$2,null,null)`, [id, sid]);
      await q(`select public.record_sms_delivery_status($1,$2,$3,$4)`, [id, sid, end.status, end.code ?? null]);
    }
  }
}
const take = async (limit = 500) => {
  const got = await adminQuery(`select appointment_id from public.take_refused_text_fallbacks($1)`, [limit]);
  return got.rows.map((r) => r.appointment_id as string);
};
const due = async (id: string) => (await adminQuery(`select sms_reminder_24h_fallback_due_at is not null and sms_reminder_24h_fallback_starts_at = starts_at as due from public.appointments where id = $1`, [id])).rows[0].due;

it("is off until the studio chooses it: a landline changes nothing", async () => {
  const id = await visit();
  await text(id, "appointment_confirmation", { status: "undelivered", code: 30006 });
  await text(id, "appointment_reminder_24h", { status: "undelivered", code: 30006 });
  expect(await take()).not.toContain(id);
  expect(await due(id)).not.toBe(true);
});

it.each([21211, 21614, 21635, 30005, 30006])("code %i, refused for good: the reminder is due by email and the confirmation is handed back", async (code) => {
  await choose();
  const id = await visit();
  await text(id, "appointment_confirmation", code < 30000 ? { refused: code } : { status: "undelivered", code });
  await text(id, "appointment_reminder_24h", code < 30000 ? { refused: code } : { status: "undelivered", code });
  expect(await take()).toContain(id);
  expect(await due(id)).toBe(true);
});

it.each([["a phone that is off", { status: "undelivered", code: 30003 }], ["a carrier filter", { status: "undelivered", code: 30007 }], ["a STOP", { refused: 21610 }], ["a delivered text", { status: "delivered" }], ["no code", { status: "failed" }]] as const)(
  "%s is not a refusal for good", async (_name, end) => {
    await choose();
    const id = await visit();
    await text(id, "appointment_confirmation", end as never);
    await text(id, "appointment_reminder_24h", end as never);
    expect(await take()).not.toContain(id);
    expect(await due(id)).not.toBe(true);
  });

it("judges only the newest text, a visit still to come, and one email", async () => {
  await choose();
  const later = await visit();
  await text(later, "appointment_confirmation", { status: "undelivered", code: 30006 });
  await text(later, "appointment_confirmation", { status: "delivered" });
  const past = await visit("-3 days -23 hours");
  await text(past, "appointment_confirmation", { status: "undelivered", code: 30006 });
  const sent = await visit();
  await text(sent, "appointment_confirmation", { status: "undelivered", code: 30006 });
  await adminQuery(`select public.claim_email_send($1,'confirmation')`, [sent]);
  await adminQuery(`select public.record_email_result($1,'confirmation',true)`, [sent]);
  const got = await take();
  for (const id of [later, past, sent]) expect(got).not.toContain(id);
});

it("a STOP that answers a later text ends it: an earlier refusal for good no longer counts, for either message", async () => {
  await choose();
  const id = await visit();
  for (const purpose of ["appointment_confirmation", "appointment_reminder_24h"]) {
    await text(id, purpose, { status: "undelivered", code: 30005 });
    await text(id, purpose, { refused: 21610 });
  }
  expect(await take()).not.toContain(id);
  expect(await due(id)).not.toBe(true);
});

it("only the reminder job can call it", async () => {
  expect((await asRole("service_role", (q) => q(`select * from public.take_refused_text_fallbacks(0)`))).rows).toEqual([]);
  await expect(asRole("anon", (q) => q(`select * from public.take_refused_text_fallbacks(1)`))).rejects.toMatchObject({ code: "42501" });
  await expect(asUser(s.userId, (q) => q(`select * from public.take_refused_text_fallbacks(1)`))).rejects.toMatchObject({ code: "42501" });
});
