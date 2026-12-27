import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, adminTx, asRole, asUser, closePool, purgeAppointmentAudit, seedMember } from "./helpers/harness";
import { cleanupPaymentScenario, seedQuickCheckoutScenario, type PaymentScenario } from "./helpers/payment-seed";

import { useTaxPilot } from "./helpers/tax-pilot";

let restoreTaxMode: () => Promise<void>;
beforeAll(async () => { restoreTaxMode = await useTaxPilot(); });
const ACTOR = randomUUID();
const EMAIL = "support@example.test";
const REG = "123456789RT0001";
const created: string[] = [];
type Studio = PaymentScenario & { serviceId: string };
type Q = (t: string, p?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;

async function studio(): Promise<Studio> {
  const s = await seedQuickCheckoutScenario({
    appointmentStatus: "completed",
    withSession: true,
    attempt: "none",
    bookedService: { name: "Synthetic service", priceCents: 8000 },
  });
  created.push(s.studioId);
  await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('studio_taxes', $1) on conflict do nothing`, [s.studioId]);
  return s as Studio;
}
afterAll(async () => {
  for (const id of created) await cleanupPaymentScenario(id).catch(() => undefined);
  await adminQuery(`delete from public.platform_rollout_studios where rollout_key = 'studio_taxes' and studio_id = any($1::uuid[])`, [created]).catch(() => undefined);
  await restoreTaxMode();
  await closePool();
});

const asOwner = <T,>(s: PaymentScenario, fn: (q: Q) => Promise<T>) => asUser(s.practitionerUserId, fn);
const createTax = (s: PaymentScenario, label: unknown = "Studio tax", rate: unknown = 10000, from: unknown = "2027-01-01") =>
  asOwner(s, (q) => q(`select * from public.create_studio_tax($1,$2,$3,$4::date,true)`, [s.studioId, label, rate, from])).then((r) => r.rows[0]);
const endTax = (s: PaymentScenario, id: unknown, to: unknown) =>
  asOwner(s, (q) => q(`select * from public.end_studio_tax($1,$2,$3::date)`, [s.studioId, id, to])).then((r) => r.rows[0]);
const withdrawTax = (s: PaymentScenario, id: unknown, userId = s.practitionerUserId) =>
  asUser(userId, (q) => q(`select * from public.withdraw_studio_tax($1,$2)`, [s.studioId, id])).then((r) => r.rows[0]);
const studioToday = (tz: string) =>
  adminQuery(`select to_char((now() at time zone $1)::date, 'YYYY-MM-DD') as d`, [tz]).then((r) => r.rows[0].d as string);
const plusDays = (iso: string, n: number) => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};
const choose = (s: Studio, choice: string, tax: unknown = null, mode: unknown = null) =>
  asOwner(s, (q) => q(`select * from public.set_studio_tax_service_choice($1,$2,$3,$4,$5)`, [s.studioId, s.serviceId, choice, tax, mode])).then((r) => r.rows[0]);
const serviceRow = (s: Studio) =>
  adminQuery(`select choice, studio_tax_id, pricing_mode from public.studio_tax_services where studio_id = $1 and service_id = $2`, [s.studioId, s.serviceId])
    .then((r) => r.rows[0]);
async function cleanupPaymentScenarioKeepingTaxes(studioId: string) {
  await purgeAppointmentAudit(studioId);
  if (!/^[0-9a-f-]{36}$/.test(studioId)) throw new Error("studio id is not a uuid");
  await adminQuery(
    `set local session_replication_role = replica;
     delete from public.payment_refunds where studio_id='${studioId}';
     delete from public.visit_external_payments where studio_id='${studioId}';
     delete from public.visit_bills where studio_id='${studioId}'`,
  );
  for (const table of ["payment_charge_attempts", "client_payment_methods", "client_stripe_customers", "client_consent_signatures",
    "consent_form_templates", "studio_payment_settings", "sessions", "appointments"]) {
    await adminQuery(`delete from public.${table} where studio_id = $1`, [studioId]);
  }
  await adminQuery(`delete from public.studios where id = $1`, [studioId]);
}
const taxRow = (id: unknown) => adminQuery(`select * from public.studio_taxes where id = $1`, [id]).then((r) => r.rows[0]);

describe("0442: Hone picks no rate", () => {
  it("the settings table no longer carries a tax name, rate or studio-wide pricing mode", async () => {
    const r = await adminQuery(
      `select column_name from information_schema.columns where table_schema = 'public' and table_name = 'studio_tax_settings'
          and column_name in ('tax_name', 'rate_milli_pct', 'pricing_mode')`);
    expect(r.rows).toEqual([]);
  });
  it("a new studio has no named tax and no service choice until its owner makes one", async () => {
    const s = await studio();
    expect((await adminQuery(`select count(*)::int as n from public.studio_taxes where studio_id = $1`, [s.studioId])).rows[0].n).toBe(0);
    expect(await serviceRow(s)).toBeUndefined();
  });
  it("saving settings records the registration and start date with no rate", async () => {
    const s = await studio();
    expect(await asOwner(s, (q) => q(`select * from public.set_studio_tax_settings($1,0,$2,'2027-01-01'::date)`, [s.studioId, REG])).then((r) => r.rows[0]))
      .toMatchObject({ result: "saved", version: 1 });
    expect((await adminQuery(`select count(*)::int as n from public.studio_taxes where studio_id = $1`, [s.studioId])).rows[0].n).toBe(0);
  });
});

describe("0442 named taxes", () => {
  it("the owner creates a tax with the studio's own label and rate", async () => {
    const s = await studio();
    const r = await createTax(s, "  Sales tax  ", 9975, "2027-01-01");
    expect(r.result).toBe("created");
    expect(await taxRow(r.studio_tax_id)).toMatchObject({ studio_id: s.studioId, label: "Sales tax", rate_milli_pct: 9975, effective_to: null, ended_at: null });
  });
  it.each([
    ["", 10000, "2027-01-01"],
    ["x".repeat(51), 10000, "2027-01-01"],
    ["Studio tax", 0, "2027-01-01"],
    ["Studio tax", 30001, "2027-01-01"],
    ["Studio tax", null, "2027-01-01"],
    ["Studio tax", 10000, null],
  ])("refuses label %j, rate %j, from %j", async (label, rate, from) => {
    const s = await studio();
    expect(await createTax(s, label, rate, from)).toMatchObject({ result: "invalid_input", studio_tax_id: null });
  });
  it("ending a tax sets its end date once; a second end, or an end before the start, is refused", async () => {
    const s = await studio();
    const { studio_tax_id: id } = await createTax(s);
    expect(await endTax(s, id, "2026-12-31")).toMatchObject({ result: "invalid_input" });
    expect(await endTax(s, id, "2027-06-30")).toMatchObject({ result: "ended" });
    expect(await taxRow(id)).toMatchObject({ effective_to: expect.anything(), ended_by_practitioner_id: s.practitionerId });
    expect(await endTax(s, id, "2027-07-31")).toMatchObject({ result: "already_ended" });
    expect(await endTax(s, randomUUID(), "2027-07-31")).toMatchObject({ result: "not_found" });
  });
  it("a tax is never edited or deleted in place, even by the service role", async () => {
    const s = await studio();
    const { studio_tax_id: id } = await createTax(s);
    for (const sql of [
      `update public.studio_taxes set rate_milli_pct = 13000 where id = $1`,
      `update public.studio_taxes set label = 'Renamed' where id = $1`,
      `update public.studio_taxes set effective_from = '2026-01-01' where id = $1`,
      `delete from public.studio_taxes where id = $1`,
    ]) {
      await expect(adminQuery(sql, [id])).rejects.toThrow(/studio_taxes: a tax is never/);
    }
    await endTax(s, id, "2027-06-30");
    await expect(adminQuery(`update public.studio_taxes set effective_to = '2027-12-31', ended_by_practitioner_id = $2, ended_at = now() where id = $1`,
      [id, s.practitionerId])).rejects.toThrow(/studio_taxes: a tax is never edited/);
    expect(await taxRow(id)).toMatchObject({ label: "Studio tax", rate_milli_pct: 10000 });
  });
  it("a tax cannot be inserted already ended", async () => {
    const s = await studio();
    await expect(adminQuery(
      `insert into public.studio_taxes (studio_id, label, rate_milli_pct, effective_from, effective_to, created_by_practitioner_id, ended_by_practitioner_id, ended_at,
         rate_confirmed_by_practitioner_id, rate_confirmed_at)
       values ($1, 'Studio tax', 10000, '2027-01-01', '2027-06-30', $2, $2, now(), $2, now())`, [s.studioId, s.practitionerId])).rejects.toThrow(/created open/);
  });
});

describe("0442 per-service choice", () => {
  it("records exempt, a named tax added on top, and no tax configured as no row", async () => {
    const s = await studio();
    const { studio_tax_id: id } = await createTax(s);
    expect(await choose(s, "exempt")).toMatchObject({ result: "saved" });
    expect(await serviceRow(s)).toEqual({ choice: "exempt", studio_tax_id: null, pricing_mode: null });
    expect(await choose(s, "named_tax", id, "exclusive")).toMatchObject({ result: "saved" });
    expect(await serviceRow(s)).toEqual({ choice: "named_tax", studio_tax_id: id, pricing_mode: "exclusive" });
    expect(await choose(s, "no_tax_configured")).toMatchObject({ result: "saved" });
    expect(await serviceRow(s)).toBeUndefined();
  });
  it.each([
    ["named_tax", null, "exclusive"],
    ["named_tax", "tax", null],
    ["named_tax", "tax", "added"],
    ["named_tax", "tax", "inclusive"],
    ["exempt", "tax", null],
    ["exempt", null, "exclusive"],
    ["no_tax_configured", "tax", null],
    ["taxable", null, null],
    [null, null, null],
  ])("refuses choice %j with tax %j and mode %j", async (choice, tax, mode) => {
    const s = await studio();
    const { studio_tax_id: id } = await createTax(s);
    expect(await choose(s, choice as string, tax === "tax" ? id : null, mode)).toMatchObject({ result: "invalid_input" });
    expect(await serviceRow(s)).toBeUndefined();
  });
  it("refuses another studio's tax, through the command and directly", async () => {
    const s = await studio();
    const other = await studio();
    const { studio_tax_id: foreign } = await createTax(other);
    expect(await choose(s, "named_tax", foreign, "exclusive")).toMatchObject({ result: "not_found" });
    await expect(adminQuery(
      `insert into public.studio_tax_services (studio_id, service_id, choice, studio_tax_id, pricing_mode, set_by_practitioner_id)
       values ($1, $2, 'named_tax', $3, 'exclusive', $4)`, [s.studioId, s.serviceId, foreign, s.practitionerId])).rejects.toThrow(/studio_tax_services_tax_fk/);
  });
  it("tax is always added on top: the table refuses an included (inclusive) mode, whatever writes it (Sam)", async () => {
    const s = await studio();
    const { studio_tax_id: id } = await createTax(s);
    await expect(adminQuery(
      `insert into public.studio_tax_services (studio_id, service_id, choice, studio_tax_id, pricing_mode, set_by_practitioner_id)
       values ($1, $2, 'named_tax', $3, 'inclusive', $4)`, [s.studioId, s.serviceId, id, s.practitionerId])).rejects.toThrow(/studio_tax_services_pricing_mode_check/);
    expect(await serviceRow(s)).toBeUndefined();
  });
  it("the table refuses a named tax without its tax or mode, whatever writes it", async () => {
    const s = await studio();
    await expect(adminQuery(
      `insert into public.studio_tax_services (studio_id, service_id, choice, set_by_practitioner_id) values ($1, $2, 'named_tax', $3)`,
      [s.studioId, s.serviceId, s.practitionerId])).rejects.toThrow(/studio_tax_services_choice_shape_check/);
  });
});

describe("0499 atomic tax availability", () => {
  it("serializes an owner enable with All and refuses implicit collection while allowing emergency Off", async () => {
    const s = await studio();
    await adminQuery("update public.services set active = false where studio_id = $1 and id <> $2", [s.studioId, s.serviceId]);
    const tax = await createTax(s, "Owner tax", 13000, "2099-01-01");
    await choose(s, "named_tax", tax.studio_tax_id, "exclusive");
    const mode = async (q: Q, value: string) => (await q(
      "select public.set_platform_rollout_mode('studio_taxes',$1,$2,$3) as result", [value, ACTOR, EMAIL],
    )).rows[0].result;
    await asOwner(s, async q => {
      expect((await q("select * from public.confirm_studio_tax_collection($1,0,null,true)", [s.studioId])).rows[0].result).toBe("on");
      await expect(adminTx(async other => {
        await other("set local lock_timeout='300ms'");
        return mode(other, "all");
      })).rejects.toMatchObject({ code: "55P03" });
    });
    try {
      await adminTx(async q => {
        await q("savepoint before_rollout");
        expect(await mode(q, "all")).toBe("collection_enabled");
        expect((await q("select mode from public.platform_rollouts where key='studio_taxes'")).rows[0].mode).toBe("pilot");
        expect(await mode(q, "off")).toBe("changed");
        expect((await q("select public.studio_tax_active($1) as active", [s.studioId])).rows[0].active).toBe(false);
        await q("rollback to savepoint before_rollout");
      });
    } finally {
      await asOwner(s, q => q("select * from public.set_studio_tax_collection($1,3,false)", [s.studioId]));
    }
  });
});

describe("0498 owner confirmation", () => {
  it("binds confirmation to the owner, studio and version and preserves the snapshot on disable", async () => {
    const s = await studio();
    const other = await studio();
    const member = await seedMember({ studioId: s.studioId } as never, "tax-confirm-member");
    const confirm = (user = s.practitionerUserId, accepted = true) => asUser(user, (q) =>
      q("select * from public.confirm_studio_tax_collection($1,0,null,$2)", [s.studioId, accepted])).then((r) => r.rows[0]);
    await adminQuery("update public.services set active = false where studio_id = $1 and id <> $2", [s.studioId, s.serviceId]);
    const tax = await createTax(s, "Owner tax", 13000, "2099-01-01");
    await choose(s, "named_tax", tax.studio_tax_id, "exclusive");
    expect(await confirm(member.userId)).toMatchObject({ result: "not_owner" });
    await expect(confirm(other.practitionerUserId)).rejects.toThrow();
    expect(await confirm(s.practitionerUserId, false)).toMatchObject({ result: "not_confirmed" });
    expect(await confirm()).toMatchObject({ result: "on", version: 3 });
    expect(await confirm()).toMatchObject({ result: "stale" });
    const read = () => adminQuery("select * from public.studio_tax_settings where studio_id=$1 and version=3", [s.studioId]).then(r => r.rows[0]);
    const original = await read();
    expect(original).toMatchObject({ registration_number: null, collection: "on", rules_recorded_by_user_id: s.practitionerUserId,
      collection_confirmed_by_practitioner_id: s.practitionerId, rules_reference: "owner-responsibility-v1" });
    expect(await asOwner(s, q => q("select * from public.set_studio_tax_collection($1,3,false)", [s.studioId])).then(r => r.rows[0]))
      .toMatchObject({ result: "off", version: 4 });
    expect(await read()).toEqual(original);
  });
});

describe("0442 collection", () => {
  it("collection cannot be turned on when every decided service is exempt", async () => {
    const s = await studio();
    await asOwner(s, (q) => q(`select * from public.set_studio_tax_settings($1,0,$2,'2027-01-01'::date)`, [s.studioId, REG]));
    await adminQuery(`select * from public.record_studio_tax_rules($1,1,'visit_date',false,false,'Synthetic accountant','2026-12-07'::date,'REF-1',$2,$3)`,
      [s.studioId, ACTOR, EMAIL]);
    await adminQuery(`update public.services set active = false where studio_id = $1 and id <> $2`, [s.studioId, s.serviceId]);
    await choose(s, "exempt");
    const on = () => asOwner(s, (q) => q(`select * from public.set_studio_tax_collection($1,2,true)`, [s.studioId])).then((r) => r.rows[0]);
    expect(await on()).toMatchObject({ result: "no_taxed_service" });
    const { studio_tax_id: id } = await createTax(s);
    await choose(s, "named_tax", id, "exclusive");
    expect(await on()).toMatchObject({ result: "on", version: 3 });
  });
  it("a tax whose start date is still in the future unlocks the switch (Sam, 7 Dec)", async () => {
    const s = await studio();
    const start = (await adminQuery(`select (current_date + 30)::text as d`)).rows[0].d as string;
    await asOwner(s, (q) => q(`select * from public.set_studio_tax_settings($1,0,$2,$3::date)`, [s.studioId, REG, start]));
    await adminQuery(`select * from public.record_studio_tax_rules($1,1,'visit_date',false,false,'Synthetic accountant','2026-12-07'::date,'REF-1',$2,$3)`,
      [s.studioId, ACTOR, EMAIL]);
    await adminQuery(`update public.services set active = false where studio_id = $1 and id <> $2`, [s.studioId, s.serviceId]);
    const { studio_tax_id: id } = await createTax(s, "Studio tax", 10000, start);
    expect(await choose(s, "named_tax", id, "exclusive")).toMatchObject({ result: "saved" });
    expect(await asOwner(s, (q) => q(`select * from public.set_studio_tax_collection($1,2,true)`, [s.studioId])).then((r) => r.rows[0]))
      .toMatchObject({ result: "on", version: 3 });
  });
  it("collection counts only services whose named tax has not ended", async () => {
    const s = await studio();
    await asOwner(s, (q) => q(`select * from public.set_studio_tax_settings($1,0,$2,'2020-01-01'::date)`, [s.studioId, REG]));
    await adminQuery(`select * from public.record_studio_tax_rules($1,1,'visit_date',false,false,'Synthetic accountant','2026-12-07'::date,'REF-1',$2,$3)`,
      [s.studioId, ACTOR, EMAIL]);
    await adminQuery(`update public.services set active = false where studio_id = $1 and id <> $2`, [s.studioId, s.serviceId]);
    const { studio_tax_id: id } = await createTax(s, "Studio tax", 10000, "2020-01-01");
    expect(await choose(s, "named_tax", id, "exclusive")).toMatchObject({ result: "saved" });
    expect(await endTax(s, id, "2020-12-31")).toMatchObject({ result: "ended" });
    const on = () => asOwner(s, (q) => q(`select * from public.set_studio_tax_collection($1,2,true)`, [s.studioId])).then((r) => r.rows[0]);
    expect(await on()).toMatchObject({ result: "no_taxed_service" });
  });
});

describe("0442 ended taxes and studio erasure", () => {
  it("a service cannot be pointed at a tax whose end date has passed; one ending today is still in effect", async () => {
    const s = await studio();
    const { studio_tax_id: past } = await createTax(s, "Old tax", 10000, "2020-01-01");
    await endTax(s, past, "2020-12-31");
    expect(await choose(s, "named_tax", past, "exclusive")).toMatchObject({ result: "tax_ended" });
    expect(await serviceRow(s)).toBeUndefined();
    const { studio_tax_id: today } = await createTax(s, "Current tax", 10000, "2020-01-01");
    const day = (await adminQuery(`select current_date::text as d`)).rows[0].d as string;
    await endTax(s, today, day);
    expect(await choose(s, "named_tax", today, "exclusive")).toMatchObject({ result: "saved" });
  });
  it("'ended' is judged by the studio's own date, near midnight on both sides of UTC", async () => {
    // Kiritimati (UTC+14) is a day ahead of UTC for most hours, Pago Pago (UTC-11) a day behind for the rest, so at any
    // instant one of the two pairs below disagrees with UTC's current_date.
    const east = await studio();
    const west = await studio();
    await adminQuery(`update public.studios set timezone = 'Pacific/Kiritimati' where id = $1`, [east.studioId]);
    await adminQuery(`update public.studios set timezone = 'Pacific/Pago_Pago' where id = $1`, [west.studioId]);
    const eastYesterday = plusDays(await studioToday("Pacific/Kiritimati"), -1);
    const westToday = await studioToday("Pacific/Pago_Pago");
    const { studio_tax_id: endedEast } = await createTax(east, "Studio tax", 10000, "2020-01-01");
    await endTax(east, endedEast, eastYesterday);
    const { studio_tax_id: lastDayWest } = await createTax(west, "Studio tax", 10000, "2020-01-01");
    await endTax(west, lastDayWest, westToday);
    expect(await choose(east, "named_tax", endedEast, "exclusive")).toMatchObject({ result: "tax_ended" });
    expect(await choose(west, "named_tax", lastDayWest, "exclusive")).toMatchObject({ result: "saved" });
  });
  it("collection counts a tax as ended by the studio's own date, near midnight on both sides of UTC", async () => {
    const ready = async (tz: string, to: (today: string) => string) => {
      const s = await studio();
      await adminQuery(`update public.studios set timezone = $2 where id = $1`, [s.studioId, tz]);
      await asOwner(s, (q) => q(`select * from public.set_studio_tax_settings($1,0,$2,'2020-01-01'::date)`, [s.studioId, REG]));
      await adminQuery(`select * from public.record_studio_tax_rules($1,1,'visit_date',false,false,'Synthetic accountant','2026-12-07'::date,'REF-1',$2,$3)`,
        [s.studioId, ACTOR, EMAIL]);
      await adminQuery(`update public.services set active = false where studio_id = $1 and id <> $2`, [s.studioId, s.serviceId]);
      const { studio_tax_id: id } = await createTax(s, "Studio tax", 10000, "2020-01-01");
      expect(await choose(s, "named_tax", id, "exclusive")).toMatchObject({ result: "saved" });
      expect(await endTax(s, id, to(await studioToday(tz)))).toMatchObject({ result: "ended" });
      return asOwner(s, (q) => q(`select * from public.set_studio_tax_collection($1,2,true)`, [s.studioId])).then((r) => r.rows[0]);
    };
    expect(await ready("Pacific/Kiritimati", (today) => plusDays(today, -1))).toMatchObject({ result: "no_taxed_service" });
    expect(await ready("Pacific/Pago_Pago", (today) => today)).toMatchObject({ result: "on" });
  });
  it("a studio with no timezone treats a tax with an end date as ended when choosing", async () => {
    const s = await studio();
    const { studio_tax_id: id } = await createTax(s, "Studio tax", 10000, "2020-01-01");
    await endTax(s, id, "2999-12-31");
    await adminQuery(`update public.studios set timezone = null where id = $1`, [s.studioId]);
    expect(await choose(s, "named_tax", id, "exclusive")).toMatchObject({ result: "tax_ended" });
  });
  it("a studio with no timezone treats a tax with an end date as ended when turning collection on (review P3)", async () => {
    const s = await studio();
    await asOwner(s, (q) => q(`select * from public.set_studio_tax_settings($1,0,$2,'2020-01-01'::date)`, [s.studioId, REG]));
    await adminQuery(`select * from public.record_studio_tax_rules($1,1,'visit_date',false,false,'Synthetic accountant','2026-12-07'::date,'REF-1',$2,$3)`,
      [s.studioId, ACTOR, EMAIL]);
    await adminQuery(`update public.services set active = false where studio_id = $1 and id <> $2`, [s.studioId, s.serviceId]);
    const { studio_tax_id: id } = await createTax(s, "Studio tax", 10000, "2020-01-01");
    expect(await choose(s, "named_tax", id, "exclusive")).toMatchObject({ result: "saved" });
    expect(await endTax(s, id, "2999-12-31")).toMatchObject({ result: "ended" });
    const on = () => asOwner(s, (q) => q(`select * from public.set_studio_tax_collection($1,2,true)`, [s.studioId])).then((r) => r.rows[0]);
    await adminQuery(`update public.studios set timezone = null where id = $1`, [s.studioId]);
    expect(await on()).toEqual({ result: "no_taxed_service", version: 2 });
    await adminQuery(`update public.studios set timezone = 'America/Toronto' where id = $1`, [s.studioId]);
    expect(await on()).toEqual({ result: "on", version: 3 });
  });
  it("deleting a studio removes its taxes, service choices and settings; a direct delete is still refused", async () => {
    const s = await studio();
    await asOwner(s, (q) => q(`select * from public.set_studio_tax_settings($1,0,$2,'2027-01-01'::date)`, [s.studioId, REG]));
    const { studio_tax_id: id } = await createTax(s);
    await choose(s, "named_tax", id, "exclusive");
    await expect(adminQuery(`delete from public.studio_taxes where id = $1`, [id])).rejects.toThrow(/never deleted/);
    await cleanupPaymentScenarioKeepingTaxes(s.studioId);
    expect((await adminQuery(`select count(*)::int as n from public.studio_taxes where studio_id = $1`, [s.studioId])).rows[0].n).toBe(0);
    expect((await adminQuery(`select count(*)::int as n from public.studio_tax_services where studio_id = $1`, [s.studioId])).rows[0].n).toBe(0);
    expect((await adminQuery(`select count(*)::int as n from public.studio_tax_settings where studio_id = $1`, [s.studioId])).rows[0].n).toBe(0);
  });
});

describe("0442 registration by country (Sam, 7 Dec G2)", () => {
  const settings = (s: PaymentScenario, version: number, reg: unknown) =>
    asOwner(s, (q) => q(`select * from public.set_studio_tax_settings($1,$2,$3,'2027-01-01'::date)`, [s.studioId, version, reg])).then((r) => r.rows[0]);
  const makeUs = async (s: PaymentScenario) => {
    // The scenario already holds a Stripe account, so the protected command refuses a country change; set the fixture row directly.
    await adminQuery(`set local session_replication_role = replica; update public.studio_payment_jurisdictions set payment_country = 'US', payment_currency = 'usd' where studio_id = '${s.studioId}'`);
    expect((await adminQuery(`select payment_country from public.studio_payment_jurisdictions where studio_id = $1`, [s.studioId])).rows[0])
      .toEqual({ payment_country: "US" });
  };
  it("accepts an omitted Canadian registration and never stores a placeholder", async () => {
    const s = await studio();
    expect(await settings(s, 0, null)).toMatchObject({ result: "saved", version: 1 });
    expect(await settings(s, 1, "   ")).toMatchObject({ result: "saved", version: 2 });
    expect((await adminQuery("select registration_number from public.studio_tax_settings where studio_id=$1", [s.studioId])).rows)
      .toEqual([{ registration_number: null }, { registration_number: null }]);
  });
  it("a supplied Canadian GST/HST number must be valid", async () => {
    const s = await studio();
    for (const bad of ["12345", "123456789RT00011", "x".repeat(20)]) {
      expect(await settings(s, 0, bad)).toMatchObject({ result: "invalid_input" });
    }
    expect(await settings(s, 0, "123 456 789 rt 0001")).toMatchObject({ result: "saved", version: 1 });
    expect((await adminQuery(`select registration_number from public.studio_tax_settings where studio_id = $1 and version = 1`, [s.studioId])).rows[0])
      .toEqual({ registration_number: REG });
  });
  it("a US studio may give no permit, or a free-text state permit of up to 50 characters", async () => {
    const s = await studio();
    await makeUs(s);
    expect(await settings(s, 0, null)).toMatchObject({ result: "saved", version: 1 });
    expect(await settings(s, 1, "  ")).toMatchObject({ result: "saved", version: 2 });
    expect(await settings(s, 2, "x".repeat(51))).toMatchObject({ result: "invalid_input" });
    expect(await settings(s, 2, " NY sales tax permit 12-3456789 ")).toMatchObject({ result: "saved", version: 3 });
    const rows = (await adminQuery(`select version, registration_number from public.studio_tax_settings where studio_id = $1 order by version`, [s.studioId])).rows;
    expect(rows).toEqual([
      { version: 1, registration_number: null },
      { version: 2, registration_number: null },
      { version: 3, registration_number: "NY sales tax permit 12-3456789" },
    ]);
  });
  it("a studio with no payment country cannot save tax settings", async () => {
    const s = await studio();
    await adminQuery(`set local session_replication_role = replica; delete from public.studio_payment_jurisdictions where studio_id = '${s.studioId}'`);
    expect(await settings(s, 0, REG)).toMatchObject({ result: "jurisdiction_missing" });
  });
  it("a US studio can turn collection on without a permit; the table refuses a malformed supplied Canadian number", async () => {
    const s = await studio();
    await makeUs(s);
    expect(await settings(s, 0, null)).toMatchObject({ result: "saved", version: 1 });
    await adminQuery(`select * from public.record_studio_tax_rules($1,1,'visit_date',false,false,'Synthetic accountant','2026-12-07'::date,'REF-1',$2,$3)`,
      [s.studioId, ACTOR, EMAIL]);
    await adminQuery(`update public.services set active = false where studio_id = $1 and id <> $2`, [s.studioId, (s as Studio).serviceId]);
    const { studio_tax_id: id } = await createTax(s, "Sales tax", 8875, "2026-01-01");
    expect(await choose(s as Studio, "named_tax", id, "exclusive")).toMatchObject({ result: "saved" });
    expect(await asOwner(s, (q) => q(`select * from public.set_studio_tax_collection($1,2,true)`, [s.studioId])).then((r) => r.rows[0]))
      .toMatchObject({ result: "on" });
    const ca = await studio();
    await expect(adminQuery(
      `insert into public.studio_tax_settings (studio_id, version, created_by_kind, created_by_practitioner_id, registration_number, effective_from, collection)
       values ($1, 1, 'owner', $2, 'not a number', '2027-01-01', 'off')`, [ca.studioId, ca.practitionerId])).rejects.toThrow(/registration/);
    await expect(adminQuery(
      `insert into public.studio_tax_settings (studio_id, version, created_by_kind, created_by_practitioner_id, registration_number, effective_from,
         tax_point, late_cancellation_fee_taxed, no_show_fee_taxed, rules_confirmed_by, rules_confirmed_on, rules_reference, rules_recorded_by_user_id,
         collection, collection_confirmed_by_practitioner_id, collection_confirmed_at)
       values ($1, 1, 'owner', $2, 'invalid', '2027-01-01', 'visit_date', false, false, 'Synthetic accountant', '2026-12-07', 'REF-1', $3, 'on', $2, now())`,
      [ca.studioId, ca.practitionerId, ACTOR])).rejects.toThrow(/registration/);
  });
  it("a US permit is trimmed of tabs and newlines too, and the table refuses untrimmed whitespace (review P3)", async () => {
    const s = await studio();
    await makeUs(s);
    expect(await settings(s, 0, "\t TX permit 42\r\n")).toMatchObject({ result: "saved", version: 1 });
    expect((await adminQuery(`select registration_number from public.studio_tax_settings where studio_id = $1 and version = 1`, [s.studioId])).rows[0])
      .toEqual({ registration_number: "TX permit 42" });
    await expect(adminQuery(
      `insert into public.studio_tax_settings (studio_id, version, created_by_kind, created_by_practitioner_id, registration_number, effective_from, collection)
       values ($1, 2, 'owner', $2, E'TX permit 42\\n', '2027-01-01', 'off')`, [s.studioId, s.practitionerId])).rejects.toThrow(/registration_number_check/);
  });
  it("after the payment country changes from US to CA, collection can still be turned off but never on without a business number (review P2)", async () => {
    const s = await studio();
    await makeUs(s);
    expect(await settings(s, 0, "TX permit 42")).toMatchObject({ result: "saved", version: 1 });
    await adminQuery(`select * from public.record_studio_tax_rules($1,1,'visit_date',false,false,'Synthetic accountant','2026-12-07'::date,'REF-1',$2,$3)`,
      [s.studioId, ACTOR, EMAIL]);
    await adminQuery(`update public.services set active = false where studio_id = $1 and id <> $2`, [s.studioId, (s as Studio).serviceId]);
    const { studio_tax_id: id } = await createTax(s, "Sales tax", 8875, "2026-01-01");
    expect(await choose(s as Studio, "named_tax", id, "exclusive")).toMatchObject({ result: "saved" });
    const collection = (version: number, on: boolean) =>
      asOwner(s, (q) => q(`select * from public.set_studio_tax_collection($1,$2,$3)`, [s.studioId, version, on])).then((r) => r.rows[0]);
    expect(await collection(2, true)).toMatchObject({ result: "on", version: 3 });
    await adminQuery(`set local session_replication_role = replica; update public.studio_payment_jurisdictions set payment_country = 'CA', payment_currency = 'cad' where studio_id = '${s.studioId}'`);

    expect(await collection(3, false)).toEqual({ result: "off", version: 4 });
    expect(await collection(4, true)).toEqual({ result: "settings_missing", version: 4 });
    expect(await adminQuery(`select * from public.record_studio_tax_rules($1,4,'visit_date',false,false,'Synthetic accountant','2026-12-07'::date,'REF-2',$2,$3)`,
      [s.studioId, ACTOR, EMAIL]).then((r) => r.rows[0])).toEqual({ result: "recorded", version: 5 });
    expect(await collection(5, true)).toEqual({ result: "settings_missing", version: 5 });
    await expect(adminQuery(
      `insert into public.studio_tax_settings (studio_id, version, created_by_kind, created_by_practitioner_id, registration_number, effective_from,
         tax_point, late_cancellation_fee_taxed, no_show_fee_taxed, rules_confirmed_by, rules_confirmed_on, rules_reference, rules_recorded_by_user_id,
         collection, collection_confirmed_by_practitioner_id, collection_confirmed_at)
       values ($1, 6, 'owner', $2, 'TX permit 42', '2027-01-01', 'visit_date', false, false, 'Synthetic accountant', '2026-12-07', 'REF-2', $3, 'on', $2, now())`,
      [s.studioId, s.practitionerId, ACTOR])).rejects.toThrow(/registration/);
    await expect(adminQuery(
      `insert into public.studio_tax_settings (studio_id, version, created_by_kind, created_by_practitioner_id, registration_number, effective_from, collection)
       values ($1, 6, 'owner', $2, 'TX permit 43', '2027-01-01', 'off')`, [s.studioId, s.practitionerId])).rejects.toThrow(/registration/);
    expect((await adminQuery(`select version, collection, registration_number from public.studio_tax_settings where studio_id = $1 and version >= 3 order by version`,
      [s.studioId])).rows).toEqual([
      { version: 3, collection: "on", registration_number: "TX permit 42" },
      { version: 4, collection: "off", registration_number: "TX permit 42" },
      { version: 5, collection: "off", registration_number: "TX permit 42" },
    ]);

    expect(await settings(s, 5, "TX permit 42")).toMatchObject({ result: "invalid_input" });
    expect(await settings(s, 5, REG)).toMatchObject({ result: "saved", version: 6 });
    expect(await collection(6, true)).toEqual({ result: "on", version: 7 });
  });
});

describe("0442 a rate is confirmed by the owner before it is stored (Sam, 7 Dec (b))", () => {
  it("refuses to store a rate the owner has not confirmed", async () => {
    const s = await studio();
    for (const confirmed of [false, null]) {
      expect(await asOwner(s, (q) => q(`select * from public.create_studio_tax($1,'HST',13000,'2027-01-01'::date,$2)`, [s.studioId, confirmed])).then((r) => r.rows[0]))
        .toEqual({ result: "not_confirmed", studio_tax_id: null });
    }
    expect((await adminQuery(`select count(*)::int as n from public.studio_taxes where studio_id = $1`, [s.studioId])).rows[0].n).toBe(0);
  });
  it("records who confirmed the rate and when, on every stored tax", async () => {
    const s = await studio();
    const { studio_tax_id: id } = await createTax(s, "HST", 13000, "2027-01-01");
    const row = await taxRow(id);
    expect(row.rate_confirmed_by_practitioner_id).toBe(s.practitionerId);
    expect(row.rate_confirmed_at).toBeInstanceOf(Date);
  });
  it("a row cannot exist without a confirmation, and the confirmation is never edited", async () => {
    const s = await studio();
    await expect(adminQuery(
      `insert into public.studio_taxes (studio_id, label, rate_milli_pct, effective_from, created_by_practitioner_id) values ($1, 'x', 1, '2027-01-01', $2)`,
      [s.studioId, s.practitionerId])).rejects.toThrow(/rate_confirmed|null value/);
    const { studio_tax_id: id } = await createTax(s, "HST", 13000, "2027-01-01");
    // Each update also sets a valid end, the one change the guard allows, so only the confirmation edit is refused.
    const end = `effective_to = '2027-02-01', ended_by_practitioner_id = $2, ended_at = now()`;
    await expect(adminQuery(`update public.studio_taxes set ${end}, rate_confirmed_at = now() - interval '1 day' where id = $1`, [id, s.practitionerId]))
      .rejects.toThrow(/studio_taxes: a tax is never edited/);
    const member = await seedMember({ studioId: s.studioId } as never, "tax-confirmer");
    await expect(adminQuery(`update public.studio_taxes set ${end}, rate_confirmed_by_practitioner_id = $3 where id = $1`, [id, s.practitionerId, member.practitionerId]))
      .rejects.toThrow(/studio_taxes: a tax is never edited/);
    await adminQuery(`update public.studio_taxes set ${end} where id = $1`, [id, s.practitionerId]);
  });
});

describe("0442 withdrawing a tax that has not started (HON-137 slice B)", () => {
  it("the owner withdraws a tax whose start date is after today in the studio's timezone; the row is gone", async () => {
    const s = await studio();
    const { studio_tax_id: id } = await createTax(s, "Studio tax", 10000, "2099-01-01");
    expect(await withdrawTax(s, id)).toEqual({ result: "withdrawn" });
    expect(await taxRow(id)).toBeUndefined();
  });
  it("a tax starting today can still be withdrawn on its start day (review P3)", async () => {
    const s = await studio();
    await adminQuery(`update public.studios set timezone = 'America/Toronto' where id = $1`, [s.studioId]);
    const { studio_tax_id: id } = await createTax(s, "Studio tax", 10000, await studioToday("America/Toronto"));
    expect(await withdrawTax(s, id)).toEqual({ result: "withdrawn" });
    expect(await taxRow(id)).toBeUndefined();
  });
  it("a tax that started yesterday or earlier is refused and kept", async () => {
    const s = await studio();
    await adminQuery(`update public.studios set timezone = 'America/Toronto' where id = $1`, [s.studioId]);
    const today = await studioToday("America/Toronto");
    for (const from of [plusDays(today, -1), plusDays(today, -30)]) {
      const { studio_tax_id: id } = await createTax(s, "Studio tax", 10000, from);
      expect(await withdrawTax(s, id)).toEqual({ result: "started" });
      expect(await taxRow(id)).toMatchObject({ effective_from: expect.anything() });
    }
  });
  it("judges 'started' by the studio's own date, not UTC's", async () => {
    const east = await studio();
    const west = await studio();
    await adminQuery(`update public.studios set timezone = 'Pacific/Kiritimati' where id = $1`, [east.studioId]);
    await adminQuery(`update public.studios set timezone = 'Pacific/Pago_Pago' where id = $1`, [west.studioId]);
    const eastYesterday = plusDays(await studioToday("Pacific/Kiritimati"), -1);
    const { studio_tax_id: eastTax } = await createTax(east, "Studio tax", 10000, eastYesterday);
    const { studio_tax_id: westTax } = await createTax(west, "Studio tax", 10000, eastYesterday);
    expect(await withdrawTax(east, eastTax)).toEqual({ result: "started" });
    expect(await withdrawTax(west, westTax)).toEqual({ result: "withdrawn" });
  });
  it("a studio with no timezone refuses the withdraw, and the guard refuses a marked delete (review P3)", async () => {
    const s = await studio();
    const { studio_tax_id: id } = await createTax(s, "Studio tax", 10000, "2099-01-01");
    await adminQuery(`update public.studios set timezone = null where id = $1`, [s.studioId]);
    expect(await withdrawTax(s, id)).toEqual({ result: "started" });
    if (!/^[0-9a-f-]{36}$/.test(String(id))) throw new Error("tax id is not a uuid");
    await expect(adminQuery(
      `select set_config('hone.withdraw_studio_tax', '${id}', true); delete from public.studio_taxes where id = '${id}'`,
    )).rejects.toThrow(/studio_taxes: a tax is never/);
    expect(await taxRow(id)).toMatchObject({ label: "Studio tax" });
  });
  it("a practitioner who is not the owner, or another studio's owner, cannot withdraw it", async () => {
    const s = await studio();
    const other = await studio();
    const member = await seedMember({ studioId: s.studioId } as never, "tax-member");
    const { studio_tax_id: id } = await createTax(s, "Studio tax", 10000, "2099-01-01");
    expect(await withdrawTax(s, id, member.userId)).toEqual({ result: "not_owner" });
    await expect(withdrawTax(s, id, other.practitionerUserId)).rejects.toThrow();
    expect(await taxRow(id)).toMatchObject({ label: "Studio tax" });
  });
  it("a tax a service is pointed at is refused until the service changes", async () => {
    const s = await studio();
    const { studio_tax_id: id } = await createTax(s, "Studio tax", 10000, "2099-01-01");
    await choose(s, "named_tax", id, "exclusive");
    expect(await withdrawTax(s, id)).toEqual({ result: "in_use" });
    await choose(s, "exempt");
    expect(await withdrawTax(s, id)).toEqual({ result: "withdrawn" });
  });
  it("an unknown or another studio's tax is not found", async () => {
    const s = await studio();
    const other = await studio();
    const { studio_tax_id: otherTax } = await createTax(other, "Studio tax", 10000, "2099-01-01");
    expect(await withdrawTax(s, randomUUID())).toEqual({ result: "not_found" });
    expect(await withdrawTax(s, otherTax)).toEqual({ result: "not_found" });
    expect(await taxRow(otherTax)).toMatchObject({ label: "Studio tax" });
  });
  it("a direct delete of a future tax is still refused, even by the service role", async () => {
    const s = await studio();
    const { studio_tax_id: id } = await createTax(s, "Studio tax", 10000, "2099-01-01");
    await expect(adminQuery(`delete from public.studio_taxes where id = $1`, [id])).rejects.toThrow(/studio_taxes: a tax is never/);
    expect(await taxRow(id)).toMatchObject({ label: "Studio tax" });
  });
});

describe("0442 privileges and RLS", () => {
  it("only the owner reads the studio's taxes; another studio's owner sees nothing", async () => {
    const s = await studio();
    const other = await studio();
    await createTax(s);
    const read = (who: PaymentScenario) =>
      asUser(who.practitionerUserId, (q) => q(`select label from public.studio_taxes where studio_id = $1`, [s.studioId])).then((r) => r.rows);
    expect(await read(s)).toEqual([{ label: "Studio tax" }]);
    expect(await read(other)).toEqual([]);
  });
  it("another studio's owner cannot create, end or choose a tax for this studio", async () => {
    const s = await studio();
    const other = await studio();
    const { studio_tax_id: id } = await createTax(s);
    for (const [sql, params] of [
      [`select * from public.create_studio_tax($1,'Studio tax',10000,'2027-01-01'::date,true)`, [s.studioId]],
      [`select * from public.end_studio_tax($1,$2,'2027-06-30'::date)`, [s.studioId, id]],
      [`select * from public.set_studio_tax_service_choice($1,$2,'exempt',null,null)`, [s.studioId, s.serviceId]],
    ] as const) {
      await expect(asUser(other.practitionerUserId, (q) => q(sql, [...params]))).rejects.toThrow();
    }
    expect(await taxRow(id)).toMatchObject({ effective_to: null });
    expect(await serviceRow(s)).toBeUndefined();
  });
  it("no client role writes studio_taxes directly", async () => {
    const s = await studio();
    for (const role of ["anon", "authenticated", "service_role"] as const) {
      await expect(asRole(role, (q) => q(
        `insert into public.studio_taxes (studio_id, label, rate_milli_pct, effective_from, created_by_practitioner_id, rate_confirmed_by_practitioner_id, rate_confirmed_at) values ($1, 'x', 1, '2027-01-01', $2, $2, now())`,
        [s.studioId, s.practitionerId]))).rejects.toThrow(/permission denied/);
    }
  });
  it("the owner commands are not executable by anon or the service role", async () => {
    for (const role of ["anon", "service_role"] as const) {
      for (const sql of [
        `select * from public.create_studio_tax(gen_random_uuid(),'x',1,current_date,true)`,
        `select * from public.end_studio_tax(gen_random_uuid(),gen_random_uuid(),current_date)`,
        `select * from public.withdraw_studio_tax(gen_random_uuid(),gen_random_uuid())`,
        `select * from public.set_studio_tax_service_choice(gen_random_uuid(),gen_random_uuid(),'exempt',null,null)`,
        `select * from public.set_studio_tax_settings(gen_random_uuid(),0,'123456789RT0001',current_date)`,
      ]) {
        await expect(asRole(role, (q) => q(sql))).rejects.toThrow(/permission denied/);
      }
    }
  });
});
