import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, asRole, asUser, closePool } from "./helpers/harness";
import { cleanupPaymentScenario, seedQuickCheckoutScenario, type PaymentScenario } from "./helpers/payment-seed";
import { useTaxPilot } from "./helpers/tax-pilot";

let restoreTaxMode: () => Promise<void>;
beforeAll(async () => { restoreTaxMode = await useTaxPilot(); });
const ACTOR = randomUUID();
const EMAIL = "support@example.test";
const REG = "123456789RT0001";
const created: string[] = [];
async function studio(opts: { pilot?: boolean } = {}): Promise<PaymentScenario & { serviceId: string }> {
  const s = await seedQuickCheckoutScenario({
    appointmentStatus: "completed",
    withSession: true,
    attempt: "none",
    bookedService: { name: "Synthetic service", priceCents: 10000 },
  });
  created.push(s.studioId);
  if (opts.pilot !== false) {
    await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('studio_taxes', $1) on conflict do nothing`, [s.studioId]);
  }
  return s as PaymentScenario & { serviceId: string };
}
afterAll(async () => {
  for (const id of created) await cleanupPaymentScenario(id).catch(() => undefined);
  await adminQuery(`delete from public.platform_rollout_studios where rollout_key = 'studio_taxes' and studio_id = any($1::uuid[])`, [created]).catch(() => undefined);
  await restoreTaxMode();
  await closePool();
});
type Q = (t: string, p?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
const asOwner = <T,>(s: PaymentScenario, fn: (q: Q) => Promise<T>) => asUser(s.practitionerUserId, fn);
const current = (s: PaymentScenario) =>
  adminQuery(`select * from public.studio_tax_settings where studio_id = $1 order by version desc limit 1`, [s.studioId]).then((r) => r.rows[0]);
const ownerSettings = (s: PaymentScenario, version: number, reg = REG, from = "2027-01-01") =>
  asOwner(s, (q) => q(`select * from public.set_studio_tax_settings($1,$2,$3,$4::date)`, [s.studioId, version, reg, from])).then((r) => r.rows[0]);
const rules = (s: PaymentScenario, version: number, point = "visit_date") =>
  adminQuery(`select * from public.record_studio_tax_rules($1,$2,$3,false,false,'Synthetic accountant','2026-12-07'::date,'REF-1',$4,$5)`,
    [s.studioId, version, point, ACTOR, EMAIL]).then((r) => r.rows[0]);
const service = (s: PaymentScenario & { serviceId: string }, taxable: boolean) =>
  asOwner(s, async (q) => {
    const tax = taxable
      ? (await q(`select * from public.create_studio_tax($1,'Synthetic tax',10000,'2027-01-01'::date,true)`, [s.studioId])).rows[0].studio_tax_id
      : null;
    return (await q(`select * from public.set_studio_tax_service_choice($1,$2,$3,$4,$5)`,
      [s.studioId, s.serviceId, taxable ? "named_tax" : "exempt", tax, taxable ? "exclusive" : null])).rows[0];
  });
const collection = (s: PaymentScenario, version: number, on: boolean) =>
  asOwner(s, (q) => q(`select * from public.set_studio_tax_collection($1,$2,$3)`, [s.studioId, version, on])).then((r) => r.rows[0]);
const active = (s: PaymentScenario) => adminQuery(`select public.studio_tax_active($1) as on`, [s.studioId]).then((r) => r.rows[0].on as boolean);
async function readyStudio() {
  const s = await studio();
  expect(await ownerSettings(s, 0)).toMatchObject({ result: "saved", version: 1 });
  expect(await rules(s, 1)).toMatchObject({ result: "recorded", version: 2 });
  expect(await service(s, true)).toMatchObject({ result: "saved" });
  return s;
}
describe("0432 applies on a fresh chain", () => {
  it("every 0432 check constraint exists once under its own name", async () => {
    const r = await adminQuery(
      `select conrelid::regclass::text as rel, conname from pg_constraint
        where contype = 'c' and conrelid in ('public.studio_tax_settings'::regclass, 'public.visit_bills'::regclass,
          'public.payment_charge_attempts'::regclass, 'public.appointment_settlements'::regclass)
          and (conname like 'studio_tax_settings_%' or conname like '%_tax_check')`);
    const names = r.rows.map((x) => x.conname as string);
    expect(new Set(names).size).toBe(names.length);
    for (const n of ["studio_tax_settings_collection_check", "studio_tax_settings_collection_state_check", "visit_bills_tax_check",
      "payment_charge_attempts_tax_check", "appointment_settlements_tax_check"]) expect(names).toContain(n);
  });
});
describe("0432 settings history and collection", () => {
  it("a studio with nothing configured is inactive, and so is one outside the pilot", async () => {
    const s = await studio({ pilot: false });
    expect(await active(s)).toBe(false);
    expect(await current(s)).toBeUndefined();
  });
  it("collection cannot be turned on before the accountant's rules are recorded", async () => {
    const s = await studio();
    await ownerSettings(s, 0);
    await service(s as PaymentScenario & { serviceId: string }, true);
    expect(await collection(s, 1, true)).toMatchObject({ result: "rules_missing" });
    expect(await active(s)).toBe(false);
  });
  it("collection cannot be turned on while a service is undecided", async () => {
    const s = await studio();
    await ownerSettings(s, 0);
    await rules(s, 1);
    expect(await collection(s, 2, true)).toMatchObject({ result: "services_undecided" });
  });
  it("collection cannot be turned on outside the pilot", async () => {
    const s = await studio({ pilot: false });
    await ownerSettings(s, 0);
    await rules(s, 1);
    await service(s, true);
    expect(await collection(s, 2, true)).toMatchObject({ result: "not_available" });
  });
  it("with everything recorded the owner turns collection on; the accountant fields are support's, copied unchanged", async () => {
    const s = await readyStudio();
    expect(await collection(s, 2, true)).toMatchObject({ result: "on", version: 3 });
    expect(await active(s)).toBe(true);
    const row = await current(s);
    expect(row).toMatchObject({
      version: 3, collection: "on", registration_number: REG,
      tax_point: "visit_date", late_cancellation_fee_taxed: false, no_show_fee_taxed: false, rules_reference: "REF-1",
    });
    const audit = await adminQuery(`select action from public.admin_action_events where studio_id = $1 and target_type = 'studio_tax_settings'`, [s.studioId]);
    expect(audit.rows.map((r) => r.action)).toEqual(["studio_tax_rules_recorded"]);
  });
  it("any later settings change records a new version and turns collection off", async () => {
    const s = await readyStudio();
    await collection(s, 2, true);
    expect(await ownerSettings(s, 3, REG, "2027-02-01")).toMatchObject({ result: "saved", version: 4 });
    expect(await current(s)).toMatchObject({ version: 4, collection: "off", effective_from: expect.anything(), tax_point: "visit_date" });
    expect(await active(s)).toBe(false);
    const versions = await adminQuery(`select version from public.studio_tax_settings where studio_id = $1 order by version`, [s.studioId]);
    expect(versions.rows.map((r) => r.version)).toEqual([1, 2, 3, 4]);
  });
  it("a stale version is refused, so two writers cannot both land", async () => {
    const s = await studio();
    await ownerSettings(s, 0);
    expect(await ownerSettings(s, 0)).toMatchObject({ result: "stale", version: 1 });
    expect(await rules(s, 0)).toMatchObject({ result: "stale" });
  });
  it("refuses a malformed registration number and an owner of another studio", async () => {
    const s = await studio();
    expect(await ownerSettings(s, 0, "12345")).toMatchObject({ result: "invalid_input" });
    const other = await studio();
    await expect(asUser(other.practitionerUserId, (q) =>
      q(`select * from public.set_studio_tax_settings($1,0,$2,'2027-01-01'::date)`, [s.studioId, REG]))).rejects.toThrow();
    for (const call of [
      `select * from public.set_studio_tax_service_choice($1, gen_random_uuid(), 'exempt', null, null)`,
      `select * from public.set_studio_tax_collection($1, 1, true)`,
    ]) {
      await expect(asUser(other.practitionerUserId, (q) => q(call, [s.studioId]))).rejects.toThrow();
    }
    expect(await current(s)).toBeUndefined();
  });
  it("settings history is append-only, even for the service role", async () => {
    const s = await readyStudio();
    await expect(adminQuery(`update public.studio_tax_settings set effective_from = '2027-03-01' where studio_id = $1`, [s.studioId])).rejects.toThrow(/append-only/);
    await expect(adminQuery(`delete from public.studio_tax_settings where studio_id = $1`, [s.studioId])).rejects.toThrow(/append-only/);
  });
  it("the table check refuses collection on without the accountant rules, whatever writes it", async () => {
    const s = await studio();
    await expect(adminQuery(
      `insert into public.studio_tax_settings (studio_id, version, created_by_kind, created_by_practitioner_id,
         registration_number, effective_from, collection, collection_confirmed_by_practitioner_id, collection_confirmed_at)
       values ($1, 1, 'owner', $2, $3, '2027-01-01', 'on', $2, now())`,
      [s.studioId, s.practitionerId, REG])).rejects.toThrow(/studio_tax_settings_collection_state_check/);
  });
});
describe("0432 privileges and RLS", () => {
  it("only the owner reads the studio's settings; another studio's owner sees nothing", async () => {
    const s = await readyStudio();
    const other = await studio();
    const mine = await asOwner(s, (q) => q(`select version from public.studio_tax_settings where studio_id = $1`, [s.studioId]));
    expect(mine.rows).toHaveLength(2);
    const theirs = await asUser(other.practitionerUserId, (q) => q(`select version from public.studio_tax_settings where studio_id = $1`, [s.studioId]));
    expect(theirs.rows).toHaveLength(0);
  });
  it("no client role can write the tables directly", async () => {
    const s = await studio();
    for (const role of ["anon", "authenticated", "service_role"] as const) {
      await expect(asRole(role, (q) => q(`insert into public.studio_tax_services (studio_id, service_id, choice, set_by_practitioner_id) values ($1, $2, 'exempt', $3)`,
        [s.studioId, randomUUID(), s.practitionerId]))).rejects.toThrow(/permission denied/);
    }
  });
  it("the support command is not executable by an authenticated user, and owner commands not by the service role", async () => {
    await expect(asRole("authenticated", (q) => q(`select * from public.record_studio_tax_rules(gen_random_uuid(),0,'visit_date',false,false,'x',current_date,'r',gen_random_uuid(),'a@b.c')`)))
      .rejects.toThrow(/permission denied/);
    await expect(asRole("service_role", (q) => q(`select * from public.set_studio_tax_collection(gen_random_uuid(),1,true)`))).rejects.toThrow(/permission denied/);
    for (const role of ["anon", "authenticated"] as const) {
      await expect(asRole(role, (q) => q(`select public.studio_tax_active(gen_random_uuid())`))).rejects.toThrow(/permission denied/);
    }
  });
});
describe("0432 sale tax columns", () => {
  async function attempt(s: PaymentScenario, cents: number, tax: { settings: string; subtotal: number; tax: number } | null) {
    return adminQuery(
      `insert into public.payment_charge_attempts
         (studio_id, charge_reason, client_id, session_id, appointment_id, created_by_practitioner_id, amount_cents, currency, status, stripe_livemode,
          stripe_account_id, client_payment_method_id, card_authorization_signature_id, tax_settings_id, tax_date, subtotal_cents, tax_cents)
       select $1,'session_payment',$2,$3,$4,$5,$6,'cad','ready',true,'acct_synthetic_live',
          (select id from public.client_payment_methods where client_id=$2 and studio_id=$1 limit 1),
          (select id from public.client_consent_signatures where client_id=$2 and studio_id=$1 order by template_version desc limit 1),
          $7, case when $7::uuid is null then null else date '2027-01-15' end, $8, $9
       returning id`,
      [s.studioId, s.clientId, s.sessionId, s.appointmentId, s.practitionerId, cents, tax?.settings ?? null, tax?.subtotal ?? null, tax?.tax ?? null],
    ).then((r) => r.rows[0].id as string);
  }
  it("an untaxed attempt is written exactly as before", async () => {
    const s = await studio({ pilot: false });
    const id = await attempt(s, 14500, null);
    const row = (await adminQuery(`select amount_cents, tax_settings_id, tax_cents from public.payment_charge_attempts where id = $1`, [id])).rows[0];
    expect(row).toEqual({ amount_cents: 14500, tax_settings_id: null, tax_cents: null });
  });
  it("a taxed attempt must add up: $100 + $13 = $113", async () => {
    const s = await readyStudio();
    const settings = (await current(s)).id;
    const id = await attempt(s, 11300, { settings, subtotal: 10000, tax: 1300 });
    expect(id).toBeTruthy();
    await expect(attempt(s, 11300, { settings, subtotal: 10000, tax: 1200 })).rejects.toThrow(/payment_charge_attempts_tax_check/);
  });
  it("a partial snapshot with a settings id and date but no amounts is refused", async () => {
    const s = await readyStudio();
    const settings = (await current(s)).id;
    await expect(adminQuery(
      `insert into public.payment_charge_attempts
         (studio_id, charge_reason, client_id, session_id, appointment_id, created_by_practitioner_id, amount_cents, currency, status, stripe_livemode,
          stripe_account_id, client_payment_method_id, card_authorization_signature_id, tax_settings_id, tax_date)
       select $1,'session_payment',$2,$3,$4,$5,11300,'cad','ready',true,'acct_synthetic_live',
          (select id from public.client_payment_methods where client_id=$2 and studio_id=$1 limit 1),
          (select id from public.client_consent_signatures where client_id=$2 and studio_id=$1 order by template_version desc limit 1),
          $6, date '2027-01-15'`,
      [s.studioId, s.clientId, s.sessionId, s.appointmentId, s.practitionerId, settings])).rejects.toThrow(/payment_charge_attempts_tax_check/);
    const ids = [s.studioId, s.appointmentId, s.practitionerId, settings];
    if (!ids.every((v) => /^[0-9a-f-]{36}$/.test(v))) throw new Error("ids must be uuids");
    await expect(adminQuery(
      `set local session_replication_role = replica;
       insert into public.visit_bills (studio_id, appointment_id, currency, total_cents, created_by_practitioner_id, tax_settings_id, tax_date)
       values ('${ids[0]}', '${ids[1]}', 'cad', 11300, '${ids[2]}', '${ids[3]}', date '2027-01-15')`)).rejects.toThrow(/visit_bills_tax_check/);
    await expect(adminQuery(
      `set local session_replication_role = replica;
       insert into public.appointment_settlements (studio_id, appointment_id, method, amount_cents, recorded_by_practitioner_id, tax_settings_id, tax_date)
       values ('${ids[0]}', '${ids[1]}', 'paid_cash', 11300, '${ids[2]}', '${ids[3]}', date '2027-01-15')`)).rejects.toThrow(/appointment_settlements_tax_check/);
  });
  it("the tax of a sale never changes after it is recorded", async () => {
    const s = await readyStudio();
    const settings = (await current(s)).id;
    const id = await attempt(s, 11300, { settings, subtotal: 10000, tax: 1300 });
    await expect(adminQuery(`update public.payment_charge_attempts set tax_cents = 0, subtotal_cents = 11300 where id = $1`, [id])).rejects.toThrow(/fixed when the sale is recorded/);
  });
  it("a sale cannot point at another studio's settings", async () => {
    const s = await readyStudio();
    const other = await readyStudio();
    const foreign = (await current(other)).id;
    await expect(attempt(s, 11300, { settings: foreign, subtotal: 10000, tax: 1300 })).rejects.toThrow(/payment_charge_attempts_tax_settings_fk/);
  });
});
