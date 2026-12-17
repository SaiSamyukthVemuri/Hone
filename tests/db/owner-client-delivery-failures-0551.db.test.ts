// HON-299 (0551): the client and appointment notices read failures scoped to the client before the limit, so newer
// failures at other clients cannot hide this client's. Owner only; another studio's client returns nothing.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, asUser, closePool, seedMember, seedStudio, type SeededStudio } from "./helpers/harness";

const q = async <T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> =>
  (await adminQuery(text, params)).rows as T[];
const hash64 = () => (randomUUID() + randomUUID()).replace(/-/g, "");

let A: SeededStudio;
let B: SeededStudio;
let member: { userId: string; practitionerId: string };
let target = "";
let otherClient = "";

async function seedAppointment(s: SeededStudio, clientId: string, hoursOut: number): Promise<string> {
  const r = await q<{ id: string }>(
    `insert into public.appointments
       (id, studio_id, practitioner_id, client_id, starts_at, ends_at,
        duration_minutes, status, cancellation_token_hash)
     values (gen_random_uuid(), $1, $2, $3,
             now() + ($4::text || ' hours')::interval,
             now() + ($4::text || ' hours')::interval + interval '45 minutes',
             45, 'confirmed', $5)
     returning id`,
    [s.studioId, s.practitionerId, clientId, String(hoursOut), hash64()],
  );
  return r[0]!.id;
}

async function undelivered(s: SeededStudio, appt: string, code: number, purpose = "appointment_reminder_24h"): Promise<void> {
  const [row] = await q<{ id: string }>(`select public.begin_appointment_sms_message($1,$2,$3) as id`, [
    s.studioId,
    appt,
    purpose,
  ]);
  const sid = `SM${randomUUID().replace(/-/g, "")}`;
  await q(`select public.settle_sms_message($1,'accepted',$2,null,null)`, [row!.id, sid]);
  await q(`select * from public.record_sms_delivery_status($1,$2,'undelivered',$3)`, [row!.id, sid, code]);
}

const scoped = (userId: string, studioId: string, clientId: string, appointmentId: string | null = null) =>
  asUser(userId, async (query) =>
    (await query(`select * from public.owner_client_delivery_failures($1,$2,$3)`, [studioId, clientId, appointmentId])).rows,
  );

beforeAll(async () => {
  A = await seedStudio("client-failures-a");
  B = await seedStudio("client-failures-b");
  member = await seedMember(A, "client-failures-member");
  otherClient = randomUUID();
  await q(`insert into public.clients (id, studio_id, name) values ($1,$2,'Other client')`, [otherClient, A.studioId]);
  target = await seedAppointment(A, A.clientId, 30);
  await undelivered(A, target, 30034);
  for (let i = 0; i < 205; i += 1) await undelivered(A, await seedAppointment(A, otherClient, 40 + i), 30003);
});
afterAll(async () => {
  await closePool();
});

describe("0551 owner_client_delivery_failures", () => {
  it("the studio-wide projection has dropped this client's failure behind 205 newer ones at another client", async () => {
    const rows = await asUser(A.userId, async (query) =>
      (await query(`select retained_failed_appointments from public.owner_delivery_incidents($1)`, [A.studioId])).rows,
    );
    const ids = rows.flatMap((r) => (r.retained_failed_appointments as Array<{ appointment_id: string }>).map((x) => x.appointment_id));
    expect(ids).not.toContain(target);
  });

  it("the scoped read still returns it, with its 30034 reason, for the client and for the appointment", async () => {
    expect(await scoped(A.userId, A.studioId, A.clientId)).toEqual([
      expect.objectContaining({ appointment_id: target, channel: "sms", last_reason: "twilio_30034" }),
    ]);
    expect(await scoped(A.userId, A.studioId, A.clientId, target)).toHaveLength(1);
    expect(await scoped(A.userId, A.studioId, A.clientId, randomUUID())).toHaveLength(0);
  });

  it("a later failure of another purpose on the same appointment does not hide the US carrier block", async () => {
    await undelivered(A, target, 30003, "appointment_reminder_2h");
    const rows = await scoped(A.userId, A.studioId, A.clientId, target);
    expect(rows.map((r) => r.last_reason)).toContain("twilio_30034");
  });

  it("another studio's client and another studio's owner get nothing", async () => {
    expect(await scoped(A.userId, A.studioId, B.clientId)).toHaveLength(0);
    await expect(scoped(B.userId, A.studioId, A.clientId)).rejects.toMatchObject({ code: "42501" });
  });

  it("a practitioner of the same studio is refused", async () => {
    await expect(scoped(member.userId, A.studioId, A.clientId)).rejects.toMatchObject({ code: "42501" });
  });

  it("only authenticated may execute it", async () => {
    const rows = await q<{ anon: boolean; auth: boolean; svc: boolean }>(
      `select has_function_privilege('anon', 'public.owner_client_delivery_failures(uuid,uuid,uuid)', 'execute') as anon,
              has_function_privilege('authenticated', 'public.owner_client_delivery_failures(uuid,uuid,uuid)', 'execute') as auth,
              has_function_privilege('service_role', 'public.owner_client_delivery_failures(uuid,uuid,uuid)', 'execute') as svc`,
    );
    expect(rows[0]).toEqual({ anon: false, auth: true, svc: false });
  });
});
