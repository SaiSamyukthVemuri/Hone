// 0658: a plan's payment never takes a receptionist's place away. The place is the one a Studio plan includes, which Solo withdraws.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, adminTx, closePool, seedStudio, verifyAuthUser, type UserQuery } from "./helpers/harness";
import { person } from "./helpers/studio-offers";

afterAll(closePool);
const one = async (sql: string, p: unknown[] = [], q: UserQuery = adminQuery) => (await q(sql, p)).rows[0];
type Plan = "solo" | "studio";

/** A studio nobody pays for, with one receptionist place: the one that Solo takes away. The fixture's own five places go. */
async function studio(label: string) {
  const s = await seedStudio(label);
  await verifyAuthUser(s.userId);
  await adminQuery("delete from public.studio_front_desk_seats where studio_id=$1", [s.studioId]);
  await adminQuery(`insert into public.studio_front_desk_seats(studio_id,seats,source,reason,granted_by_admin)
    values($1,1,'plan_included','fixture: synthetic test studio','fixture@harness.local')`, [s.studioId]);
  return s;
}
const choose = async (s: { userId: string; studioId: string }, plan: Plan) =>
  (await one("select public.claim_hone_studio_plan($1,$2,$3,$4,'Test owner',null) as a", [s.userId, s.studioId, plan, randomUUID()])).a;
const pay = async (attempt: string, user: string, plan: Plan, q: UserQuery = adminQuery) => {
  const n = randomUUID();
  return (await one("select public.apply_hone_billing_invoice($1,$2,$3,$7,$4,$5,$6,'initial_paid',now()) as r",
    ["evt_" + n, attempt, user, "cus_" + n, "sub_" + n, "in_" + n, plan], q)).r as string;
};
const resolve = async (attempt: string, target: string, q: UserQuery = adminQuery) =>
  (await one("select public.resolve_held_hone_signup($1,'bind',$2,'operator') as r", [attempt, target], q)).r as string;
const purchase = (id: string) => one("select state, studio_id, held_reason from public.hone_signup_attempts where id=$1", [id]);
const invite = async (studioId: string, email: string, q: UserQuery = adminQuery) =>
  (await one("insert into public.pending_invitations(studio_id,email,role,display_name,status) values($1,$2,'receptionist','Desk','pending') returning id", [studioId, email], q)).id as string;
const places = async (studioId: string) => (await one("select public.front_desk_seat_limit($1) as n", [studioId])).n as number;
const seated = async (studioId: string, id: string) => (await one("select public.front_desk_is_seated($1,$2) as ok", [studioId, id])).ok as boolean;
async function receptionist(s: Awaited<ReturnType<typeof studio>>) {
  const email = "desk-" + randomUUID().slice(0, 12) + "@example.test";
  const user = await person(email);
  return (await one("select public.add_studio_receptionist($1,$2,$3,'Desk',$4) as id", [s.studioId, s.practitionerId, user, email])).id as string;
}
const leaves = async (s: { studioId: string; practitionerId: string }, id: string) =>
  expect((await one("select public.set_studio_receptionist_active($1,$2,$3,false) as r", [s.studioId, s.practitionerId, id])).r).toBe("updated");
const HELD = { state: "open", studio_id: null, held_reason: "seat_limit" };

describe("0658, a Solo payment and the front desk", () => {
  it("a receptionist activated after the purchase was opened keeps the place; the payment waits for the operator", async () => {
    const s = await studio("activated");
    const a = await choose(s, "solo");
    expect(a.state).toBe("open");
    const desk = await receptionist(s);
    expect(await seated(s.studioId, desk)).toBe(true);
    expect(await pay(a.id, s.userId, "solo")).toBe("held");
    expect(await purchase(a.id)).toEqual(HELD);
    expect(await seated(s.studioId, desk)).toBe(true);
    expect((await one("select public.hone_held_purchase($1) as h", [a.id])).h).toEqual({ reason: "seat_limit", intent: "existing", studio: s.studioId });
    expect(await resolve(a.id, s.studioId)).toBe("refused");
    expect(await seated(s.studioId, desk)).toBe(true);
    await leaves(s, desk);
    expect(await resolve(a.id, s.studioId)).toBe("bound_existing");
    expect(await purchase(a.id)).toMatchObject({ state: "paid", studio_id: s.studioId });
    expect(await places(s.studioId)).toBe(0);
  });

  it("an open invitation counts as well, and an expired one does not", async () => {
    const s = await studio("invited");
    const a = await choose(s, "solo");
    const id = await invite(s.studioId, randomUUID() + "@example.test");
    expect(await pay(a.id, s.userId, "solo")).toBe("held");
    expect(await purchase(a.id)).toEqual(HELD);
    expect(await places(s.studioId)).toBe(1);
    expect(await resolve(a.id, s.studioId)).toBe("refused");
    await adminQuery("update public.pending_invitations set created_at=now()-interval '40 days', expires_at=now()-interval '1 minute' where id=$1", [id]);
    expect(await resolve(a.id, s.studioId)).toBe("bound_existing");
  });

  it("opening asks the same rule: Solo not with a receptionist, Studio with one", async () => {
    const s = await studio("opening");
    const desk = await receptionist(s);
    expect(await choose(s, "solo")).toEqual({ state: "seat_limit" });
    const a = await choose(s, "studio");
    expect(await pay(a.id, s.userId, "studio")).toBe("bound_existing");
    expect(await seated(s.studioId, desk)).toBe(true);
    expect(await places(s.studioId)).toBe(1);
  });

  it("an ordinary Solo purchase that would go to the studio its buyer has by now is held for the same reason", async () => {
    const s = await studio("ordinary");
    const email = "buyer-" + randomUUID().slice(0, 12) + "@example.test";
    const user = await person(email);
    const a = (await one("select public.claim_hone_signup($1,'solo','First studio','Test owner','CA') as a", [user])).a;
    await adminQuery("delete from public.practitioners where studio_id=$1", [s.studioId]);
    const owner = await one("insert into public.practitioners(studio_id,user_id,display_name,email,role,active) values($1,$2,'Owner',$3,'owner',true) returning id", [s.studioId, user, email]);
    const desk = await receptionist({ ...s, practitionerId: owner.id });
    expect(await pay(a.id, user, "solo")).toBe("held");
    expect(await purchase(a.id)).toEqual(HELD);
    expect(await seated(s.studioId, desk)).toBe(true);
  });
});

/** Runs `second` while `first` is done but not committed, and lets `first` commit only when `second` really waits for a lock. */
async function during<A, B>(first: (q: UserQuery) => Promise<A>, second: (q: UserQuery) => Promise<B>): Promise<[A, PromiseSettledResult<B>]> {
  let waiting!: Promise<PromiseSettledResult<B>>;
  const a = await adminTx(async (q) => {
    const answer = await first(q);
    let pid = 0;
    waiting = Promise.allSettled([adminTx(async (other) => {
      pid = (await one("select pg_backend_pid() as pid", [], other)).pid;
      return second(other);
    })]).then(([r]) => r);
    for (let i = 0; ; i++) {
      if (pid && (await one("select wait_event_type as w from pg_stat_activity where pid=$1", [pid])).w === "Lock") return answer;
      if (i > 200) throw new Error("the second one never waited");
      await new Promise((done) => setTimeout(done, 25));
    }
  });
  return [a, await waiting];
}

describe("0658, at the same moment", () => {
  it("the invitation is first: the payment sees it and is held", async () => {
    const s = await studio("invite-first");
    const a = await choose(s, "solo");
    const [, paid] = await during((q) => invite(s.studioId, randomUUID() + "@example.test", q), (q) => pay(a.id, s.userId, "solo", q));
    expect(paid).toEqual({ status: "fulfilled", value: "held" });
    expect(await places(s.studioId)).toBe(1);
  });

  it("the payment is first: Solo has no place, so the invitation is refused", async () => {
    const s = await studio("pay-first");
    const a = await choose(s, "solo");
    const [paid, late] = await during((q) => pay(a.id, s.userId, "solo", q), (q) => invite(s.studioId, randomUUID() + "@example.test", q));
    expect(paid).toBe("bound_existing");
    expect(late).toMatchObject({ status: "rejected", reason: { message: expect.stringContaining("front_desk_seat_limit_reached") } });
  });

  it("the operator links a held purchase while an invitation is being written: refused", async () => {
    const s = await studio("bind-late");
    const a = await choose(s, "solo");
    const desk = await receptionist(s);
    expect(await pay(a.id, s.userId, "solo")).toBe("held");
    await leaves(s, desk);
    const [, linked] = await during((q) => invite(s.studioId, randomUUID() + "@example.test", q), (q) => resolve(a.id, s.studioId, q));
    expect(linked).toEqual({ status: "fulfilled", value: "refused" });
    expect(await purchase(a.id)).toEqual(HELD);
  });
});

describe("0658, the way back", () => {
  const FOUR = ["hone_paid_attempt_blocker", "hone_finish_studio_plan", "apply_hone_billing_invoice", "resolve_held_hone_signup"];
  const run = (path: string) => adminQuery(readFileSync("supabase/" + path, "utf8"));
  const refused = async (path: string, says: RegExp) => { await expect(run(path)).rejects.toThrow(says); await adminQuery("rollback"); };
  const state = async () => (await adminQuery(`select p.proname, md5(p.prosrc) as body, p.proacl::text as rights, p.proowner::regrole::text as owner, p.prosecdef,
    p.provolatile, p.proconfig::text as config from pg_proc p where p.pronamespace='public'::regnamespace and p.proname=any($1) order by 1`, [FOUR])).rows;

  it("gives the four earlier bodies back with their owner and rights, and applying again gives these", async () => {
    const UP = "migrations/0658_front_desk_at_payment.sql", DOWN = "rollbacks/0658_front_desk_at_payment.down.sql";
    const now = await state();
    expect(now).toHaveLength(4);
    await refused("rollbacks/0603_late_payment_agreement.down.sql", /0603 rollback/);
    await run(DOWN);
    try {
      const before = await state();
      expect(before.map((f, i) => f.body !== now[i].body)).toEqual([true, true, true, true]);
      expect(before.map((f) => ({ ...f, body: "" }))).toEqual(now.map((f) => ({ ...f, body: "" })));
      expect((await one("select to_regprocedure('public.hone_lock_front_desk(uuid)') as f")).f).toBeNull();
      await refused(DOWN, /0658 rollback/);
    } finally {
      await run(UP);
    }
    expect(await state()).toEqual(now);
    await refused(UP, /0658: /);
  });

  it("nobody may take the lock through the interface", async () => {
    for (const role of ["anon", "authenticated", "service_role"])
      expect((await one("select has_function_privilege($1,'public.hone_lock_front_desk(uuid)','execute') as ok", [role])).ok).toBe(false);
  });
});
