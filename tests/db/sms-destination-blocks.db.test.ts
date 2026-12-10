// 0449 — SMS destination blocks (HON-214), against a real database.
//
// What these cases pin:
//   * a block is written only for a ledger row that already records Twilio 30034 as undelivered or failed;
//   * the destination comes from the row's own subject (the appointment's client, or the waitlist entry);
//   * a block is scoped to studio, sender and destination, and any spelling of the same number is the same destination;
//   * no phone number is stored, and no consent or opt-out field changes;
//   * only service_role may run the commands, and no API role can touch the table.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, asRole, closePool, seedStudio, type SeededStudio } from "./helpers/harness";

const q = async <T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> =>
  (await adminQuery(text, params)).rows as T[];

const sid = () => `SM${randomUUID().replace(/-/g, "")}`;
const hash64 = () => (randomUUID() + randomUUID()).replace(/-/g, "");

const SENDER = "+15550001111";
const OTHER_SENDER = `MG${"b".repeat(32)}`;
const US = "+15555550123";
const CA = "+16045550199";

let A: SeededStudio;
let B: SeededStudio;

beforeAll(async () => {
  A = await seedStudio("sms-block-a");
  B = await seedStudio("sms-block-b");
});
afterAll(async () => {
  await closePool();
});

let slot = 0;
async function seedAppointment(s: SeededStudio, phone: string): Promise<string> {
  await q(`update public.clients set phone = $2 where id = $1`, [s.clientId, phone]);
  const hoursOut = 30 + slot++ * 2;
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

async function sentAppointmentText(s: SeededStudio, phone: string): Promise<{ messageId: string; sid: string }> {
  const appt = await seedAppointment(s, phone);
  const [row] = await q<{ id: string }>(`select public.begin_appointment_sms_message($1,$2,'appointment_reminder_24h') as id`, [
    s.studioId,
    appt,
  ]);
  const messageSid = sid();
  await q(`select public.settle_sms_message($1,'accepted',$2,null,null)`, [row!.id, messageSid]);
  return { messageId: row!.id, sid: messageSid };
}

async function report(messageId: string, messageSid: string, status: string, code: number | null) {
  await q(`select * from public.record_sms_delivery_status($1,$2,$3,$4)`, [messageId, messageSid, status, code]);
}

const block = async (messageId: string, sender = SENDER) =>
  (await q<{ r: string }>(`select public.record_sms_destination_block($1,$2) as r`, [messageId, sender]))[0]!.r;

const blocked = async (s: SeededStudio, destination: string, sender = SENDER) =>
  (await q<{ b: boolean }>(`select public.sms_destination_blocked($1,$2,$3) as b`, [s.studioId, sender, destination]))[0]!.b;

describe("a 30034 blocks that destination for that studio and sender", () => {
  it("blocks after 30034 undelivered; every spelling of the number reads as blocked", async () => {
    const t = await sentAppointmentText(A, US);
    await report(t.messageId, t.sid, "undelivered", 30034);
    expect(await block(t.messageId)).toBe("blocked");
    expect(await blocked(A, US)).toBe(true);
    expect(await blocked(A, "(555) 555-0123")).toBe(true);
    expect(await blocked(A, "1 555 555 0123")).toBe(true);
  });

  it("is scoped: a Canadian destination, another sender and another studio are not blocked", async () => {
    expect(await blocked(A, CA)).toBe(false);
    expect(await blocked(A, US, OTHER_SENDER)).toBe(false);
    expect(await blocked(B, US)).toBe(false);
  });

  it("is idempotent: a retried callback adds no occurrence; a second 30034 adds one", async () => {
    const t = await sentAppointmentText(A, US);
    await report(t.messageId, t.sid, "undelivered", 30034);
    const before = await q<{ occurrences: number }>(
      `select occurrences from public.sms_destination_blocks where studio_id = $1 and sender_key = $2`,
      [A.studioId, SENDER],
    );
    expect(await block(t.messageId)).toBe("blocked");
    expect(await block(t.messageId)).toBe("blocked");
    const after = await q<{ occurrences: number; n: number }>(
      `select occurrences, count(*) over () as n from public.sms_destination_blocks where studio_id = $1 and sender_key = $2`,
      [A.studioId, SENDER],
    );
    expect(after).toHaveLength(1);
    expect(after[0]!.occurrences).toBe(before[0]!.occurrences + 1);
  });

  it("refuses rows that are not a 30034 failure", async () => {
    const other = await sentAppointmentText(B, US);
    await report(other.messageId, other.sid, "undelivered", 30003);
    expect(await block(other.messageId)).toBe("not_blocking");
    const ok = await sentAppointmentText(B, US);
    await report(ok.messageId, ok.sid, "delivered", null);
    expect(await block(ok.messageId)).toBe("not_blocking");
    const pending = await sentAppointmentText(B, US);
    expect(await block(pending.messageId)).toBe("not_blocking");
    expect(await blocked(B, US)).toBe(false);
    expect(await block(randomUUID())).toBe("unknown_message");
    expect(await block(other.messageId, "not-a-sender")).toBe("invalid_input");
  });

  it("a waitlist join acknowledgement blocks the entry's own number", async () => {
    const entryId = randomUUID();
    await q(
      `insert into public.new_client_waitlist_entries
         (id, studio_id, name, email, phone, status, source, joined_at, joined_at_provenance)
       values ($1, $2, 'Prospect', $3, $4, 'waiting', 'public_booking', now(), 'form')`,
      [entryId, B.studioId, `p-${entryId.slice(0, 8)}@harness.local`, "+15555550188"],
    );
    const messageSid = sid();
    const [row] = await q<{ id: string }>(
      `insert into public.sms_outbound_messages
         (studio_id, purpose, waitlist_entry_id, status, provider_message_sid, provider_error_code, settled_at)
       values ($1, 'waitlist_join_acknowledgement', $2, 'undelivered', $3, 30034, now())
       returning id`,
      [B.studioId, entryId, messageSid],
    );
    expect(await block(row!.id)).toBe("blocked");
    expect(await blocked(B, "+15555550188")).toBe(true);
  });
});

describe("a block is not consent and holds no number", () => {
  it("stores only a digest, and leaves the client's consent and opt-out unchanged", async () => {
    const [client] = await q<{ sms_consent_at: string | null; sms_opted_out_at: string | null }>(
      `select sms_consent_at, sms_opted_out_at from public.clients where id = $1`,
      [A.clientId],
    );
    const t = await sentAppointmentText(A, US);
    await report(t.messageId, t.sid, "failed", 30034);
    expect(await block(t.messageId)).toBe("blocked");
    const rows = await q<Record<string, unknown>>(`select * from public.sms_destination_blocks where studio_id = $1`, [A.studioId]);
    const text = JSON.stringify(rows);
    expect(text).not.toContain("5555550123");
    expect(rows.every((r) => /^[0-9a-f]{64}$/.test(String(r.destination_digest)))).toBe(true);
    const [after] = await q(`select sms_consent_at, sms_opted_out_at from public.clients where id = $1`, [A.clientId]);
    expect(after).toEqual(client);
  });
});

describe("privileges", () => {
  it.each(["anon", "authenticated"] as const)("%s can run neither command and cannot read the table", async (role) => {
    for (const sql of [
      `select public.sms_destination_blocked('${A.studioId}', '${SENDER}', '${US}')`,
      `select public.record_sms_destination_block('${randomUUID()}', '${SENDER}')`,
      `select public.sms_destination_digest('${US}')`,
      `select 1 from public.sms_destination_blocks limit 1`,
    ]) {
      await expect(asRole(role, (query) => query(sql))).rejects.toMatchObject({ code: "42501" });
    }
  });

  it("service_role runs both commands but cannot read the table or the digest helper directly", async () => {
    const r = await asRole("service_role", (query) =>
      query(`select public.sms_destination_blocked($1, $2, $3) as b`, [A.studioId, SENDER, US]),
    );
    expect(r.rows[0]).toEqual({ b: true });
    for (const sql of [`select 1 from public.sms_destination_blocks limit 1`, `select public.sms_destination_digest('${US}')`]) {
      await expect(asRole("service_role", (query) => query(sql))).rejects.toMatchObject({ code: "42501" });
    }
  });
});
