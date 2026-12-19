import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, asUser, closePool, seedMember } from "./helpers/harness";
import { cleanupPaymentScenario, seedQuickCheckoutScenario, type PaymentScenario } from "./helpers/payment-seed";

const created: string[] = [];
type Studio = PaymentScenario & { serviceId: string };
type Q = (t: string, p?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
type Choice = { service_id: string; choice: "exempt" | "named_tax"; studio_tax_id: string | null };

async function studio(): Promise<Studio> {
  const s = await seedQuickCheckoutScenario({
    appointmentStatus: "completed",
    withSession: true,
    attempt: "none",
    bookedService: { name: "Synthetic service", priceCents: 8000 },
  });
  created.push(s.studioId);
  await adminQuery(`update public.platform_rollouts set mode = 'pilot' where key = 'studio_taxes' and mode = 'off'`);
  await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('studio_taxes', $1) on conflict do nothing`, [s.studioId]);
  await adminQuery("update public.services set active = false where studio_id = $1 and id <> $2", [s.studioId, (s as Studio).serviceId]);
  return s as Studio;
}
afterAll(async () => {
  for (const id of created) await cleanupPaymentScenario(id).catch(() => undefined);
  await adminQuery(`delete from public.platform_rollout_studios where rollout_key = 'studio_taxes' and studio_id = any($1::uuid[])`, [created]).catch(() => undefined);
  await closePool();
});

const createTax = (s: Studio, from = "2099-01-01") =>
  asUser(s.practitionerUserId, (q) => q(`select * from public.create_studio_tax($1,'Owner tax',13000,$2::date,true)`, [s.studioId, from]))
    .then((r) => r.rows[0].studio_tax_id as string);
const setup = (q: Q, s: Studio, version: number, choices: unknown, accepted = true) =>
  q("select * from public.confirm_studio_tax_setup($1,$2,$3::jsonb,null,$4)", [s.studioId, version, JSON.stringify(choices), accepted])
    .then((r) => r.rows[0]);
const asOwner = (s: Studio, version: number, choices: unknown, accepted = true) =>
  asUser(s.practitionerUserId, (q) => setup(q, s, version, choices, accepted));
const serviceRows = (s: Studio) =>
  adminQuery(`select service_id, choice, studio_tax_id from public.studio_tax_services where studio_id = $1 order by service_id`, [s.studioId])
    .then((r) => r.rows);
const settings = (s: Studio) =>
  adminQuery(`select version, collection from public.studio_tax_settings where studio_id = $1 order by version`, [s.studioId]).then((r) => r.rows);
const taxed = (s: Studio, tax: string): Choice => ({ service_id: s.serviceId, choice: "named_tax", studio_tax_id: tax });
const exempt = (s: Studio): Choice => ({ service_id: s.serviceId, choice: "exempt", studio_tax_id: null });

describe("0515 confirm_studio_tax_setup", () => {
  it("writes the service choices and turns collection on in one command", async () => {
    const s = await studio();
    const tax = await createTax(s);
    expect(await asOwner(s, 0, [taxed(s, tax)])).toMatchObject({ result: "on", version: 3, service_id: null });
    expect(await serviceRows(s)).toEqual([{ service_id: s.serviceId, choice: "named_tax", studio_tax_id: tax }]);
    expect((await settings(s)).at(-1)).toMatchObject({ version: 3, collection: "on" });
  });

  it("a stale tab confirming after collection is on writes nothing, so live service taxes stay as they were", async () => {
    const s = await studio();
    const tax = await createTax(s);
    expect(await asOwner(s, 0, [taxed(s, tax)])).toMatchObject({ result: "on", version: 3 });
    const before = await settings(s);
    expect(await asOwner(s, 0, [exempt(s)])).toMatchObject({ result: "stale", version: 3 });
    expect(await asOwner(s, 3, [exempt(s)])).toMatchObject({ result: "stale", version: 3 });
    expect(await serviceRows(s)).toEqual([{ service_id: s.serviceId, choice: "named_tax", studio_tax_id: tax }]);
    expect(await settings(s)).toEqual(before);
  });

  it("two concurrent confirmations: the second waits on the settings lock, then refuses without writing a choice", async () => {
    const s = await studio();
    const tax = await createTax(s);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let firstResult: Record<string, unknown> | undefined;
    const first = asUser(s.practitionerUserId, async (q) => {
      firstResult = await setup(q, s, 0, [taxed(s, tax)]);
      await gate;
      return firstResult;
    });
    while (firstResult === undefined) await new Promise((r) => setTimeout(r, 20));
    const second = asOwner(s, 0, [exempt(s)]);
    let waiting = 0;
    for (let i = 0; i < 250 && waiting === 0; i++) {
      waiting = (await adminQuery(
        `select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and wait_event = 'advisory' and query like '%confirm_studio_tax_setup%'`,
      )).rows[0].n as number;
      if (waiting === 0) await new Promise((r) => setTimeout(r, 20));
    }
    expect(waiting).toBe(1);
    release();
    expect(await first).toMatchObject({ result: "on", version: 3 });
    expect(await second).toMatchObject({ result: "stale", version: 3 });
    expect(await serviceRows(s)).toEqual([{ service_id: s.serviceId, choice: "named_tax", studio_tax_id: tax }]);
    expect((await settings(s)).filter((r) => r.collection === "on")).toHaveLength(1);
  });

  it("a refused choice rolls back the choices written before it and leaves collection off", async () => {
    const s = await studio();
    const tax = await createTax(s);
    const missing = randomUUID();
    expect(await asOwner(s, 0, [taxed(s, tax), { service_id: missing, choice: "exempt", studio_tax_id: null }]))
      .toMatchObject({ result: "not_found", version: null, service_id: missing });
    expect(await serviceRows(s)).toEqual([]);
    expect(await settings(s)).toEqual([]);
  });

  it("a refused confirmation rolls back every choice the command wrote", async () => {
    const s = await studio();
    expect(await asOwner(s, 0, [exempt(s)])).toMatchObject({ result: "no_taxed_service", service_id: null });
    expect(await serviceRows(s)).toEqual([]);
    expect(await settings(s)).toEqual([]);
  });

  it("refuses malformed choices before taking the lock or writing", async () => {
    const s = await studio();
    const tax = await createTax(s);
    for (const bad of [
      { not: "an array" },
      [{ service_id: "not-a-uuid", choice: "exempt", studio_tax_id: null }],
      [{ service_id: s.serviceId, choice: "named_tax", studio_tax_id: null }],
      [{ service_id: s.serviceId, choice: "exempt", studio_tax_id: tax }],
      [{ service_id: s.serviceId, choice: "no_tax_configured", studio_tax_id: null }],
      [exempt(s), taxed(s, tax)],
      ["a string"],
    ]) {
      expect(await asOwner(s, 0, bad)).toMatchObject({ result: "invalid_input" });
    }
    expect(await serviceRows(s)).toEqual([]);
  });

  it("only the studio owner who accepts responsibility can confirm", async () => {
    const s = await studio();
    const other = await studio();
    const tax = await createTax(s);
    const member = await seedMember({ studioId: s.studioId } as never, "tax-setup-member");
    expect(await asUser(member.userId, (q) => setup(q, s, 0, [taxed(s, tax)]))).toMatchObject({ result: "not_owner" });
    await expect(asUser(other.practitionerUserId, (q) => setup(q, s, 0, [taxed(s, tax)]))).rejects.toThrow();
    expect(await asOwner(s, 0, [taxed(s, tax)], false)).toMatchObject({ result: "not_confirmed" });
    expect(await serviceRows(s)).toEqual([]);
  });

  it("runs for authenticated callers only", async () => {
    const r = await adminQuery(
      `select has_function_privilege('anon', p.oid, 'execute') as anon, has_function_privilege('authenticated', p.oid, 'execute') as authed,
              has_function_privilege('service_role', p.oid, 'execute') as service, p.prosecdef as definer
         from pg_proc p where p.oid = 'public.confirm_studio_tax_setup(uuid,integer,jsonb,text,boolean)'::regprocedure`,
    );
    expect(r.rows[0]).toEqual({ anon: false, authed: true, service: false, definer: true });
  });
});
