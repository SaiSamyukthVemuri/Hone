// HON-214: the owner's blocked-text notice warns that email has failed too only when an OPEN email incident still holds a
// failed email for one of THIS client's appointments. Runs the real owner read (owner_delivery_incidents, owner session)
// against the local stack, then the same pure intersection the page uses.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { emailFailedAppointmentIds } from "@/lib/sms/owner-delivery-notice";
import { adminQuery, asUser, closePool, seedStudio, type SeededStudio } from "./helpers/harness";

let A: SeededStudio;
let B: SeededStudio;
let slot = 0;

beforeAll(async () => {
  A = await seedStudio("email-notice-a");
  B = await seedStudio("email-notice-b");
});
afterAll(async () => {
  await closePool();
});

async function appointment(s: SeededStudio, clientId = s.clientId): Promise<string> {
  const hours = 40 + slot++ * 2;
  const r = await adminQuery(
    `insert into public.appointments
       (id, studio_id, practitioner_id, client_id, starts_at, ends_at, duration_minutes, status, cancellation_token_hash)
     values (gen_random_uuid(), $1, $2, $3, now() + ($4::text || ' hours')::interval,
             now() + ($4::text || ' hours')::interval + interval '45 minutes', 45, 'confirmed', $5)
     returning id`,
    [s.studioId, s.practitionerId, clientId, String(hours), randomUUID().replace(/-/g, "").repeat(2)],
  );
  return r.rows[0].id as string;
}

// Claimed first, then settled, so the status-change trigger opens the incident exactly as the provider webhook path does.
async function email(s: SeededStudio, appointmentId: string, status: string): Promise<void> {
  const r = await adminQuery(
    `insert into public.email_outbound_messages (studio_id, purpose, appointment_id, status)
     values ($1, 'appointment_confirmation', $2, 'claimed') returning id`,
    [s.studioId, appointmentId],
  );
  await adminQuery(`update public.email_outbound_messages set status = $2, provider_email_id = $3 where id = $1`, [
    r.rows[0].id,
    status,
    randomUUID(),
  ]);
}

const failingFor = async (s: SeededStudio, clientId = s.clientId): Promise<boolean> => {
  const incidents = await asUser(s.userId, (q) => q(`select * from public.owner_delivery_incidents($1)`, [s.studioId]));
  const failed = emailFailedAppointmentIds(incidents.rows);
  const appts = await adminQuery(`select id from public.appointments where studio_id = $1 and client_id = $2`, [s.studioId, clientId]);
  return appts.rows.some((row) => failed.has(row.id as string));
};

describe("the email-failing warning, against the database", () => {
  it("no email yet, or only delivered email: no warning", async () => {
    expect(await failingFor(A)).toBe(false);
    await email(A, await appointment(A), "delivered");
    expect(await failingFor(A)).toBe(false);
  });

  it("a bounced email on one of this client's appointments: warning", async () => {
    await email(A, await appointment(A), "bounced");
    expect(await failingFor(A)).toBe(true);
  });

  it("once the owner's incident is resolved, the warning goes", async () => {
    await adminQuery(`update public.delivery_incidents set resolved_at = now(), resolution = 'fixed' where studio_id = $1 and channel = 'email' and resolved_at is null`, [A.studioId]);
    expect(await failingFor(A)).toBe(false);
  });

  it("another client's or another studio's failed email never warns about this client", async () => {
    const other = await adminQuery(`insert into public.clients (id, studio_id, name) values (gen_random_uuid(), $1, 'Other client') returning id`, [B.studioId]);
    const otherId = other.rows[0].id as string;
    await email(B, await appointment(B, otherId), "suppressed");
    expect(await failingFor(B, otherId)).toBe(true);
    expect(await failingFor(B)).toBe(false);
    expect(await failingFor(A, otherId)).toBe(false);
  });

  it("a non-owner cannot read the incidents at all (42501)", async () => {
    await expect(asUser(randomUUID(), (q) => q(`select * from public.owner_delivery_incidents($1)`, [B.studioId]))).rejects.toMatchObject({
      code: "42501",
    });
  });
});
