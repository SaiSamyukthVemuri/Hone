// Reminders after a waitlist acceptance (independent QA, synthetic studios, no provider calls). The appointment a client
// books from a waitlist invitation is reminded exactly once per slot and only to that client; an invitation that ended
// (declined, expired, released, or replaced) books nothing, so nothing can be reminded for it.
// No waitlist flow replaces an EXISTING appointment: the waitlist is for new clients, and replace_waitlist_invitation
// reissues a live, unbooked invitation (it refuses with invitation_redeemed once one is booked). Its pin is the replace case.
// The reminder claim is the cron's: claim_appointment_reminder_v2 (0507). The recipient is read the way the cron reads it,
// appointments joined to clients (app/api/cron/appointment-reminders/route.ts).

import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, closePool, resolveLocalDbUrl, seedStudio } from "./helpers/harness";

type Fixture = { studioId: string; userId: string; serviceId: string };
type Proven = { entryId: string; email: string; token: string; cap: string };
type Claim = { result: string; starts_at: string | null; generation: string | null; claim_token: string | null };

const HOUR = 3_600_000;
const iso = (v: string | number) => new Date(v).toISOString();
const q = async <T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> => (await adminQuery(text, params)).rows as T[];
const BOOK = `select * from public.redeem_and_book_waitlist_invitation(
  $1,$2,$3,null,'Prospect',$4,$5,now(),$6,$7::timestamptz,$8,false,null,null)`;
const hash64 = () => (randomUUID() + randomUUID()).replace(/-/g, "");
const studios: string[] = [];

afterAll(async () => {
  for (const id of studios) await adminQuery(`delete from public.studios where id=$1`, [id]).catch(() => undefined);
  await closePool();
});

async function fixture(label: string): Promise<Fixture> {
  const s = await seedStudio(`rwl-${label}`);
  studios.push(s.studioId);
  const svc = await q<{ id: string }>(
    `insert into public.services (studio_id,name,default_duration_minutes,active,modality)
     values ($1,'Consultation',30,true,'consultation') returning id`,
    [s.studioId],
  );
  for (let d = 0; d < 7; d += 1) {
    await q(
      `insert into public.studio_availability_default (studio_id,day_of_week,is_open,open_time,close_time,practitioner_id)
       values ($1,$2,true,'08:00','20:00',null)`,
      [s.studioId, d],
    );
  }
  await q(`select * from public.open_new_client_waitlist_admission_round($1,$2,20)`, [s.studioId, s.userId]);
  return { studioId: s.studioId, userId: s.userId, serviceId: svc[0].id };
}

async function slots(f: Fixture, n: number): Promise<string[]> {
  for (let day = 2; day < 30; day += 1) {
    const when = new Date(Date.now() + day * 86_400_000).toISOString().slice(0, 10);
    const c = await q<{ c: string }>(`select c from public.public_booking_slot_candidates($1,$2::date,30) c`, [f.studioId, when]);
    if (c.length >= n) return c.slice(0, n).map((r) => r.c);
  }
  throw new Error("no legal slots");
}

async function prove(token: string): Promise<string> {
  const b = await q(`select * from public.begin_waitlist_invitation_proof($1,20)`, [token]);
  const c = await q(`select * from public.complete_waitlist_invitation_proof($1,$2)`, [token, b[0].raw_challenge]);
  return c[0].raw_capability as string;
}

async function provenEntry(f: Fixture, label: string): Promise<Proven> {
  const email = `rwl-${label}-${f.studioId.slice(0, 8)}@example.com`;
  const e = await q<{ entry_id: string; result: string }>(`select * from public.create_practitioner_waitlist_entry($1,$2,'Prospect',$3,null,null)`, [f.studioId, f.userId, email]);
  expect(e[0].result).toBe("created");
  const from = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  const to = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
  const a = await q<{ result: string; raw_token: string }>(`select * from public.admit_new_client_waitlist_entry($1,$2,$3,$4,$5,$6,null,72,1000)`, [
    f.studioId, f.userId, e[0].entry_id, f.serviceId, from, to,
  ]);
  expect(a[0].result).toBe("admitted");
  return { entryId: e[0].entry_id, email, token: a[0].raw_token, cap: await prove(a[0].raw_token) };
}

type Booking = { result: string; appointment_id: string | null; client_id: string | null };
function assertBooked(value: Booking): asserts value is Booking & { appointment_id: string; client_id: string } {
  expect(value.result).toBe("created_and_converted");
  expect(value.appointment_id).toEqual(expect.any(String));
  expect(value.client_id).toEqual(expect.any(String));
}

const book = (f: Fixture, p: Pick<Proven, "token" | "cap" | "email">, phone: string, slot: string) =>
  q<Booking>(BOOK, [p.token, p.cap, f.studioId, p.email, phone, f.serviceId, slot, hash64()]).then((r) => r[0]);

const apptCount = (studioId: string) =>
  q<{ n: number }>(`select count(*)::int n from public.appointments where studio_id=$1`, [studioId]).then((r) => r[0].n);

/** The recipient as the SMS reminder pass reads it: the appointment joined to its client. */
const recipient = (apptId: string) =>
  q<{ starts_at: string; phone: string }>(
    `select a.studio_id, a.status, a.starts_at, c.id client_id, c.phone, c.email
       from public.appointments a join public.clients c on c.id = a.client_id where a.id=$1`,
    [apptId],
  ).then((r) => r[0]);

async function claim(id: string, startsAt: string, db: Client | null = null): Promise<Claim> {
  const sql = `select result, starts_at::text, generation::text, claim_token::text
                 from public.claim_appointment_reminder_v2($1,'sms','reminder_24h',$2::timestamptz,$3::timestamptz)`;
  const ms = Date.parse(startsAt);
  const args = [id, iso(ms - HOUR), iso(ms + HOUR)];
  return ((db ? await db.query(sql, args) : await adminQuery(sql, args)).rows[0]) as Claim;
}

async function record(id: string, cl: Claim, ok: boolean, db: Client | null = null): Promise<string> {
  const sql = `select public.record_appointment_reminder_v2($1,'sms','reminder_24h',$2::bigint,$3::timestamptz,$4::timestamptz,$5) r`;
  const args = [id, cl.generation, cl.claim_token, cl.starts_at, ok];
  return ((db ? await db.query(sql, args) : await adminQuery(sql, args)).rows[0].r) as string;
}

const deliveries = (id: string) =>
  q(`select channel, kind, starts_at from public.appointment_reminder_deliveries where appointment_id=$1 and state='accepted' and delivered_at is not null`, [id]);

async function expiredInvitation(f: Fixture): Promise<Proven> {
  const email = "rwl-expired-" + f.studioId.slice(0, 8) + "@example.invalid";
  const [entry] = await q<{ entry_id: string; result: string }>("select * from public.create_practitioner_waitlist_entry($1,$2,'Prospect',$3,null,null)",
    [f.studioId, f.userId, email]);
  expect(entry.result).toBe("created");
  const [claimed] = await q("select public.claim_new_client_waitlist_entry($1,$2,$3) as result",
    [f.studioId, entry.entry_id, f.userId]);
  expect(claimed.result).toBe("claimed");
  const token = hash64();
  const cap = hash64();
  // Constraint: use 0190's insert-time window. The invitation has already elapsed, even though proof has not.
  const seeded = await q(`with invitation as (
       insert into public.new_client_waitlist_invitations
         (studio_id, entry_id, issued_by_practitioner_id, admission_round_id, scope_service_id, scope_start_date, scope_end_date,
          issued_at, expires_at, token_hash, proof_capability_hash, proof_capability_expires_at, proof_challenge_sent_to_hash)
       select e.studio_id, e.id, e.claimed_by_practitioner_id, r.id, $3, current_date, current_date+30,
              now()-interval '72 hours', now()-interval '1 minute', encode(extensions.digest($4::text,'sha256'),'hex'),
              encode(extensions.digest($5::text,'sha256'),'hex'), now()+interval '10 minutes',
              encode(extensions.digest(lower(btrim(e.email)),'sha256'),'hex')
         from public.new_client_waitlist_entries e
         join public.studio_waitlist_admission_rounds r on r.studio_id=e.studio_id and r.closed_at is null
        where e.studio_id=$1 and e.id=$2 and e.status='claimed'
       returning entry_id, issued_at, expires_at, proof_capability_expires_at
     )
     update public.new_client_waitlist_entries e set status='invited', invited_at=i.issued_at
       from invitation i where e.id=i.entry_id and e.studio_id=$1
     returning i.expires_at < now() as elapsed, i.proof_capability_expires_at > now() as proof_valid`,
    [f.studioId, entry.entry_id, f.serviceId, token, cap]);
  expect(seeded).toEqual([{ elapsed: true, proof_valid: true }]);
  return { entryId: entry.entry_id, email, token, cap };
}

describe("reminders after a waitlist acceptance", () => {
  it("the booked appointment is claimed for its 24h SMS exactly once, and the recipient is the person who accepted", async () => {
    const f = await fixture("once");
    const [t1, t2] = await slots(f, 2);
    const a = await provenEntry(f, "a");
    const b = await provenEntry(f, "b");
    const ra = await book(f, a, "+15555550111", t1);
    const rb = await book(f, b, "+15555550122", t2);
    assertBooked(ra);
    assertBooked(rb);
    expect(ra.client_id).not.toBe(rb.client_id);

    for (const [r, p, phone, slot] of [[ra, a, "+15555550111", t1], [rb, b, "+15555550122", t2]] as const) {
      const who = await recipient(r.appointment_id);
      expect(who).toMatchObject({ studio_id: f.studioId, status: "confirmed", client_id: r.client_id, phone, email: p.email });
      expect(iso(who.starts_at)).toBe(iso(slot));
    }

    const cl = await claim(ra.appointment_id, t1);
    expect(cl.result).toBe("claimed");
    expect(iso(cl.starts_at!)).toBe(iso(t1));
    expect((await claim(ra.appointment_id, t1)).result, "a second worker while the first is in flight").toBe("not_claimed");
    expect(await record(ra.appointment_id, cl, true)).toBe("recorded");
    expect((await claim(ra.appointment_id, t1)).result, "after the send").toBe("not_claimed");
    expect(await deliveries(ra.appointment_id)).toHaveLength(1);
    expect(await deliveries(rb.appointment_id), "the other booker's slot is untouched").toHaveLength(0);
    expect((await claim(rb.appointment_id, t2)).result).toBe("claimed");
  });

  it("CONCURRENT: eight workers racing for the accepted appointment's 24h SMS produce one claim and one delivery", async () => {
    const f = await fixture("race");
    const [t1] = await slots(f, 1);
    const p = await provenEntry(f, "r");
    const r = await book(f, p, "+15555550133", t1);
    assertBooked(r);
    const cs = Array.from({ length: 8 }, () => new Client({ connectionString: resolveLocalDbUrl() }));
    await Promise.all(cs.map((c) => c.connect()));
    try {
      const sent = await Promise.all(
        cs.map(async (db) => {
          const cl = await claim(r.appointment_id, t1, db);
          if (cl.result !== "claimed") return false;
          return (await record(r.appointment_id, cl, true, db)) === "recorded";
        }),
      );
      expect(sent.filter(Boolean)).toHaveLength(1);
      expect(await deliveries(r.appointment_id)).toHaveLength(1);
    } finally {
      await Promise.all(cs.map((c) => c.end().catch(() => undefined)));
    }
  });

  it("a replaced invitation: the old token books nothing, the new one books once, and a booked invitation cannot be replaced", async () => {
    const f = await fixture("repl");
    const [t1] = await slots(f, 1);
    const p = await provenEntry(f, "rp");
    const oldInv = (await q(`select id from public.new_client_waitlist_invitations where entry_id=$1`, [p.entryId]))[0].id;
    const rep = (await q<{ result: string; invitation_id: string | null; raw_token: string | null }>(
      `select result, invitation_id, raw_token from public.replace_waitlist_invitation($1,$2,$3,$4)`,
      [f.studioId, f.userId, p.entryId, oldInv],
    ))[0];
    expect(rep.result).toBe("replaced");
    if (!rep.raw_token || !rep.invitation_id) throw new Error("Missing replacement invitation");
    expect(rep.invitation_id).not.toBe(oldInv);

    const stale = await book(f, p, "+15555550144", t1);
    expect(stale.appointment_id).toBeNull();
    expect(await apptCount(f.studioId)).toBe(0);

    const fresh = { ...p, token: rep.raw_token, cap: await prove(rep.raw_token) };
    const r = await book(f, fresh, "+15555550144", t1);
    assertBooked(r);
    expect(await apptCount(f.studioId)).toBe(1);
    expect((await recipient(r.appointment_id)).phone).toBe("+15555550144");

    const again = (await q(`select * from public.replace_waitlist_invitation($1,$2,$3,$4)`, [f.studioId, f.userId, p.entryId, rep.invitation_id]))[0];
    expect(again.result).not.toBe("replaced");
    expect(await apptCount(f.studioId)).toBe(1);
    const cl = await claim(r.appointment_id, t1);
    expect(cl.result).toBe("claimed");
    expect(await record(r.appointment_id, cl, true)).toBe("recorded");
    expect((await claim(r.appointment_id, t1)).result).toBe("not_claimed");
  });

  const ended: [string, (f: Fixture, p: Proven) => Promise<void>][] = [
    ["declined", async (_f, p) => {
      const d = await q(`select result from public.decline_new_client_waitlist_invitation($1,$2)`, [p.token, p.cap]);
      expect(d[0].result).toBe("declined");
    }],
    ["expired", async (f, p) => {
      const r = await q(`select public.expire_new_client_waitlist_invitation($1,$2,$3) r`, [f.studioId, p.entryId, f.userId]);
      expect(r[0].r).toBe("expired");
    }],
    ["released", async (f, p) => {
      const r = await q(`select public.release_new_client_waitlist_entry($1,$2,$3) r`, [f.studioId, p.entryId, f.userId]);
      expect(r[0].r).toBe("released");
    }],
  ];

  it.each(ended)("a %s invitation books nothing, so nothing can be reminded", async (label, end) => {
    const f = await fixture(label);
    const [t1] = await slots(f, 1);
    const p = label === "expired" ? await expiredInvitation(f) : await provenEntry(f, label);
    if (label === "expired") {
      const elapsed = await book(f, p, "+15555550155", t1);
      expect(elapsed.result).toBe("redeem_not_live");
      expect(elapsed.appointment_id).toBeNull();
    }
    await end(f, p);
    const r = await book(f, p, "+15555550155", t1);
    expect(r.appointment_id).toBeNull();
    expect(r.result).not.toMatch(/^created/);
    if (label === "expired") expect(r.result).toBe("redeem_not_live");
    expect(await apptCount(f.studioId)).toBe(0);
    expect(await q(`select 1 from public.waitlist_invitation_bookings where studio_id=$1`, [f.studioId])).toHaveLength(0);
    expect(await q(`select 1 from public.clients where studio_id=$1 and email=$2`, [f.studioId, p.email])).toHaveLength(0);
  });
});
