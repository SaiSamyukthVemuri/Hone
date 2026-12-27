// HON-214 (b): the studio OWNER sees a text that Twilio reported as not delivered, from the callback outcome, and no
// other role does. Real database: a 30034 status callback opens the incident (0215 trigger), the owner read returns
// the appointment, and the app's parser turns it into the notice the appointment and client pages render.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminQuery, asUser, closePool, seedMember, seedStudio, type SeededStudio } from "./helpers/harness";
import { readOwnerSmsDeliveryFailures } from "@/lib/sms/owner-delivery-notice";

const q = async <T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> =>
  (await adminQuery(text, params)).rows as T[];
const hash64 = () => (randomUUID() + randomUUID()).replace(/-/g, "");

let A: SeededStudio;
let member: { userId: string; practitionerId: string };
let blockedAppt = "";
let deliveredAppt = "";

async function seedAppointment(s: SeededStudio, hoursOut: number): Promise<string> {
  const r = await q<{ id: string }>(
    `insert into public.appointments
       (id, studio_id, practitioner_id, client_id, starts_at, ends_at,
        duration_minutes, status, cancellation_token_hash)
     values (gen_random_uuid(), $1, $2, $3,
             now() + ($4::text || ' hours')::interval,
             now() + ($4::text || ' hours')::interval + interval '45 minutes',
             45, 'confirmed', $5)
     returning id`,
    [s.studioId, s.practitionerId, s.clientId, String(hoursOut), hash64()],
  );
  return r[0]!.id;
}

async function textWithOutcome(s: SeededStudio, appt: string, status: string, code: number | null): Promise<void> {
  const [row] = await q<{ id: string }>(`select public.begin_appointment_sms_message($1,$2,'appointment_reminder_24h') as id`, [
    s.studioId,
    appt,
  ]);
  const sid = `SM${randomUUID().replace(/-/g, "")}`;
  await q(`select public.settle_sms_message($1,'accepted',$2,null,null)`, [row!.id, sid]);
  await q(`select * from public.record_sms_delivery_status($1,$2,$3,$4)`, [row!.id, sid, status, code]);
}

function clientFor(rows: unknown): SupabaseClient {
  return { rpc: async () => ({ data: rows, error: null }) } as unknown as SupabaseClient;
}

beforeAll(async () => {
  A = await seedStudio("sms-notice-a");
  member = await seedMember(A, "sms-notice-member");
  blockedAppt = await seedAppointment(A, 40);
  deliveredAppt = await seedAppointment(A, 44);
  await textWithOutcome(A, blockedAppt, "undelivered", 30034);
  await textWithOutcome(A, deliveredAppt, "delivered", null);
});
afterAll(async () => {
  await closePool();
});

describe("the owner sees the callback outcome; no other role does", () => {
  it("owner: the 30034 appointment reads as US carrier blocked, the delivered one reads as nothing", async () => {
    const rows = await asUser(A.userId, async (query) =>
      (await query(`select * from public.owner_delivery_incidents($1)`, [A.studioId])).rows,
    );
    const failures = await readOwnerSmsDeliveryFailures(clientFor(rows), { studioId: A.studioId, isOwner: true });
    expect(failures.get(blockedAppt)).toBe("us_carrier_blocked");
    expect(failures.has(deliveredAppt)).toBe(false);
  });

  it("a practitioner of the same studio is refused by the database", async () => {
    await expect(
      asUser(member.userId, (query) => query(`select * from public.owner_delivery_incidents($1)`, [A.studioId])),
    ).rejects.toMatchObject({ code: "42501" });
  });
});
