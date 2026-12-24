// 0599 and 0600: complimentary access ends only when an operator starts it and its notice was sent 90 days before, and then
// the studio is in the state of an ended subscription. Every other studio stays as it is.
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, asRole, closePool, seedMember, seedStudio, userQuery, verifyAuthUser, type SeededStudio } from "./helpers/harness";
import { accepted, day, details, mail, OPERATOR, terms } from "./helpers/studio-offers";

afterAll(closePool);
const op = [OPERATOR.id, OPERATOR.email];
const one = async (sql: string, p: unknown[] = []) => (await adminQuery(sql, p)).rows[0];
const zone = async (studio: string) => (await one("select timezone from public.studios where id=$1", [studio])).timezone as string;
const address = async (user: string) => (await one("select email from auth.users where id=$1", [user])).email as string;
const verified = async (s: SeededStudio) => {
  await verifyAuthUser(s.userId);
  return address(s.userId);
};
const start = async (studio: string, to: string, lastDay: string, reason = "The pilot is over") =>
  (await one("select public.start_access_ending($1,$2,$3,$4,$5,$6) as r", [studio, lastDay, mail(to), reason, ...op])).r;
const claim = async (id: string) => (await one("select public.claim_studio_message($1) as r", [id])).r;
const finish = async (id: string, outcome: string) => {
  const m = await claim(id);
  return (await one("select public.finish_studio_message($1,$2,$3,'re_test',null) as r", [id, m.lease, outcome])).r;
};
const resend = async (ending: string, after: string, to: string) =>
  (await one("select public.resend_access_ending($1,$2,$3,$4,$5) as r", [ending, after, mail(to), ...op])).r;
const withdraw = async (ending: string) => (await one("select public.withdraw_access_ending($1,'Agreed to go on',$2,$3) as r", [ending, ...op])).r;
const note = async (user: string, studio: string) => (await userQuery(user, "select public.my_access_ending($1) as r", [studio])).rows[0].r;
const stops = async (studio: string) => (await one("select public.hone_free_access_stops_at($1) as t", [studio])).t as Date | null;

/** Lets time pass for one ending: the guards are off for these two statements, which no app role can do. */
async function pass(ending: string, days: number) {
  await adminQuery("alter table public.hone_access_endings disable trigger hone_access_endings_guard");
  try {
    await adminQuery("update public.hone_access_endings set ends_at=ends_at-make_interval(days=>$2) where id=$1", [ending, days]);
  } finally {
    await adminQuery("alter table public.hone_access_endings enable trigger hone_access_endings_guard");
  }
  await adminQuery("update public.hone_studio_messages m set settled_at=m.settled_at-make_interval(days=>$2) from public.hone_access_endings e where e.message_id=m.id and e.id=$1", [ending, days]);
}
let hour = 0;
const book = async (s: SeededStudio, bookedDaysAgo = 0) => (await adminQuery(
  `insert into public.appointments(studio_id,client_id,practitioner_id,starts_at,ends_at,duration_minutes,status,created_at)
   select $1,$2,$3,t,t+interval '30 minutes',30,'confirmed',now()-make_interval(days=>$5)
     from (select date_trunc('hour',now())+make_interval(days=>50,hours=>$4) as t) x returning id`,
  [s.studioId, s.clientId, s.practitionerId, hour++, bookedDaysAgo])).rows[0].id as string;
const chart = (s: SeededStudio, appointment: string | null) => adminQuery(
  "insert into public.sessions(studio_id,client_id,practitioner_id,appointment_id,modality) values ($1,$2,$3,$4,'electrolysis')",
  [s.studioId, s.clientId, s.practitionerId, appointment]);
const works = async (s: SeededStudio) => { await book(s); await chart(s, null); };

async function olderStudio(tag: string) {
  const s = await seedStudio(tag);
  return { s, to: await verified(s), lastDay: await day(100, await zone(s.studioId)) };
}
async function noticeSent(tag: string) {
  const o = await olderStudio(tag);
  const r = await start(o.s.studioId, o.to, o.lastDay);
  expect(r.status).toBe("queued");
  expect(await finish(r.message_id, "sent")).toBe("sent");
  return { ...o, ending: r.ending_id as string, message: r.message_id as string };
}
/** The owner chooses a plan for this studio (0601) and pays. */
async function pay(studio: string, user: string) {
  const { id, state } = (await one("select public.claim_hone_studio_plan($1,$2,'studio',gen_random_uuid(),'Test owner','CA') as a", [user, studio])).a;
  expect(state).toBe("open");
  const n = randomUUID();
  expect((await one("select public.apply_hone_billing_invoice($1,$2,$3,'studio',$4,$5,$6,'initial_paid',now()) as r", ["evt_" + n, id, user, "cus_" + n, "sub_" + n, "in_" + n])).r).toBe("bound_existing");
  expect((await one("select studio_id from public.hone_signup_attempts where id=$1", [id])).studio_id).toBe(studio);
  return id as string;
}

describe("starting the end of complimentary access", () => {
  it("queues one notice and changes nothing for the studio yet", async () => {
    const { s, to, lastDay } = await olderStudio("ending-start");
    const r = await start(s.studioId, to, lastDay);
    expect(r).toMatchObject({ status: "queued" });
    expect(await one("select kind, agreement_id, recipient, state from public.hone_studio_messages where id=$1", [r.message_id]))
      .toEqual({ kind: "access_ending", agreement_id: null, recipient: to, state: "pending" });
    const tz = await zone(s.studioId);
    expect((await one("select (ends_at at time zone $2)::text as t from public.hone_access_endings where id=$1", [r.ending_id, tz])).t)
      .toBe((await one("select (($1::date + 1)::timestamp)::text as t", [lastDay])).t);
    expect(await stops(s.studioId)).toBeNull();
    expect(await note(s.userId, s.studioId)).toBeNull();
    expect((await start(s.studioId, to, lastDay)).status).toBe("already_ending");
    expect((await one("select count(*)::int as n from public.admin_action_events where studio_id=$1 and action='studio_access_ending_started'", [s.studioId])).n).toBe(1);
    await works(s);
  });

  it("refuses less than 91 days, a person who is not an active owner, and somebody who is not an operator", async () => {
    const { s, to, lastDay } = await olderStudio("ending-refused");
    const tz = await zone(s.studioId);
    expect((await start(s.studioId, to, await day(90, tz))).status).toBe("too_soon");
    expect((await start(s.studioId, "someone@example.test", lastDay)).status).toBe("not_owner");
    const member = await seedMember(s, "colleague");
    await adminQuery("update auth.users set email_confirmed_at=now() where id=$1", [member.userId]);
    expect((await start(s.studioId, await address(member.userId), lastDay)).status).toBe("not_owner");
    await expect(adminQuery("select public.start_access_ending($1,$2,$3,'x',$4,'')", [s.studioId, lastDay, mail(to), randomUUID()])).rejects.toThrow();
    expect((await start(s.studioId, to, await day(91, tz))).status).toBe("queued");
  });

  it("refuses a studio that pays and every agreement that is not complimentary", async () => {
    const paid = await olderStudio("ending-paid");
    await pay(paid.s.studioId, paid.s.userId);
    expect((await start(paid.s.studioId, paid.to, paid.lastDay)).status).toBe("pays");
    for (const over of [{ arrangement: "internal" }, { arrangement: "grandfathered" }, { arrangement: "free_until", free_through: await day(30) }]) {
      const a = await accepted(details(), { terms: terms(over) });
      expect((await start(a.studio, a.owner, await day(100))).status).toBe("not_complimentary");
    }
    const free = await accepted();
    expect((await start(free.studio, free.owner, await day(100))).status).toBe("queued");
  });

  it("two operators at the same moment send one notice", async () => {
    const { s, to, lastDay } = await olderStudio("ending-race");
    const both = await Promise.all([start(s.studioId, to, lastDay), start(s.studioId, to, lastDay)]);
    expect(both.map((r) => r.status).sort()).toEqual(["already_ending", "queued"]);
  });
});

describe("the notice decides", () => {
  it("after 90 days: no new booking and no new chart, and every record and booked visit stays", async () => {
    const { s, ending } = await noticeSent("ending-reached");
    expect(await note(s.userId, s.studioId)).toMatchObject({ last_day: expect.any(String) });
    await works(s);
    const visit = await book(s, 20);
    await pass(ending, 99);
    await works(s);
    await pass(ending, 3);
    await expect(book(s)).rejects.toThrow(/free_access_ended/);
    await expect(chart(s, null)).rejects.toThrow(/free_access_ended/);
    await chart(s, visit);
    await adminQuery("update public.appointments set notes='Still editable' where id=$1", [visit]);
    await adminQuery("update public.clients set name='Still editable' where id=$1", [s.clientId]);
    expect((await one("select count(*)::int as n from public.sessions where studio_id=$1", [s.studioId])).n).toBe(3);
    expect(await withdraw(ending)).toBe("withdrawn");
    await works(s);
    expect(await note(s.userId, s.studioId)).toBeNull();
  });

  it.each(["failed", "uncertain"])("a notice that is %s ends nothing", async (outcome) => {
    const { s, to, lastDay } = await olderStudio("ending-" + outcome);
    const r = await start(s.studioId, to, lastDay);
    await finish(r.message_id, outcome);
    await pass(r.ending_id, 120);
    expect(await stops(s.studioId)).toBeNull();
    expect(await note(s.userId, s.studioId)).toBeNull();
    await works(s);
  });

  it("a notice sent later than 90 days before the end ends nothing", async () => {
    const { s, ending } = await noticeSent("ending-late");
    await adminQuery("update public.hone_studio_messages m set settled_at=e.ends_at-interval '89 days' from public.hone_access_endings e where e.message_id=m.id and e.id=$1", [ending]);
    expect(await stops(s.studioId)).toBeNull();
    await adminQuery("update public.hone_studio_messages m set settled_at=e.ends_at-interval '90 days' from public.hone_access_endings e where e.message_id=m.id and e.id=$1", [ending]);
    expect(await stops(s.studioId)).not.toBeNull();
  });

  it("a notice that can no longer give 90 days, or was withdrawn, never leaves", async () => {
    const late = await olderStudio("ending-queue-late");
    const a = await start(late.s.studioId, late.to, late.lastDay);
    await pass(a.ending_id, 12);
    expect(await claim(a.message_id)).toBeNull();
    expect((await one("select state, error_code from public.hone_studio_messages where id=$1", [a.message_id]))).toEqual({ state: "failed", error_code: "no_longer_valid" });
    expect((await resend(a.ending_id, a.message_id, late.to)).status).toBe("too_late");
    const b = await olderStudio("ending-queue-withdrawn");
    const w = await start(b.s.studioId, b.to, b.lastDay);
    await withdraw(w.ending_id);
    expect(await claim(w.message_id)).toBeNull();
    expect((await start(b.s.studioId, b.to, b.lastDay)).status).toBe("queued");
  });

  it("a paid plan wins, before and after the end", async () => {
    const { s, ending } = await noticeSent("ending-then-pays");
    await pass(ending, 120);
    await expect(book(s)).rejects.toThrow(/free_access_ended/);
    const attempt = await pay(s.studioId, s.userId);
    await works(s);
    expect(await note(s.userId, s.studioId)).toBeNull();
    await adminQuery("update public.hone_signup_attempts set canceled_at=now() where id=$1", [attempt]);
    await expect(book(s)).rejects.toThrow(/subscription_canceled/);
    // A canceled plan is not paying, and there is no complimentary access left to end.
    expect((await start(s.studioId, await address(s.userId), await day(100))).status).toBe("not_complimentary");
    expect((await adminQuery("select plan, canceled_at is not null as canceled from public.hone_studio_subscriptions($1)", [s.studioId])).rows).toEqual([{ plan: "studio", canceled: true }]);
    await adminQuery("update public.hone_signup_attempts set canceled_at=null where id=$1", [attempt]);
    await works(s);
  });
});

describe("sending a notice again", () => {
  it("only when the first did not arrive, once, and to an owner", async () => {
    const { s, to, lastDay } = await olderStudio("ending-resend");
    const r = await start(s.studioId, to, lastDay);
    expect((await resend(r.ending_id, r.message_id, to)).status).toBe("in_progress");
    await finish(r.message_id, "failed");
    expect((await resend(r.ending_id, r.message_id, "someone@example.test")).status).toBe("not_owner");
    const again = await resend(r.ending_id, r.message_id, to);
    expect(again.status).toBe("queued");
    expect(again.message_id).not.toBe(r.message_id);
    expect((await resend(r.ending_id, r.message_id, to)).status).toBe("changed");
    await finish(again.message_id, "sent");
    expect((await resend(r.ending_id, again.message_id, to)).status).toBe("already_sent");
    expect(await stops(s.studioId)).not.toBeNull();
  });

  it("an uncertain notice goes again under its own key", async () => {
    const { s, to, lastDay } = await olderStudio("ending-uncertain");
    const r = await start(s.studioId, to, lastDay);
    await finish(r.message_id, "uncertain");
    expect(await resend(r.ending_id, r.message_id, to)).toEqual({ status: "queued", message_id: r.message_id });
    expect((await one("select count(*)::int as n from public.hone_studio_messages where studio_id=$1", [s.studioId])).n).toBe(1);
  });
});

describe("nobody else", () => {
  it("only the server may start, send again or withdraw, and only an owner of that studio sees the note", async () => {
    const { s, to, lastDay, ending, message } = await noticeSent("ending-access");
    const calls: [string, unknown[]][] = [
      ["select public.start_access_ending($1,$2,$3,'x',$4,$5)", [s.studioId, lastDay, mail(to), ...op]],
      ["select public.resend_access_ending($1,$2,$3,$4,$5)", [ending, message, mail(to), ...op]],
      ["select public.withdraw_access_ending($1,'x',$2,$3)", [ending, ...op]],
      ["select * from public.hone_access_endings where studio_id=$1", [s.studioId]],
      ["select public.hone_free_access_stops_at($1)", [s.studioId]],
      ["select * from public.hone_access_ending($1)", [s.studioId]],
    ];
    for (const [sql, p] of calls) await expect(userQuery(s.userId, sql, p)).rejects.toMatchObject({ code: "42501" });
    await expect(asRole("anon", (q) => q("select public.my_access_ending($1)", [s.studioId]))).rejects.toMatchObject({ code: "42501" });    const member = await seedMember(s, "colleague");
    const other = await seedStudio("ending-other");
    expect(await note(member.userId, s.studioId)).toBeNull();
    expect(await note(other.userId, s.studioId)).toBeNull();
    await expect(adminQuery("delete from public.hone_access_endings where id=$1", [ending])).rejects.toMatchObject({ code: "23514" });
    await expect(adminQuery("update public.hone_access_endings set last_day=last_day-30 where id=$1", [ending])).rejects.toMatchObject({ code: "23514" });
  });

  it("applying it starts nothing: no existing studio has an end", async () => {
    const s = await seedStudio("ending-none");
    expect(await stops(s.studioId)).toBeNull();
    expect(await note(s.userId, s.studioId)).toBeNull();
    await works(s);
  });
});
