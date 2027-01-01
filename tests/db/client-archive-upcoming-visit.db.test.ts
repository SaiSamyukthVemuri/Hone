// A client with an upcoming visit cannot be archived, and an archived client cannot be booked again by staff.
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { localDateString, localTimeString } from "@/lib/booking/tz";
import { buildReminderCandidateQuery } from "@/lib/cron/reminder-candidate-query";
import { adminQuery, closePool, seedHistoricalAppointmentAudit, seedStudio, type SeededStudio } from "./helpers/harness";
import { form, serviceClient, signedIn } from "./helpers/signed-in-actions";
import { seedStudioWideOpenAllWeek } from "./helpers/synth-fleet";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (f: unknown) => f }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`REDIRECT ${to}`); }, notFound: () => { throw new Error("NOT_FOUND"); } }));
vi.mock("@/lib/supabase/server", async () => ({ createClient: async () => (await import("./helpers/signed-in-actions")).userClient() }));
vi.mock("@/lib/supabase/admin-server", async () => ({ createAdminClient: (await import("./helpers/signed-in-actions")).serviceClient }));
vi.mock("@/lib/supabase/queries", async (orig) => ({ ...(await orig<object>()), getCurrentPractitionerWithStudio: (await import("./helpers/signed-in-actions")).currentPractitioner }));
const sent = vi.hoisted(() => ({ count: 0 }));
const silent = (orig: () => Promise<Record<string, unknown>>) => orig().then((real) =>
  Object.fromEntries(Object.entries(real).map(([k, v]) => [k, k.startsWith("send") ? async () => { sent.count += 1; return { ok: true, id: "fake" }; } : v])));
vi.mock("@/lib/email/send-appointment", (orig) => silent(orig as () => Promise<Record<string, unknown>>));
vi.mock("@/lib/sms/send-appointment", (orig) => silent(orig as () => Promise<Record<string, unknown>>));

const HOUR = 3_600_000;
const ARCHIVED = { ok: false, error: "This client is archived. Unarchive them first." };
let S: SeededStudio;
let serviceId: string;

beforeEach(async () => {
  sent.count = 0;
  S = await seedStudio(`archive-guard-${randomUUID().slice(0, 8)}`);
  Object.assign(signedIn, { userId: S.userId, studioId: S.studioId });
  await adminQuery(`update public.studios set timezone = 'UTC', buffer_minutes = 0 where id = $1`, [S.studioId]);
  await seedStudioWideOpenAllWeek(S.studioId);
  serviceId = (await adminQuery(`insert into public.services (studio_id, name, default_duration_minutes, price_cents, active) values ($1,'Consult',30,0,true) returning id`, [S.studioId])).rows[0].id;
});
afterAll(closePool);

const startIn = (h: number) => new Date(Math.ceil((Date.now() + h * HOUR) / HOUR) * HOUR);
async function visit(start: Date, status = "confirmed", clientId = S.clientId) {
  return (await adminQuery(
    `insert into public.appointments (studio_id, practitioner_id, client_id, service_id, starts_at, ends_at, duration_minutes, status, cancellation_token_hash)
     values ($1,$2,$3,$4,$5,$5::timestamptz + interval '30 minutes',30,$6,$7) returning id`,
    [S.studioId, S.practitionerId, clientId, serviceId, start.toISOString(), status, randomUUID().replaceAll("-", "").padEnd(64, "0")])).rows[0].id as string;
}
async function archive(clientId = S.clientId): Promise<unknown> {
  const { archiveClientAction } = await import("@/app/(app)/clients/[id]/actions");
  return (archiveClientAction(form({ client_id: clientId })) as Promise<unknown>).catch((e: Error) => e.message);
}
const archiveDirectly = () => adminQuery(`update public.clients set archived_at = now() where id = $1`, [S.clientId]);
const archivedAt = async () => (await adminQuery(`select archived_at from public.clients where id = $1`, [S.clientId])).rows[0].archived_at;
const stored = async (id: string) => (await adminQuery(`select status, starts_at from public.appointments where id = $1`, [id])).rows[0] as { status: string; starts_at: Date };
async function due(id: string, start: Date, column: "reminder_24h" | "sms_reminder_24h") {
  const { data, error } = await buildReminderCandidateQuery(serviceClient(), {
    startIso: new Date(start.getTime() - HOUR).toISOString(), endIso: new Date(start.getTime() + HOUR).toISOString(),
    notSentColumn: `${column}_sent_at`, attemptsColumn: `${column}_send_attempts`, after: null, limit: 500, signal: new AbortController().signal,
  } as Parameters<typeof buildReminderCandidateQuery>[1]);
  expect(error).toBeNull();
  return (data ?? []).some((r) => (r as { id: string }).id === id);
}

describe("archiving a client who has an upcoming visit", () => {
  it("is refused with the count, and the visit keeps its email and text reminders", async () => {
    const start = startIn(24);
    const id = await visit(start);
    await visit(startIn(72));
    expect(await archive()).toEqual({ ok: false, error: "Not archived. This client has 2 upcoming appointments. Cancel them, or wait until they are over, before archiving." });
    expect(await archivedAt()).toBeNull();
    expect((await stored(id)).status).toBe("confirmed");
    expect(await due(id, start, "reminder_24h")).toBe(true);
    expect(await due(id, start, "sms_reminder_24h")).toBe(true);
  });

  it("is allowed when the client has only past, cancelled or other people's visits", async () => {
    const other = (await adminQuery(`insert into public.clients (studio_id, name) values ($1, 'Synthetic other') returning id`, [S.studioId])).rows[0].id;
    await visit(startIn(24), "confirmed", other);
    await visit(startIn(48), "cancelled");
    await visit(startIn(-48), "confirmed");
    expect(await archive()).toBe("REDIRECT /clients");
    expect(await archivedAt()).not.toBeNull();
  });

  it("does not reach a client of another studio", async () => {
    const other = await seedStudio(`archive-guard-b-${randomUUID().slice(0, 8)}`);
    expect(await archive(other.clientId)).toBe("Client not found.");
    expect((await adminQuery(`select archived_at from public.clients where id = $1`, [other.clientId])).rows[0].archived_at).toBeNull();
  });
});

describe("staff booking for an archived client", () => {
  async function book() {
    const { bookAppointmentForClientAction } = await import("@/app/(app)/calendar/actions");
    return bookAppointmentForClientAction(form({ client_id: S.clientId, service_id: serviceId, starts_at: startIn(48).toISOString() }));
  }
  const visits = async () => (await adminQuery(`select count(*)::int as n from public.appointments where client_id = $1`, [S.clientId])).rows[0].n;

  it("refuses a new booking, writes nothing and sends nothing", async () => {
    await archiveDirectly();
    expect(await book()).toEqual(ARCHIVED);
    expect(await visits()).toBe(0);
    expect(sent.count).toBe(0);
  });

  it("books again once the client is unarchived", async () => {
    await archiveDirectly();
    const { unarchiveClientAction } = await import("@/app/(app)/clients/[id]/actions");
    await unarchiveClientAction(form({ client_id: S.clientId })).catch((e: Error) => e.message);
    expect(await book()).toMatchObject({ ok: true });
    expect(await visits()).toBe(1);
  });

  async function move(id: string, from: Date, to: Date) {
    const { moveAppointmentAction } = await import("@/app/(app)/calendar/move-appointment-actions");
    return moveAppointmentAction({
      appointmentId: id, expectedStartsAt: from.toISOString(), expectedEndsAt: new Date(from.getTime() + HOUR / 2).toISOString(),
      localDate: localDateString(to, "UTC"), localTime: localTimeString(to, "UTC"), mode: "custom_time", outsideAvailabilityConfirmed: true,
    });
  }

  it("refuses to move a visit that was left behind by an earlier archive, and moves it for an active client", async () => {
    const start = startIn(24);
    const id = await visit(start);
    await archiveDirectly();
    expect(await move(id, start, startIn(72))).toEqual(ARCHIVED);
    expect((await stored(id)).starts_at.toISOString()).toBe(start.toISOString());
    await adminQuery(`update public.clients set archived_at = null where id = $1`, [S.clientId]);
    expect(await move(id, start, startIn(72))).toMatchObject({ ok: true });
  });

  it("refuses to give that visit a new time or a longer length through the edit form, and saves it for an active client", async () => {
    const start = startIn(24), to = startIn(72);
    const id = await visit(start);
    const { editAppointmentAction } = await import("@/app/(app)/calendar/edit-appointment-actions");
    const { notesFingerprint } = await import("@/lib/appointments/notes-fingerprint");
    const edit = (at = to, minutes = 30) => editAppointmentAction({
      appointmentId: id,
      expected: { startsAt: start.toISOString(), endsAt: new Date(start.getTime() + HOUR / 2).toISOString(), serviceId, practitionerId: S.practitionerId, notesFingerprint: notesFingerprint(null) },
      localDate: localDateString(at, "UTC"), localTime: localTimeString(at, "UTC"), serviceId, durationMinutes: minutes, practitionerId: S.practitionerId,
      notesChanged: false, notes: null, outsideAvailabilityConfirmed: true,
    });
    await archiveDirectly();
    expect(await edit()).toMatchObject(ARCHIVED);
    expect(await edit(start, 360)).toMatchObject(ARCHIVED);
    expect((await stored(id)).starts_at.toISOString()).toBe(start.toISOString());
    await adminQuery(`update public.clients set archived_at = null where id = $1`, [S.clientId]);
    expect(await edit()).toMatchObject({ ok: true, changed: ["time"] });
  });

  it("refuses to restore a cancelled upcoming visit, and restores it for an active client", async () => {
    const id = await visit(startIn(24), "cancelled");
    await seedHistoricalAppointmentAudit({ appointmentId: id, actorType: "practitioner", actorId: S.practitionerId, action: "cancelled", createdAtSql: "now() - interval '1 hour'" });
    const { revertAppointmentOutcomeAction } = await import("@/app/(app)/calendar/appointment-repair-actions");
    const restore = () => revertAppointmentOutcomeAction({ appointmentId: id, expectedStatus: "cancelled", reason: "Cancelled by mistake" });
    await archiveDirectly();
    expect(await restore()).toEqual(ARCHIVED);
    expect((await stored(id)).status).toBe("cancelled");
    await adminQuery(`update public.clients set archived_at = null where id = $1`, [S.clientId]);
    expect(await restore()).toEqual({ ok: true });
  });
});
