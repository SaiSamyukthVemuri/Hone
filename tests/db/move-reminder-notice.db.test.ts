// A visit moved after its reminder went out. The real move action, local stack, no sends.
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildReminderCandidateQuery } from "@/lib/cron/reminder-candidate-query";
import { adminQuery, closePool, seedStudio, type SeededStudio } from "./helpers/harness";
import { seedStudioWideOpenAllWeek } from "./helpers/synth-fleet";
import { serviceClient, signedIn } from "./helpers/signed-in-actions";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (f: unknown) => f }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`REDIRECT ${to}`); }, notFound: () => { throw new Error("NOT_FOUND"); } }));
vi.mock("@/lib/supabase/server", async () => ({ createClient: async () => (await import("./helpers/signed-in-actions")).userClient() }));
vi.mock("@/lib/supabase/admin-server", async () => ({ createAdminClient: (await import("./helpers/signed-in-actions")).serviceClient }));
vi.mock("@/lib/supabase/queries", async (orig) => ({ ...(await orig<object>()), getCurrentPractitionerWithStudio: (await import("./helpers/signed-in-actions")).currentPractitioner }));
const note = vi.hoisted(() => ({ calls: 0 }));
vi.mock("@/lib/email/notify-appointment-moved", () => ({ notifyAppointmentMoved: async () => { note.calls += 1; return "sent"; } }));
vi.mock("@/lib/app-origin", async (orig) => ({ ...(await orig<object>()), getRequiredAppOrigin: () => "http://localhost:3000" }));

const WENT_OUT = "A reminder already went out for an earlier time. Hone will not send one for the new time. Let the client know the new time.";
const USED_UP = "Hone tried to send a reminder for an earlier time and could not. It will not send one for the new time. Let the client know the new time.";
const NO_EMAIL = " The client has no email address in Hone, so they were not sent the new time either.";
const HOUR = 3_600_000;
const SLOTS = ["reminder_24h", "reminder_2h", "sms_reminder_24h", "sms_reminder_2h"] as const;
type Slot = (typeof SLOTS)[number];
const SWITCH: Record<Slot, string> = {
  reminder_24h: "send_24h_reminders", reminder_2h: "send_2h_reminders",
  sms_reminder_24h: "send_24h_sms_reminders", sms_reminder_2h: "send_2h_sms_reminders",
};

let S: SeededStudio;
let serviceId: string;
beforeEach(async () => {
  note.calls = 0;
  S = await seedStudio(`move-notice-${randomUUID().slice(0, 8)}`);
  Object.assign(signedIn, { userId: S.userId, studioId: S.studioId });
  await adminQuery(`update public.studios set timezone = 'UTC', buffer_minutes = 0 where id = $1`, [S.studioId]);
  await seedStudioWideOpenAllWeek(S.studioId);
  serviceId = (await adminQuery(`insert into public.services (studio_id, name, default_duration_minutes, price_cents, active) values ($1,'Synthetic service',30,0,true) returning id`, [S.studioId])).rows[0].id;
  await adminQuery(`update public.clients set email = 'synthetic@harness.local', phone = $2, sms_consent_at = now() where id = $1`,
    [S.clientId, `+1416${2_000_000 + Math.floor(Math.random() * 7_000_000)}`]); // Unique: an opt-out stops a number everywhere.
});
afterAll(closePool);

const switchesOn = (on: readonly Slot[]) =>
  adminQuery(`update public.studios set ${SLOTS.map((s) => `${SWITCH[s]} = ${on.includes(s)}`).join(", ")} where id = $1`, [S.studioId]);
// 15:00 UTC keeps every text inside sending hours.
const day = (n: number) => { const d = new Date(Date.now() + n * 24 * HOUR); d.setUTCHours(15, 0, 0, 0); return d; };
const soon = (h: number) => new Date(Math.ceil((Date.now() + h * HOUR) / (HOUR / 4)) * (HOUR / 4));

async function visit(start: Date, marks: Partial<Record<Slot, "sent" | number>>) {
  const id = (await adminQuery(
    `insert into public.appointments (studio_id, practitioner_id, client_id, service_id, starts_at, ends_at, duration_minutes, status, cancellation_token_hash)
     values ($1,$2,$3,$4,$5,$5::timestamptz + interval '30 minutes',30,'confirmed',$6) returning id`,
    [S.studioId, S.practitionerId, S.clientId, serviceId, start.toISOString(), randomUUID().replaceAll("-", "").padEnd(64, "0")])).rows[0].id as string;
  for (const [slot, mark] of Object.entries(marks)) {
    await adminQuery(`update public.appointments set ${slot}_sent_at = $2, ${slot}_send_attempts = $3 where id = $1`,
      [id, mark === "sent" ? new Date().toISOString() : null, mark === "sent" ? 1 : mark]);
  }
  return id;
}
const marksOf = async (id: string) =>
  (await adminQuery(`select ${SLOTS.flatMap((s) => [`${s}_sent_at`, `${s}_send_attempts`]).join(", ")} from public.appointments where id = $1`, [id])).rows[0];

async function move(id: string, from: Date, to: Date) {
  const { moveAppointmentAction } = await import("@/app/(app)/calendar/move-appointment-actions");
  const before = await marksOf(id);
  const r = await moveAppointmentAction({
    appointmentId: id, expectedStartsAt: from.toISOString(), expectedEndsAt: new Date(from.getTime() + HOUR / 2).toISOString(),
    localDate: to.toISOString().slice(0, 10), localTime: to.toISOString().slice(11, 16), mode: "custom_time", outsideAvailabilityConfirmed: true,
  });
  expect(r, JSON.stringify(r)).toMatchObject({ ok: true, startsAt: expect.anything(), message: "Appointment moved.", notificationStatus: "sent" });
  expect(await marksOf(id)).toEqual(before);
  expect(note.calls).toBe(1);
  return (r as { reminderNotice?: string | null }).reminderNotice ?? null;
}
// What the reminder job itself would still pick up for the new time.
async function due(id: string, start: Date, on: readonly Slot[]) {
  const out: Slot[] = [];
  for (const slot of on) {
    const { data, error } = await buildReminderCandidateQuery(serviceClient(), {
      startIso: new Date(start.getTime() - HOUR).toISOString(), endIso: new Date(start.getTime() + HOUR).toISOString(),
      notSentColumn: `${slot}_sent_at`, attemptsColumn: `${slot}_send_attempts`, after: null, limit: 500, signal: new AbortController().signal,
    });
    expect(error).toBeNull();
    if ((data ?? []).some((r) => (r as { id: string }).id === id)) out.push(slot);
  }
  return out;
}

describe("staff are told when a moved visit gets no reminder", () => {
  it.each<{ name: string; on: Slot[]; marks: Partial<Record<Slot, "sent" | number>>; notice: string }>([
    { name: "email, day-before only", on: ["reminder_24h"], marks: { reminder_24h: "sent" }, notice: WENT_OUT },
    { name: "text, day-before only", on: ["sms_reminder_24h"], marks: { sms_reminder_24h: "sent" }, notice: WENT_OUT },
    { name: "email and text, day-before only", on: ["reminder_24h", "sms_reminder_24h"], marks: { reminder_24h: "sent", sms_reminder_24h: "sent" }, notice: WENT_OUT },
    { name: "email, both reminders gone", on: ["reminder_24h", "reminder_2h"], marks: { reminder_24h: "sent", reminder_2h: "sent" }, notice: WENT_OUT },
    { name: "email, attempts used up", on: ["reminder_24h"], marks: { reminder_24h: 3 }, notice: USED_UP },
    { name: "text, attempts used up", on: ["sms_reminder_24h"], marks: { sms_reminder_24h: 3 }, notice: USED_UP },
  ])("FAULT $name", async ({ on, marks, notice }) => {
    await switchesOn(on);
    const from = day(1), to = day(5);
    const id = await visit(from, marks);
    expect(await move(id, from, to)).toBe(notice);
    expect(await due(id, to, on)).toEqual([]);
  });

  it("FAULT moved to a time too close for any reminder", async () => {
    await switchesOn(["reminder_24h", "reminder_2h"]);
    const from = soon(20), to = soon(1);
    const id = await visit(from, { reminder_24h: "sent" });
    expect(await move(id, from, to)).toBe(WENT_OUT);
  });

  it("FAULT a client without an email address also got no message with the new time", async () => {
    await switchesOn(["sms_reminder_24h"]);
    await adminQuery(`update public.clients set email = null where id = $1`, [S.clientId]);
    const from = day(1), to = day(5);
    const id = await visit(from, { sms_reminder_24h: "sent" });
    expect(await move(id, from, to)).toBe(WENT_OUT + NO_EMAIL);
  });

  it("FAULT the remaining text does not count when the client turned it off or opted out", async () => {
    const on: Slot[] = ["reminder_24h", "sms_reminder_2h"];
    await switchesOn(on);
    await adminQuery(`insert into public.client_reminder_preferences (studio_id, client_id, reminder, enabled) values ($1,$2,'sms_2h',false)`, [S.studioId, S.clientId]);
    const from = day(1), to = day(5);
    const first = await visit(from, { reminder_24h: "sent" });
    expect(await move(first, from, to)).toBe(WENT_OUT);
    note.calls = 0;
    await adminQuery(`update public.client_reminder_preferences set enabled = true where client_id = $1`, [S.clientId]);
    await adminQuery(`update public.clients set sms_opted_out_at = now() where id = $1`, [S.clientId]);
    const from2 = day(2), to2 = day(7);
    const second = await visit(from2, { reminder_24h: "sent" });
    expect(await move(second, from2, to2)).toBe(WENT_OUT);
  });
});

describe("CONTROL no notice when a reminder still goes out", () => {
  it.each<{ name: string; on: Slot[]; marks: Partial<Record<Slot, "sent" | number>>; left: Slot[] }>([
    { name: "nothing was sent yet", on: ["reminder_24h", "sms_reminder_24h"], marks: {}, left: ["reminder_24h", "sms_reminder_24h"] },
    { name: "the two-hour email is left", on: ["reminder_24h", "reminder_2h"], marks: { reminder_24h: "sent" }, left: ["reminder_2h"] },
    { name: "the text is left", on: ["reminder_24h", "sms_reminder_24h"], marks: { reminder_24h: "sent" }, left: ["sms_reminder_24h"] },
    { name: "an attempt is left", on: ["reminder_24h"], marks: { reminder_24h: 2 }, left: ["reminder_24h"] },
    { name: "the studio sends no reminders", on: [], marks: {}, left: [] },
  ])("$name", async ({ on, marks, left }) => {
    await switchesOn(on);
    const from = day(1), to = day(5);
    const id = await visit(from, marks);
    expect(await move(id, from, to)).toBeNull();
    expect(await due(id, to, on)).toEqual(left);
  });

  it("the day-before reminder went out and the new time is close, but the two-hour email is ahead", async () => {
    await switchesOn(["reminder_24h", "reminder_2h"]);
    const from = soon(20), to = soon(6);
    const id = await visit(from, { reminder_24h: "sent" });
    expect(await move(id, from, to)).toBeNull();
  });
});

describe("an edited time follows the same rules as a move", () => {
  async function edit(id: string, from: Date, to: Date, over: { notes?: string; sameDayAck?: string } = {}) {
    const { editAppointmentAction } = await import("@/app/(app)/calendar/edit-appointment-actions");
    const { notesFingerprint } = await import("@/lib/appointments/notes-fingerprint");
    return editAppointmentAction({
      appointmentId: id,
      expected: {
        startsAt: from.toISOString(), endsAt: new Date(from.getTime() + HOUR / 2).toISOString(), serviceId, practitionerId: S.practitionerId, notesFingerprint: notesFingerprint(null),
      },
      localDate: to.toISOString().slice(0, 10), localTime: to.toISOString().slice(11, 16), serviceId, durationMinutes: 30, practitionerId: S.practitionerId,
      notesChanged: over.notes !== undefined, notes: over.notes ?? null, outsideAvailabilityConfirmed: false, sameDayAck: over.sameDayAck ?? null,
    });
  }

  it("FAULT the reminder already went out: the edit says so and leaves the reminder record alone", async () => {
    await switchesOn(["reminder_24h"]);
    const from = day(1), to = day(5);
    const id = await visit(from, { reminder_24h: "sent" });
    const before = await marksOf(id);
    expect(await edit(id, from, to)).toMatchObject({ ok: true, changed: ["time"], reminderNotice: WENT_OUT });
    expect(await marksOf(id)).toEqual(before);
    expect(note.calls).toBe(1);
  });
  it("CONTROL a reminder is still due, or only the notes change: no notice", async () => {
    await switchesOn(["reminder_24h"]);
    const from = day(1), to = day(5);
    const id = await visit(from, {});
    expect(await edit(id, from, to)).toMatchObject({ ok: true, reminderNotice: null });
    const other = await visit(day(2), { reminder_24h: "sent" });
    note.calls = 0;
    expect(await edit(other, day(2), day(2), { notes: "Synthetic note" })).toMatchObject({ ok: true, changed: ["notes"], reminderNotice: null });
    expect(note.calls).toBe(0);
  });
  it("warns about the client's other visit that day before it writes, and refuses a start that is not an open time", async () => {
    const from = day(1), to = day(5);
    const id = await visit(from, {});
    const there = new Date(to.getTime() + 3 * HOUR);
    await visit(there, {});
    const warned = await edit(id, from, to);
    expect(warned).toMatchObject({ ok: false, code: "same_day", sameDay: { existing: [{ startsAt: there.toISOString() }] } });
    if (warned.ok || warned.code !== "same_day") throw new Error("expected a warning");
    expect(await edit(id, from, new Date(to.getTime() + 7 * 60_000))).toMatchObject({ ok: false, code: "not_offered" });
    expect(await edit(id, from, to, { sameDayAck: warned.sameDay.ack })).toMatchObject({ ok: true });
  });
});
