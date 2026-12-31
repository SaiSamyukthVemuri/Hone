// 0600: an owner joins only through the agreement, the agreement's seats hold, and free access ends when it was agreed to.
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, closePool, seedMember, seedStudio, userQuery, type SeededStudio } from "./helpers/harness";
import { accept, accepted, created, day, details, OPERATOR, person, terms } from "./helpers/studio-offers";

afterAll(closePool);

async function seeded(s: { studio: string; user: string }): Promise<SeededStudio> {
  const practitionerId = (await adminQuery("select id from public.practitioners where studio_id=$1 and user_id=$2", [s.studio, s.user])).rows[0].id;
  const clientId = randomUUID();
  await adminQuery("insert into public.clients(id,studio_id,name) values ($1,$2,'Example client')", [clientId, s.studio]);
  return { studioId: s.studio, userId: s.user, practitionerId, clientId };
}
let hour = 0;
const book = async (s: SeededStudio, bookedDaysAgo = 0) => (await adminQuery(
  `insert into public.appointments(studio_id,client_id,practitioner_id,starts_at,ends_at,duration_minutes,status,created_at)
   select $1,$2,$3,t,t+interval '30 minutes',30,'confirmed',now()-make_interval(days=>$5)
     from (select date_trunc('hour',now())+make_interval(days=>40,hours=>$4) as t) x returning id`,
  [s.studioId, s.clientId, s.practitionerId, hour++, bookedDaysAgo])).rows[0].id as string;
const chart = (s: SeededStudio, appointment: string | null) => adminQuery(
  "insert into public.sessions(studio_id,client_id,practitioner_id,appointment_id,modality) values ($1,$2,$3,$4,'electrolysis')",
  [s.studioId, s.clientId, s.practitionerId, appointment]);
/** Moves the agreed end; the guard on the terms is off for this one statement, which no app role can do. */
const setFreeEnd = async (studio: string, at: string) => {
  await adminQuery("alter table public.hone_studio_agreements disable trigger hone_studio_agreements_guard");
  try {
    await adminQuery("update public.hone_studio_agreements set free_ends_at=$2 where studio_id=$1 and state='accepted'", [studio, at]);
  } finally {
    await adminQuery("alter table public.hone_studio_agreements enable trigger hone_studio_agreements_guard");
  }
};
const endFreeAccess = async (studio: string, days: number) =>
  setFreeEnd(studio, (await adminQuery("select now()-make_interval(days=>$1) as t", [days])).rows[0].t.toISOString());
const free = async () => ({ terms: terms({ arrangement: "free_until", free_through: await day(30) }) });

describe("an owner joins only through the agreement", () => {
  it("preserves the first invitation and creates no membership on repeated refusals", async () => {
    const s = await created();
    const owner = await person(s.owner);
    const state = async () => (await adminQuery(
      `select a.state, a.accepted_by, i.status, i.accepted_at,
           (select count(*)::int from public.practitioners p
             where p.studio_id = a.studio_id and p.user_id = $3) as memberships
        from public.hone_studio_agreements a
        join public.pending_invitations i on i.studio_id = a.studio_id
       where a.id = $1 and a.studio_id = $2 and i.role = 'owner' and lower(i.email) = lower($4)`,
      [s.agreement, s.studio, owner, s.owner],
    )).rows;
    const before = await state();
    expect(before).toHaveLength(1);
    expect(before[0]).toMatchObject({ state: "sent", accepted_by: null, accepted_at: null, memberships: 0 });
    for (let i = 0; i < 2; i++) {
      await expect(adminQuery("select public.admin_accept_pending_invitation($1)", [owner]))
        .rejects.toMatchObject({ code: "HN010" });
      expect(await state()).toEqual(before);
    }
    expect((await accept(owner, s.agreement)).status).toBe("accepted");
    expect((await accept(owner, s.agreement)).again).toBe(true);
    const after = await state();
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ state: "accepted", accepted_by: owner, status: "accepted", memberships: 1 });
    expect(after[0].accepted_at).not.toBeNull();
  });
  it("the plain invitation path is refused, and an older studio's path still works", async () => {
    const s = await created();
    const owner = await person(s.owner);
    await expect(adminQuery("select public.admin_accept_pending_invitation($1)", [owner])).rejects.toMatchObject({ code: "HN010" });
    expect((await accept(owner, s.agreement)).status).toBe("accepted");

    const studio = randomUUID(), email = randomUUID() + "@example.test";
    await adminQuery("insert into public.studios(id,name,owner_email,slug) values ($1,'Older studio',$2,$3)", [studio, email, "older-" + studio.slice(0, 8)]);
    await adminQuery("insert into public.pending_invitations(studio_id,email,role) values ($1,$2,'owner')", [studio, email]);
    expect((await adminQuery("select public.admin_accept_pending_invitation($1) as r", [await person(email)])).rows[0].r.status).toBe("linked");
  });
});

describe("seats", () => {
  it("hold for the plan or the custom number, counting open invitations", async () => {
    const s = await seeded(await accepted(details(), { terms: terms({ plan: "solo", practitioner_limit: 2, receptionist_limit: 0, list_price_minor: 4900 }) }));
    const invite = (role = "practitioner") => adminQuery("insert into public.pending_invitations(studio_id,email,role) values ($1,$2,$3)", [s.studioId, randomUUID() + "@example.test", role]);
    await invite();
    await expect(invite()).rejects.toMatchObject({ code: "HN001" });
    await expect(seedMember(s, "over")).rejects.toMatchObject({ code: "HN001" });
    await adminQuery("update public.pending_invitations set status='revoked' where studio_id=$1 and status='pending'", [s.studioId]);
    await seedMember(s, "second");
    await expect(seedMember(s, "third")).rejects.toMatchObject({ code: "HN001" });
  });

  it("two people at the same moment cannot both take the last seat", async () => {
    const s = await seeded(await accepted(details(), { terms: terms({ practitioner_limit: 2 }) }));
    const both = await Promise.allSettled([seedMember(s, "a"), seedMember(s, "b")]);
    expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
  });

  it("a studio without an agreement has no limit", async () => {
    const s = await seedStudio("no-agreement");
    for (let i = 0; i < 5; i++) await seedMember(s, "m" + i);
  });
});

describe("the end of free access", () => {
  it("changes nothing in the free time and in the days of grace", async () => {
    const s = await seeded(await accepted(details(), await free()));
    await book(s);
    await endFreeAccess(s.studioId, 6);
    await book(s);
    await chart(s, null);
  });

  it("then stops new bookings and new charts, and keeps every record and every booked visit", async () => {
    const s = await seeded(await accepted(details(), await free()));
    const visit = await book(s, 20);
    await endFreeAccess(s.studioId, 8);
    await expect(book(s)).rejects.toThrow(/free_access_ended/);
    await expect(chart(s, null)).rejects.toThrow(/free_access_ended/);
    await chart(s, visit);
    await adminQuery("update public.appointments set notes='Still editable' where id=$1", [visit]);
    expect((await adminQuery("select count(*)::int as n from public.clients where studio_id=$1", [s.studioId])).rows[0].n).toBe(1);

    const now = (await adminQuery("select id from public.hone_studio_agreements where studio_id=$1 and state='accepted'", [s.studioId])).rows[0].id;
    await adminQuery("select public.extend_free_access($1,$2,$3,'Agreed',$4,$5)", [s.studioId, now, terms(), OPERATOR.id, OPERATOR.email]);
    await book(s);
    await chart(s, null);
  });

  // Midnight in Toronto is 04:00Z in summer and 05:00Z in winter. The clocks change inside the seven days of grace.
  it.each([
    ["back", "2027-11-01T04:00:00Z", "2027-11-08T05:00:00.000Z"],
    ["forward", "2027-03-09T05:00:00Z", "2027-03-16T04:00:00.000Z"],
  ])("the days of grace are days of the studio's calendar when the clocks go %s", async (_way, ends, stops) => {
    const s = await accepted(details({ region: "ON", timezone: "America/Toronto" }), await free());
    await setFreeEnd(s.studio, ends);
    expect((await adminQuery("select public.hone_free_access_stops_at($1) as t", [s.studio])).rows[0].t.toISOString()).toBe(stops);
    const mine = (await userQuery(s.user, "select public.my_hone_agreement($1) as a", [s.studio])).rows[0].a;
    expect(new Date(mine.new_work_stops_at).toISOString()).toBe(stops);
  });

  it("free time given after a canceled plan opens the studio again, with the agreement's seats and its own end", async () => {
    const s = await seeded(await accepted(details(), await free()));
    const attempt = (await adminQuery("select public.claim_hone_studio_plan($1,$2,'solo',gen_random_uuid(),'Test owner','CA') as a", [s.userId, s.studioId])).rows[0].a.id;
    const n = randomUUID();
    expect((await adminQuery("select public.apply_hone_billing_invoice($1,$2,$3,'solo',$4,$5,$6,'initial_paid',now()) as r", ["evt_" + n, attempt, s.userId, "cus_" + n, "sub_" + n, "in_" + n])).rows[0].r).toBe("bound_existing");
    const give = async (over: Record<string, unknown>) => {
      const now = (await adminQuery("select id from public.hone_studio_agreements where studio_id=$1 and state='accepted'", [s.studioId])).rows[0].id;
      return (await adminQuery("select public.extend_free_access($1,$2,$3,'Agreed',$4,$5) as r", [s.studioId, now, terms(over), OPERATOR.id, OPERATOR.email])).rows[0].r.status;
    };
    expect(await give({ arrangement: "free_until", free_through: await day(60) })).toBe("not_free_until");
    await adminQuery("update public.hone_signup_attempts set canceled_at=now() where id=$1", [attempt]);
    await expect(book(s)).rejects.toThrow(/subscription_canceled/);
    expect((await userQuery(s.userId, "select public.my_hone_agreement($1) as a", [s.studioId])).rows[0].a).toBeNull();

    expect(await give({ arrangement: "free_until", free_through: await day(60) })).toBe("extended");
    await book(s);
    await chart(s, null);
    expect((await userQuery(s.userId, "select public.my_hone_agreement($1) as a", [s.studioId])).rows[0].a).toMatchObject({ plan: "studio", practitioner_limit: 3 });
    expect((await adminQuery("select * from public.hone_studio_subscriptions($1)", [s.studioId])).rows).toEqual([]);
    // The canceled plan had one seat; the agreement has three.
    await seedMember(s, "second");
    await seedMember(s, "third");
    await expect(seedMember(s, "fourth")).rejects.toMatchObject({ code: "HN001" });

    await endFreeAccess(s.studioId, 8);
    await expect(book(s)).rejects.toThrow(/free_access_ended/);
    await adminQuery("update public.hone_signup_attempts set canceled_at=null where id=$1", [attempt]);
    await book(s);
  });

  it("never touches a complimentary studio or a studio without an agreement", async () => {
    const free = await seeded(await accepted());
    await book(free);
    await chart(free, null);
    const old = await seedStudio("no-agreement-work");
    await book(old);
    await chart(old, null);
  });
});
