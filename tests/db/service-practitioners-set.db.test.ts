import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { Client } from "pg";
import { randomUUID } from "node:crypto";
import { adminQuery, closePool, resolveLocalDbUrl } from "./helpers/harness";
import { dropSynthStudio, seedSynthStudioA, seedSynthStudioB, type SynthStudio } from "./helpers/synth-fleet";
let B: SynthStudio;
let A: SynthStudio;
let serviceId: string;
const owner = () => B.practitioners[0].practitionerId;
const ana = () => B.practitioners[1].practitionerId;
const bea = () => B.practitioners[2].practitionerId;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const SET_SQL = `select public.set_service_practitioners_locked($1,$2,$3,$4::uuid[],$5::uuid[]) r`;
const everyone = () => [owner(), ana(), bea()];
const setSet = (actor: string, service: string, ids: string[], shown: string[] | null = everyone()) =>
  adminQuery(SET_SQL, [B.studioId, actor, service, ids, shown]).then((r) => r.rows[0].r as string);
const eligible = async (service = serviceId) =>
  (await adminQuery(`select practitioner_id from public.service_practitioners where service_id = $1 order by practitioner_id`, [service]))
    .rows.map((r) => r.practitioner_id as string);
const sorted = (ids: string[]) => [...ids].sort();
beforeEach(async () => {
  B = await seedSynthStudioB();
  A = await seedSynthStudioA();
  const svc = await adminQuery(
    `insert into public.services (id, studio_id, name, default_duration_minutes, price_cents, active)
     values ($1,$2,'Consult',30,0,true) returning id`,
    [randomUUID(), B.studioId],
  );
  serviceId = svc.rows[0].id as string;
});
afterEach(async () => {
  if (B) await dropSynthStudio(B);
  if (A) await dropSynthStudio(A);
});
afterAll(async () => {
  await closePool();
});
describe("0563 — replaces the whole set", () => {
  it("the default backfill makes everyone eligible; a save leaves exactly the submitted set", async () => {
    expect(sorted(await eligible())).toEqual(sorted([owner(), ana(), bea()]));
    expect(await setSet(owner(), serviceId, [owner(), ana()])).toBe("ok");
    expect(await eligible()).toEqual(sorted([owner(), ana()]));
    expect(await setSet(owner(), serviceId, [owner(), bea(), bea()])).toBe("ok");
    expect(await eligible()).toEqual(sorted([owner(), bea()]));
  });
  it("an inactive practitioner's existing row is left as it is", async () => {
    await adminQuery(`update public.practitioners set active = false where id = $1`, [bea()]);
    expect(await setSet(owner(), serviceId, [owner()])).toBe("ok");
    expect(await eligible()).toEqual(sorted([owner(), bea()]));
  });
});
describe("0563 — refusals write nothing", () => {
  const cases: Array<[string, () => Promise<string>, string]> = [
    ["a non-owner actor", () => setSet(ana(), serviceId, [owner(), ana()]), "not_authorized"],
    ["another studio's service", () => adminQuery(`insert into public.services (id, studio_id, name, default_duration_minutes, price_cents, active) values ($1,$2,'Other',30,0,true) returning id`, [randomUUID(), A.studioId])
      .then((r) => setSet(owner(), r.rows[0].id as string, [owner()])), "invalid_service"],
    ["an empty selection", () => setSet(owner(), serviceId, []), "empty_selection"],
    ["another studio's practitioner", () => setSet(owner(), serviceId, [owner(), A.practitioners[0].practitionerId]), "invalid_practitioner"],
    ["an inactive practitioner", () => adminQuery(`update public.practitioners set active = false where id = $1`, [bea()])
      .then(() => setSet(owner(), serviceId, [owner(), bea()])), "invalid_practitioner"],
    ["an active practitioner the owner was not shown", () => setSet(owner(), serviceId, [owner()], [owner(), ana()]), "team_changed"],
    ["no list of who was shown", () => setSet(owner(), serviceId, [owner(), ana()], null), "team_changed"],
    ["leaving out the active owner", () => setSet(owner(), serviceId, [ana()]), "owner_required"],
  ];
  it.each(cases)("%s", async (_label, run, code) => {
    const before = await eligible();
    expect(await run()).toBe(code);
    expect(await eligible()).toEqual(before);
  });
  it("no browser role can execute it", async () => {
    const r = await adminQuery(
      `select has_function_privilege('anon', 'public.set_service_practitioners_locked(uuid,uuid,uuid,uuid[],uuid[])', 'execute') a,
              has_function_privilege('authenticated', 'public.set_service_practitioners_locked(uuid,uuid,uuid,uuid[],uuid[])', 'execute') u,
              has_function_privilege('service_role', 'public.set_service_practitioners_locked(uuid,uuid,uuid,uuid[],uuid[])', 'execute') s`,
    );
    expect(r.rows[0]).toEqual({ a: false, u: false, s: true });
  });
});
describe("0563 — concurrent saves serialize", () => {
  it("two interleaved saves end with exactly the later submitted set, never a mix", async () => {
    const c1 = new Client({ connectionString: resolveLocalDbUrl() });
    await c1.connect();
    try {
      await c1.query("set statement_timeout = '15s'");
      await c1.query("begin");
      expect((await c1.query(SET_SQL, [B.studioId, owner(), serviceId, [owner(), ana()], everyone()])).rows[0].r).toBe("ok");
      let done = false;
      const second = setSet(owner(), serviceId, [owner(), bea()]).then((r) => { done = true; return r; });
      await sleep(200);
      expect(done).toBe(false);
      await c1.query("commit");
      expect(await second).toBe("ok");
    } finally {
      await c1.end();
    }
    expect(await eligible()).toEqual(sorted([owner(), bea()]));
  });
  it("someone reactivated while the save waits for the lock keeps offering the service", async () => {
    await adminQuery(`update public.practitioners set active = false where id = $1`, [bea()]);
    const c1 = new Client({ connectionString: resolveLocalDbUrl() });
    await c1.connect();
    try {
      await c1.query("set statement_timeout = '15s'");
      await c1.query("begin");
      expect((await c1.query("select public.set_practitioner_active_locked($1,$2,$3,true) r", [B.studioId, owner(), bea()])).rows[0].r).toBe("ok");
      let done = false;
      const save = setSet(owner(), serviceId, [owner(), ana()], [owner(), ana()]).then((r) => { done = true; return r; });
      await sleep(200);
      expect(done).toBe(false);
      await c1.query("commit");
      expect(await save).toBe("team_changed");
    } finally {
      await c1.end();
    }
    expect(await eligible()).toEqual(sorted([owner(), ana(), bea()]));
  });
});
