import { createHash, randomUUID } from "node:crypto";
import { Client } from "pg";
import { ledgerPhoneArgs } from "@/lib/sms/phone-hash";
import { SMS_HASH_TEST_KEY_1, SMS_HASH_TEST_KEY_2 } from "@/tests/stubs/sms-hash-test-env";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { adminQuery, closePool, resolveLocalDbUrl } from "./helpers/harness";
import { dropSynthStudio, seedStudioWideOpenAllWeek, seedSynthStudioB, type SynthStudio } from "./helpers/synth-fleet";

type Channel = "email" | "sms";
type Kind = "reminder_24h" | "reminder_2h";
type Appt = { id: string; s: string; e: string };
type Claim = { result: string; starts_at: string | null; generation: string | null; claim_token: string | null };

let B: SynthStudio;
let serviceId: string;
const owner = () => B.practitioners.find((p) => p.role === "owner")!;
const P = (i: number) => B.practitioners[i].practitionerId;
const hash64 = () => (randomUUID() + randomUUID()).replace(/-/g, "");
const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();
const START = Date.parse("2031-09-16T10:00:00Z");
const CHANNELS: Channel[] = ["email", "sms"];
const slot = (c: Channel, k: Kind) => `${c === "sms" ? "sms_" : ""}${k}`;

const destination = (channel: Channel) => channel === "sms" ? "+16045550171" : "reminders@harness.invalid";
const bindConsent = async (clientId: string) => {
  const result = await adminQuery(
    `select public.record_sms_consent($1,$2,$3,array['appointment_reminders']::public.sms_consent_purpose[],
      'Synthetic personal agreement to reminder texts','appointment_sms_consent_v4','practitioner_requested') as n`,
    [B.studioId, clientId, destination("sms")],
  );
  expect(result.rows).toEqual([{ n: 1 }]);
};

beforeEach(async () => {
  B = await seedSynthStudioB();
  await adminQuery(
    `update public.studios set practitioner_capacity_enabled = true, practitioner_capacity_booking_enabled = true,
       timezone = 'UTC', buffer_minutes = 0, send_24h_reminders=true, send_2h_reminders=true,
       send_24h_sms_reminders=true, send_2h_sms_reminders=true where id = $1`,
    [B.studioId],
  );
  await adminQuery("update public.clients set phone='+16045550171', email='reminders@harness.invalid' where id=$1", [B.clientId]);
  await adminQuery("update public.clients set sms_consent_at=now(), sms_consent_source='practitioner' where id=$1", [B.clientId]);
  await bindConsent(B.clientId);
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

async function seedAppt(startMs = START): Promise<Appt> {
  const r = await adminQuery(
    `insert into public.appointments
       (id, studio_id, practitioner_id, client_id, service_id, starts_at, ends_at, duration_minutes, status, cancellation_token_hash)
     values (gen_random_uuid(),$1,$2,$3,$4,$5::timestamptz,$6::timestamptz,30,'confirmed',$7)
     returning id, starts_at::text s, ends_at::text e`,
    [B.studioId, P(1), B.clientId, serviceId, iso(startMs), iso(startMs + 30 * 60_000), hash64()],
  );
  return { id: r.rows[0].id as string, s: r.rows[0].s as string, e: r.rows[0].e as string };
}

const current = async (id: string): Promise<Appt> => {
  const r = await adminQuery(`select starts_at::text s, ends_at::text e from public.appointments where id=$1`, [id]);
  return { id, s: r.rows[0].s as string, e: r.rows[0].e as string };
};

async function move(id: string, newStartMs: number, target: string | null = null, q: Client | null = null) {
  const a = await current(id);
  const sql = `select result from public.move_or_reassign_appointment($1,$2,$3,$4,$5::timestamptz,$6::timestamptz,$7::timestamptz)`;
  const args = [id, B.studioId, owner().practitionerId, target, a.s, a.e, iso(newStartMs)];
  const r = q ? await q.query(sql, args) : await adminQuery(sql, args);
  return r.rows[0].result as string;
}

const win = (startMs: number) => [iso(startMs - HOUR), iso(startMs + HOUR)];

async function claim(id: string, c: Channel, k: Kind, startMs: number, q: Client | null = null): Promise<Claim> {
  const sql = `select result, starts_at::text, generation::text, claim_token::text
                 from public.claim_appointment_reminder_v2($1,$2,$3,$4::timestamptz,$5::timestamptz)`;
  const args = [id, c, k, ...win(startMs)];
  const r = q ? await q.query(sql, args) : await adminQuery(sql, args);
  return r.rows[0] as Claim;
}

async function isCurrent(id: string, c: Channel, k: Kind, cl: Claim, q: Client | null = null): Promise<boolean> {
  const sql = `select public.appointment_reminder_claim_is_current($1,$2,$3,$4::bigint,$5::timestamptz,$6::timestamptz) ok`;
  const args = [id, c, k, cl.generation, cl.claim_token, cl.starts_at];
  const r = q ? await q.query(sql, args) : await adminQuery(sql, args);
  return r.rows[0].ok as boolean;
}

async function record(id: string, c: Channel, k: Kind, cl: Claim, ok: boolean, q: Client | null = null, handoff = false, uncertain = false): Promise<string> {
  const sql = `select public.record_appointment_reminder_v2($1,$2,$3,$4::bigint,$5::timestamptz,$6::timestamptz,$7,$8,$9) r`;
  const args = [id, c, k, cl.generation, cl.claim_token, cl.starts_at, ok, uncertain, handoff];
  const r = q ? await q.query(sql, args) : await adminQuery(sql, args);
  return r.rows[0].r as string;
}

const row = async (id: string) =>
  (await adminQuery(
    `select reminder_generation::int gen, reminder_24h_sent_at, reminder_2h_sent_at, sms_reminder_24h_sent_at, sms_reminder_2h_sent_at,
            reminder_24h_claimed_at, reminder_2h_claimed_at, sms_reminder_24h_claimed_at, sms_reminder_2h_claimed_at,
            reminder_24h_send_attempts, sms_reminder_24h_send_attempts,
            reminder_2h_send_attempts, sms_reminder_2h_send_attempts
       from public.appointments where id=$1`,
    [id],
  )).rows[0];

const history = async (id: string) =>
  (await adminQuery(
    `select channel, kind, starts_at::text s, generation::int g from public.appointment_reminder_deliveries
      where appointment_id=$1 and delivered_at is not null order by delivered_at, channel, kind`,
    [id],
  )).rows as { channel: string; kind: string; s: string; g: number }[];

async function clients(n: number): Promise<Client[]> {
  const cs = Array.from({ length: n }, () => new Client({ connectionString: resolveLocalDbUrl() }));
  await Promise.all(cs.map((c) => c.connect()));
  return cs;
}
const closeAll = (cs: Client[]) => Promise.all(cs.map((c) => c.end().catch(() => undefined)));

async function handoff(id: string, c: Channel, k: Kind, cl: Claim, q: Client | null = null, recipient = destination(c)) {
  const digest = (value: string) => createHash("sha256").update(id + "\n" + value).digest("hex");
  const args: unknown[] = [id, c, k, cl.generation, cl.claim_token, cl.starts_at, B.studioId, B.clientId, digest(recipient)];
  let sms = "";
  if (c === "sms") {
    const ring = ledgerPhoneArgs(destination("sms"), {
      SMS_PHONE_HASH_KEYS: JSON.stringify({ k1: SMS_HASH_TEST_KEY_1, k2: SMS_HASH_TEST_KEY_2 }),
      SMS_PHONE_HASH_ACTIVE_KEY: "k2",
    });
    if (!ring.ok) throw new Error("Missing synthetic keyring");
    const sender = digest("+16045550170");
    args.push(sender, sender, JSON.stringify(ring.args.p_phone_hashes), ring.args.p_key_ids);
    sms = ",$10,$11,$12::jsonb,$13::text[]";
  }
  const sql = `select public.begin_appointment_reminder_handoff($1,$2,$3,$4,$5,$6,$7,$8,$9,'UTC',false${sms}) as ok`;
  const r = q ? await q.query(sql, args) : await adminQuery(sql, args);
  return r.rows[0].ok as boolean;
}

async function legacyClaim(id: string, channel: Channel, kind: Kind) {
  const fn = channel === "sms" ? "claim_sms_send" : "claim_email_send";
  return (await adminQuery(`select public.${fn}($1,$2) ok`, [id, kind])).rows[0].ok as boolean;
}

async function evidence(id: string, channel: Channel, kind: Kind) {
  return (await adminQuery(
    `select state, delivered_at is not null as stamped from public.appointment_reminder_deliveries
     where appointment_id=$1 and channel=$2 and kind=$3 order by starts_at`, [id, channel, kind],
  )).rows;
}

async function workerTurn(q: Client, id: string, c: Channel, k: Kind, startMs: number): Promise<string | null> {
  const cl = await claim(id, c, k, startMs, q);
  if (cl.result !== "claimed") return null;
  if (!(await isCurrent(id, c, k, cl, q))) {
    await record(id, c, k, cl, false, q);
    return null;
  }
  if (!await handoff(id, c, k, cl, q)) {
    await record(id, c, k, cl, false, q);
    return null;
  }
  await record(id, c, k, cl, true, q, true);
  return cl.starts_at;
}

describe.each(CHANNELS)("SMS-03 reminder generation (%s)", (channel) => {
  const k: Kind = "reminder_24h";
  const sentCol = `${slot(channel, k)}_sent_at`;
  const claimedCol = `${slot(channel, k)}_claimed_at`;

  it("a lost acknowledgement remains pending after lease expiry, an application rollback and a return to the same start", async () => {
    const a = await seedAppt();
    const cl = await claim(a.id, channel, k, START);
    expect(await handoff(a.id, channel, k, cl)).toBe(true);
    expect(await handoff(a.id, channel, k, cl)).toBe(false);
    expect(await record(a.id, channel, k, cl, false)).toBe("stale");
    await adminQuery(`update public.appointments set ${claimedCol}=now()-interval '10 minutes' where id=$1`, [a.id]);
    expect(await legacyClaim(a.id, channel, k)).toBe(false);
    expect((await claim(a.id, channel, k, START)).result).toBe("not_claimed");
    expect(await move(a.id, START + 72 * HOUR)).toBe("moved");
    const moved = await claim(a.id, channel, k, START + 72 * HOUR);
    expect(await handoff(a.id, channel, k, moved)).toBe(true);
    expect(await record(a.id, channel, k, moved, true, null, true)).toBe("recorded");
    expect(await move(a.id, START)).toBe("moved");
    expect((await claim(a.id, channel, k, START)).result).toBe("not_claimed");
    expect(await legacyClaim(a.id, channel, k)).toBe(false);
    expect(await evidence(a.id, channel, k)).toEqual([{ state: "pending", stamped: false }, { state: "accepted", stamped: true }]);
    expect((await row(a.id))[sentCol]).toBeNull();
  });

  it("legacy workers cannot replay an unresolved delivery and stale settlement never stamps the moved start", async () => {
    const a = await seedAppt();
    expect(await legacyClaim(a.id, channel, k)).toBe(true);
    expect(await evidence(a.id, channel, k)).toEqual([{ state: "legacy_pending", stamped: false }]);
    expect(await move(a.id, START + 72 * HOUR)).toBe("moved");
    const fn = channel === "sms" ? "record_sms_result" : "record_email_result";
    await adminQuery(`select public.${fn}($1,$2,true)`, [a.id, k]);
    expect((await row(a.id))[sentCol]).toBeNull();
    expect(await move(a.id, START)).toBe("moved");
    expect(await legacyClaim(a.id, channel, k)).toBe(false);
    expect((await claim(a.id, channel, k, START)).result).toBe("not_claimed");
    expect(await evidence(a.id, channel, k)).toEqual([{ state: "legacy_hold", stamped: true }]);
  });

  it.each(["reminder_24h", "reminder_2h"] as const)(
    "restores the %s attempt budget on A to B to A, including old-worker refusals to reclaim", async (kind) => {
      const a = await seedAppt();
      const attempts = slot(channel, kind) + "_send_attempts";
      const other = START + 72 * HOUR;
      const refuse = async (start: number) => {
        const cl = await claim(a.id, channel, kind, start);
        expect(cl.result).toBe("claimed");
        expect(await handoff(a.id, channel, kind, cl)).toBe(true);
        expect(await record(a.id, channel, kind, cl, false, null, true)).toBe("recorded");
      };
      await refuse(START);
      expect(await move(a.id, other)).toBe("moved");
      expect((await row(a.id))[attempts]).toBe(0);
      await refuse(other);
      expect(await move(a.id, START)).toBe("moved");
      expect((await row(a.id))[attempts]).toBe(1);
      await refuse(START);
      await refuse(START);
      expect(await move(a.id, other)).toBe("moved");
      expect((await row(a.id))[attempts]).toBe(1);
      expect(await move(a.id, START)).toBe("moved");
      expect((await row(a.id))[attempts]).toBe(3);
      expect(await legacyClaim(a.id, channel, kind)).toBe(false);
      expect((await claim(a.id, channel, kind, START)).result).toBe("not_claimed");
      expect(await history(a.id)).toHaveLength(0);
      expect((await adminQuery(
        "select attempts from public.appointment_reminder_deliveries where appointment_id=$1 and channel=$2 and kind=$3 order by starts_at",
        [a.id, channel, kind],
      )).rows).toEqual([{ attempts: 3 }, { attempts: 1 }]);
    },
  );

  it("only a proved refusal allows a retry, and an ambiguous result stays terminal", async () => {
    const a = await seedAppt();
    const cl = await claim(a.id, channel, k, START);
    expect(await handoff(a.id, channel, k, cl)).toBe(true);
    expect(await record(a.id, channel, k, cl, false, null, true)).toBe("recorded");
    const retry = await claim(a.id, channel, k, START);
    expect(retry.result).toBe("claimed");
    expect(await handoff(a.id, channel, k, retry)).toBe(true);
    expect(await record(a.id, channel, k, cl, false, null, true)).toBe("stale");
    expect(await record(a.id, channel, k, retry, channel === "sms", null, true, true)).toBe("recorded");
    expect(await evidence(a.id, channel, k)).toEqual([{ state: "unknown", stamped: channel === "sms" }]);
    expect(await legacyClaim(a.id, channel, k)).toBe(false);
    expect((await claim(a.id, channel, k, START)).result).toBe("not_claimed");
    expect((await claim(a.id, channel, "reminder_2h", START)).result).toBe("claimed");
    expect((await claim(a.id, channel === "sms" ? "email" : "sms", k, START)).result).toBe("claimed");
  });

  it("checks the live recipient, preference and start again before handoff", async () => {
    const a = await seedAppt();
    const cl = await claim(a.id, channel, k, START);
    expect(await handoff(a.id, channel, k, cl, null, "wrong target")).toBe(false);
    await adminQuery("insert into public.client_reminder_preferences(studio_id,client_id,reminder,enabled) values($1,$2,$3,false)",
      [B.studioId,B.clientId,channel + "_24h"]);
    expect(await handoff(a.id, channel, k, cl)).toBe(false);
    await adminQuery("update public.client_reminder_preferences set enabled=true where studio_id=$1 and client_id=$2", [B.studioId,B.clientId]);
    expect(await move(a.id, START + 72 * HOUR)).toBe("moved");
    expect(await handoff(a.id, channel, k, cl)).toBe(false);
    expect(await record(a.id, channel, k, cl, false)).toBe("stale");
    expect(await evidence(a.id, channel, k)).toEqual([{ state: "released", stamped: false }]);
  });

  it("a delivered reminder is kept in the history and the slot is stamped", async () => {
    const a = await seedAppt();
    const cl = await claim(a.id, channel, k, START);
    expect(cl.result).toBe("claimed");
    expect(cl.generation).toBe("0");
    expect(await isCurrent(a.id, channel, k, cl)).toBe(true);
    expect(await record(a.id, channel, k, cl, true)).toBe("recorded");
    const r = await row(a.id);
    expect(r[sentCol]).not.toBeNull();
    expect(r[claimedCol]).toBeNull();
    expect(await history(a.id)).toEqual([{ channel, kind: k, s: a.s, g: 0 }]);
    expect((await claim(a.id, channel, k, START)).result).toBe("not_claimed");
  });

  it("after a move, the new time can be reminded and the old delivery stays in the history", async () => {
    const a = await seedAppt();
    const cl = await claim(a.id, channel, k, START);
    await record(a.id, channel, k, cl, true);
    const newStart = START + 72 * HOUR;
    expect(await move(a.id, newStart)).toBe("moved");
    const r = await row(a.id);
    expect(r.gen).toBe(1);
    expect(r[sentCol]).toBeNull();
    const cl2 = await claim(a.id, channel, k, newStart);
    expect(cl2.result).toBe("claimed");
    expect(cl2.generation).toBe("1");
    expect(await record(a.id, channel, k, cl2, true)).toBe("recorded");
    const h = await history(a.id);
    expect(h.map((x) => x.g)).toEqual([0, 1]);
    expect(h[0].s).toBe(a.s);
    expect(new Set(h.map((x) => x.s)).size).toBe(2);
  });

  it("a send claimed for the old time that settles after the move stamps nothing on the new time", async () => {
    const a = await seedAppt();
    const cl = await claim(a.id, channel, k, START);
    const newStart = START + 72 * HOUR;
    expect(await move(a.id, newStart)).toBe("moved");
    expect(await isCurrent(a.id, channel, k, cl)).toBe(false);
    expect(await record(a.id, channel, k, cl, true)).toBe("stale");
    const r = await row(a.id);
    expect(r[sentCol]).toBeNull();
    expect(r[claimedCol]).toBeNull();
    expect(await history(a.id)).toEqual([{ channel, kind: k, s: a.s, g: 0 }]);
    expect((await claim(a.id, channel, k, newStart)).result).toBe("claimed");
  });

  it("while the old claim is in flight, a second worker cannot claim the moved slot", async () => {
    const a = await seedAppt();
    const cl = await claim(a.id, channel, k, START);
    const newStart = START + 72 * HOUR;
    await move(a.id, newStart);
    expect((await claim(a.id, channel, k, newStart)).result).toBe("not_claimed");
    await record(a.id, channel, k, cl, false);
    expect((await claim(a.id, channel, k, newStart)).result).toBe("claimed");
  });

  it("moving away and back to a time that was already reminded does not remind it again", async () => {
    const a = await seedAppt();
    await record(a.id, channel, k, await claim(a.id, channel, k, START), true);
    await move(a.id, START + 72 * HOUR);
    expect(await move(a.id, START)).toBe("moved");
    const r = await row(a.id);
    expect(r.gen).toBe(2);
    expect(r[sentCol]).not.toBeNull();
    expect((await claim(a.id, channel, k, START)).result).toBe("not_claimed");
    expect(await history(a.id)).toHaveLength(1);
  });

  it("an empty slot for a start time the history already reminded is restamped and refused", async () => {
    const a = await seedAppt();
    await record(a.id, channel, k, await claim(a.id, channel, k, START), true);
    await adminQuery(`update public.appointments set ${sentCol} = null where id=$1`, [a.id]);
    expect((await claim(a.id, channel, k, START)).result).toBe("already_delivered");
    expect((await row(a.id))[sentCol]).not.toBeNull();
    expect(await history(a.id)).toHaveLength(1);
  });

  it("a reassignment at the same time keeps the generation, the sent stamp and the history", async () => {
    const a = await seedAppt();
    await record(a.id, channel, k, await claim(a.id, channel, k, START), true);
    const before = await row(a.id);
    expect(await move(a.id, START, P(2))).toBe("reassigned");
    const after = await row(a.id);
    expect(after.gen).toBe(0);
    expect(after[sentCol]).toEqual(before[sentCol]);
    expect((await claim(a.id, channel, k, START)).result).toBe("not_claimed");
  });

  it("a move to the same time is no change and keeps the generation", async () => {
    const a = await seedAppt();
    expect(await move(a.id, START)).toBe("no_change");
    expect((await row(a.id)).gen).toBe(0);
  });

  it("an edit that does not touch the start time keeps the generation", async () => {
    const a = await seedAppt();
    await adminQuery(`update public.appointments set notes = 'qa note' where id=$1`, [a.id]).catch(() =>
      adminQuery(`update public.appointments set updated_at = now() where id=$1`, [a.id]),
    );
    expect((await row(a.id)).gen).toBe(0);
  });

  it("a cancellation stops the claim, and a claim in flight is no longer current", async () => {
    const a = await seedAppt();
    const cl = await claim(a.id, channel, k, START);
    await adminQuery(`update public.appointments set status='cancelled', cancelled_at=now(), cancellation_reason='qa' where id=$1`, [a.id]);
    expect(await isCurrent(a.id, channel, k, cl)).toBe(false);
    expect((await claim(a.id, channel, k, START)).result).toBe("not_confirmed");
  });

  it("the old window no longer matches after a move, so no reminder goes out for the obsolete time", async () => {
    const a = await seedAppt();
    await move(a.id, START + 72 * HOUR);
    expect((await claim(a.id, channel, k, START)).result).toBe("outside_window");
  });

  it("a move to a time already inside the 2h range does not make the 24h reminder due", async () => {
    const a = await seedAppt();
    await record(a.id, channel, k, await claim(a.id, channel, k, START), true);
    const newStart = START + 3 * HOUR;
    await move(a.id, newStart);
    const dueAt24h = [iso(newStart - 3 * HOUR + 23 * HOUR), iso(newStart - 3 * HOUR + 25 * HOUR)];
    const r = await adminQuery(
      `select result from public.claim_appointment_reminder_v2($1,$2,'reminder_24h',$3::timestamptz,$4::timestamptz)`,
      [a.id, channel, ...dueAt24h],
    );
    expect(r.rows[0].result).toBe("outside_window");
  });

  it("a failed send for the current time releases the claim and keeps the slot open", async () => {
    const a = await seedAppt();
    const cl = await claim(a.id, channel, k, START);
    expect(await record(a.id, channel, k, cl, false)).toBe("recorded");
    const r = await row(a.id);
    expect(r[sentCol]).toBeNull();
    expect(r[claimedCol]).toBeNull();
    expect(await history(a.id)).toEqual([]);
    expect(await evidence(a.id, channel, k)).toEqual([{ state: "released", stamped: false }]);
    expect((await claim(a.id, channel, k, START)).result).toBe("claimed");
  });

  it("a stale record does not release a newer worker's claim", async () => {
    const a = await seedAppt();
    const old = await claim(a.id, channel, k, START);
    await adminQuery(`update public.appointments set ${claimedCol} = now() - interval '10 minutes' where id=$1`, [a.id]);
    const stolen = await claim(a.id, channel, k, START);
    expect(stolen.result).toBe("claimed");
    expect(await isCurrent(a.id, channel, k, old)).toBe(false);
    await move(a.id, START + 72 * HOUR);
    expect(await record(a.id, channel, k, old, true)).toBe("stale");
    expect((await row(a.id))[claimedCol]).not.toBeNull();
  });

  it("CONCURRENT: eight workers racing for one slot produce exactly one claim and one delivery", async () => {
    const a = await seedAppt();
    const cs = await clients(8);
    try {
      const sent = await Promise.all(cs.map((q) => workerTurn(q, a.id, channel, k, START)));
      expect(sent.filter((s) => s !== null)).toHaveLength(1);
      expect(await history(a.id)).toHaveLength(1);
    } finally {
      await closeAll(cs);
    }
  });

  it("CONCURRENT: a move that holds the row lock makes a waiting claim for the old window miss", async () => {
    const a = await seedAppt();
    const [mover, worker] = await clients(2);
    try {
      await mover.query("begin");
      expect(await move(a.id, START + 72 * HOUR, null, mover)).toBe("moved");
      const pending = claim(a.id, channel, k, START, worker);
      await new Promise((r) => setTimeout(r, 200));
      await mover.query("commit");
      expect((await pending).result).toBe("outside_window");
    } finally {
      await closeAll([mover, worker]);
    }
  });

  it("CONCURRENT: a record waiting behind a move becomes stale and stamps nothing", async () => {
    const a = await seedAppt();
    const cl = await claim(a.id, channel, k, START);
    const [mover, worker] = await clients(2);
    try {
      await mover.query("begin");
      await move(a.id, START + 72 * HOUR, null, mover);
      const pending = record(a.id, channel, k, cl, true, worker);
      await new Promise((r) => setTimeout(r, 200));
      await mover.query("commit");
      expect(await pending).toBe("stale");
      expect((await row(a.id))[sentCol]).toBeNull();
    } finally {
      await closeAll([mover, worker]);
    }
  });

  it("CONCURRENT: workers and moves interleaved over several rounds never send twice for one start time", async () => {
    const a = await seedAppt();
    const cs = await clients(6);
    const sentFor: string[] = [];
    try {
      const starts = [START, START + 72 * HOUR, START + 96 * HOUR, START, START + 120 * HOUR];
      for (let i = 0; i < starts.length; i += 1) {
        const target = starts[i];
        const next = starts[i + 1];
        const turns = cs.slice(1).map((q) => workerTurn(q, a.id, channel, k, target));
        const mover = next === undefined ? Promise.resolve("none") : move(a.id, next, null, cs[0]);
        const [results, moved] = await Promise.all([Promise.all(turns), mover]);
        expect(moved).toBe(next === undefined ? "none" : "moved");
        for (const s of results) if (s) sentFor.push(s);
        expect((await row(a.id))[claimedCol]).toBeNull();
      }
      // A move may beat every worker. Revisit each start at rest with the same competing workers.
      const uniqueStarts = [...new Set(starts)];
      for (const target of uniqueStarts) {
        expect(await move(a.id, target, null, cs[0])).toBe("moved");
        const results = await Promise.all(cs.slice(1).map((q) => workerTurn(q, a.id, channel, k, target)));
        for (const s of results) if (s) sentFor.push(s);
        expect((await row(a.id))[claimedCol]).toBeNull();
        expect((await row(a.id))[sentCol]).not.toBeNull();
        expect(sentFor.filter((s) => Date.parse(s) === target)).toHaveLength(1);
      }
      expect(sentFor).toHaveLength(uniqueStarts.length);
      expect(sentFor.length).toBeGreaterThanOrEqual(2);
      expect(new Set(sentFor).size).toBe(sentFor.length);
      const h = await history(a.id);
      expect(new Set(h.map((x) => x.s)).size).toBe(h.length);
      expect(h.map((x) => x.s).sort()).toEqual([...sentFor].sort());
    } finally {
      await closeAll(cs);
    }
  });
});

describe("SMS-03 channel and interval isolation", () => {
  it("retires the original client's permission on A to B to A while handoff waits, even with a consenting household member", async () => {
    const a = await seedAppt();
    const cl = await claim(a.id, "sms", "reminder_2h", START);
    expect(cl.result).toBe("claimed");
    const other = randomUUID();
    await adminQuery(
      `insert into public.clients(id,studio_id,name,phone,sms_consent_at,sms_consent_source)
       values ($1,$2,'Synthetic second client',$3,now(),'public_booking')`,
      [other, B.studioId, destination("sms")],
    );
    await bindConsent(other);
    const versions = async () => (await adminQuery(
      `select public.sms_client_consent_version($1,$2,'appointment_reminders',null,$3) as appointment,
              public.sms_client_consent_version($1,$2,'appointment_reminders',$4,null) as other`,
      [B.studioId, destination("sms"), a.id, other],
    )).rows[0];
    const v4 = "appointment_sms_consent_v4";
    expect(await versions()).toEqual({ appointment: v4, other: v4 });
    const [editor, worker] = await clients(2);
    try {
      await worker.query("set lock_timeout='8s'");
      const pid = (await worker.query("select pg_backend_pid() as pid")).rows[0].pid;
      await editor.query("begin");
      await editor.query("select pg_advisory_xact_lock(hashtextextended('sms_keyword:' || $1::text,0))", [destination("sms")]);
      const pending = handoff(a.id, "sms", "reminder_2h", cl, worker);
      try {
        let waiting = false;
        for (let i = 0; i < 150; i++) {
          const r = await editor.query("select pg_backend_pid()=any(pg_blocking_pids($1)) as waiting", [pid]);
          if (r.rows[0].waiting) {
            waiting = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        expect(waiting).toBe(true);
        await editor.query("update public.clients set phone='+16045550172' where id=$1", [B.clientId]);
        await editor.query("update public.clients set phone=$2 where id=$1", [B.clientId, destination("sms")]);
        await editor.query("commit");
      } catch (error) {
        await editor.query("rollback");
        throw error;
      } finally {
        expect(await pending).toBe(false);
      }
    } finally {
      await closeAll([editor, worker]);
    }
    expect(await versions()).toEqual({ appointment: "", other: v4 });
    expect(await evidence(a.id, "sms", "reminder_2h")).toEqual([{ state: "prepared", stamped: false }]);
    expect(await handoff(a.id, "sms", "reminder_2h", cl)).toBe(false);
    await bindConsent(B.clientId);
    expect(await handoff(a.id, "sms", "reminder_2h", cl)).toBe(true);
    expect(await handoff(a.id, "sms", "reminder_2h", cl)).toBe(false);
  });

  it("email and SMS keep separate history, and the 2h reminder is separate from the 24h reminder", async () => {
    const a = await seedAppt();
    await record(a.id, "email", "reminder_24h", await claim(a.id, "email", "reminder_24h", START), true);
    expect((await claim(a.id, "sms", "reminder_24h", START)).result).toBe("claimed");
    expect((await claim(a.id, "email", "reminder_2h", START)).result).toBe("claimed");
  });

  it("a move re-arms every reminder slot and gives each a fresh attempt budget", async () => {
    const a = await seedAppt();
    await adminQuery(
      `update public.appointments set reminder_24h_send_attempts=3, sms_reminder_24h_send_attempts=3 where id=$1`,
      [a.id],
    );
    await move(a.id, START + 72 * HOUR);
    const r = await row(a.id);
    expect(r.reminder_24h_send_attempts).toBe(0);
    expect(r.sms_reminder_24h_send_attempts).toBe(0);
  });

  it("invalid input is refused without touching the row", async () => {
    const a = await seedAppt();
    const r = await adminQuery(
      `select result from public.claim_appointment_reminder_v2($1,'fax','reminder_24h',$2::timestamptz,$3::timestamptz)`,
      [a.id, ...win(START)],
    );
    expect(r.rows[0].result).toBe("invalid_input");
    expect((await claim(randomUUID(), "sms", "reminder_24h", START)).result).toBe("not_found");

    const claimed = await claim(a.id, "sms", "reminder_24h", START);
    expect(claimed.result).toBe("claimed");
    expect(await record(a.id, "sms", "reminder_24h", { ...claimed, claim_token: null }, true)).toBe("invalid_input");
    expect(await history(a.id)).toEqual([]);
    expect(await isCurrent(a.id, "sms", "reminder_24h", claimed)).toBe(true);
  });

  it("the v2 functions and the history table are closed to anon and authenticated", async () => {
    const r = await adminQuery(
      `select p.proname, has_function_privilege('authenticated', p.oid, 'execute') auth, has_function_privilege('anon', p.oid, 'execute') anon
         from pg_proc p join pg_namespace n on n.oid=p.pronamespace
        where n.nspname='public' and p.proname in
          ('claim_appointment_reminder_v2','appointment_reminder_claim_is_current','record_appointment_reminder_v2','rearm_appointment_reminders','begin_appointment_reminder_handoff','guard_timed_reminder_claim')`,
    );
    const t = await adminQuery(
      `select c.relrowsecurity rls,
              (select count(*)::int from pg_policies p where p.schemaname='public' and p.tablename='appointment_reminder_deliveries') policies,
              has_table_privilege('authenticated', c.oid, 'select,insert,update,delete') auth,
              has_table_privilege('anon', c.oid, 'select,insert,update,delete') anon
         from pg_class c where c.oid = 'public.appointment_reminder_deliveries'::regclass`,
    );
    expect(t.rows[0]).toEqual({ rls: true, policies: 0, auth: false, anon: false });
    expect(r.rows).toHaveLength(7);
    expect(r.rows.filter((p) => p.proname === "begin_appointment_reminder_handoff")).toHaveLength(2);
    for (const x of r.rows) {
      expect(x.auth).toBe(false);
      expect(x.anon).toBe(false);
    }
  });
});
