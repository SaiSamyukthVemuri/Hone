import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, asRole, closePool, seedMember, seedStudio, type SeededStudio } from "./helpers/harness";
import { cleanupPaymentScenario, seedEligibleQuickCheckoutScenario } from "./helpers/payment-seed";

// 0666: the owner of a studio without a card payment opens the 0.5% fee alone, and the first payment carries it. Source contract: tests/migrations/platform-fee-self-service-0666.test.ts.
const scenarios: string[] = [];
const VERSION = "2027-01-01";
type Payer = { studioId: string; practitionerId: string; attemptId: string };
async function newStudio(country: "US" | "CA", cents = 10000): Promise<Payer> {
  const sc = await seedEligibleQuickCheckoutScenario({ attempt: "ready", country });
  scenarios.push(sc.studioId);
  const attemptId = (await adminQuery("select id from public.payment_charge_attempts where studio_id=$1", [sc.studioId])).rows[0].id as string;
  await adminQuery(`do $$ begin set local session_replication_role = replica; update public.payment_charge_attempts a set amount_cents = ${cents}, stripe_livemode = true,
    stripe_account_id = coalesce(a.stripe_account_id, (select p.stripe_account_id from public.studio_payment_settings p where p.studio_id = a.studio_id)) where id = '${attemptId}'; end $$`);
  return { studioId: sc.studioId, practitionerId: sc.practitionerId, attemptId };
}
const open = async (s: { studioId: string; practitionerId: string }, bps = 50, version = VERSION) =>
  (await adminQuery("select public.open_studio_platform_fee($1,$2,$3,$4) r", [s.studioId, s.practitionerId, bps, version])).rows[0].r as string;
const claim = async (s: Payer) =>
  (await adminQuery("select public.claim_session_payment_with_platform_fee($1,$2,$3,true) r", [s.attemptId, s.practitionerId, `key-${s.attemptId}`])).rows[0].r as Record<string, unknown>;
const operator = async (studioId: string, enabled: boolean, bps: number | null, version: string | null = VERSION) =>
  (await adminQuery("select public.set_studio_platform_fee($1,$2,$3,'operator:test','test','test',$4) r", [studioId, enabled, bps, version])).rows[0].r as string;
const count = async (table: string, studioId: string) => (await adminQuery(`select count(*)::int n from public.${table} where studio_id=$1`, [studioId])).rows[0].n as number;
const stops = async (studioId: string) => (await adminQuery("select actor, reason from public.studio_platform_fee_stops where studio_id=$1 order by stopped_at", [studioId])).rows;
const nothingSaved = async (studioId: string) => {
  for (const table of ["studio_platform_fee_settings", "studio_platform_fee_acceptances", "studio_platform_fee_audit"]) expect(await count(table, studioId), table).toBe(0);
};

afterAll(async () => {
  for (const id of scenarios) await cleanupPaymentScenario(id).catch(() => undefined);
  await closePool();
});

describe.each(["US", "CA"] as const)("a new studio in %s", (country) => {
  it("is refused its first live payment, accepts once, and the payment then carries the fee", async () => {
    const s = await newStudio(country);
    expect(await claim(s)).toEqual({ result: "platform_fee_not_enabled" });
    expect(await open(s)).toBe("ok");
    expect(await open(s)).toBe("already_accepted");
    const saved = (await adminQuery("select fee_bps, wording_version, accepted_by_practitioner_id, accepted_at is not null dated from public.studio_platform_fee_acceptances where studio_id=$1", [s.studioId])).rows;
    expect(saved).toEqual([{ fee_bps: 50, wording_version: VERSION, accepted_by_practitioner_id: s.practitionerId, dated: true }]);
    const audit = (await adminQuery("select old_enabled, new_enabled, actor from public.studio_platform_fee_audit where studio_id=$1 order by new_enabled", [s.studioId])).rows;
    expect(audit).toEqual([
      { old_enabled: null, new_enabled: false, actor: `owner:${s.practitionerId}` },
      { old_enabled: false, new_enabled: true, actor: `owner:${s.practitionerId}` },
    ]);
    expect(await claim(s)).toMatchObject({ result: "claimed", platform_fee_cents: 50 });
  });
  it.each([[10000, 50], [20000, 100], [100000, 500], [4500, 23], [99, null]])("%i cents carries %s cents", async (cents, fee) => {
    const s = await newStudio(country, cents);
    expect(await open(s)).toBe("ok");
    expect(await claim(s)).toMatchObject({ result: "claimed", platform_fee_cents: fee });
  });
});

describe("what the owner cannot do alone", () => {
  it("two presses at once make one acceptance", async () => {
    const s = await newStudio("US");
    expect((await Promise.all([open(s), open(s)])).sort()).toEqual(["already_accepted", "ok"]);
    expect([await count("studio_platform_fee_acceptances", s.studioId), await count("studio_platform_fee_audit", s.studioId)]).toEqual([1, 2]);
  });
  it.each([["draft-2027-01-01", 50, "refused_draft_wording"], [" ", 50, "invalid_input"], [VERSION, 51, "invalid_input"], [VERSION, 0, "invalid_input"]] as const)("wording %j at %i: %s, and nothing is saved", async (version, bps, answer) => {
    const s = await newStudio("CA");
    expect(await open(s, bps, version)).toBe(answer);
    await nothingSaved(s.studioId);
  });
  it("a member, an owner of another studio and an inactive owner are refused", async () => {
    const s = await newStudio("CA");
    const other: SeededStudio = await seedStudio("fee-other");
    scenarios.push(other.studioId);
    const member = await seedMember({ studioId: s.studioId } as SeededStudio, "fee-member");
    expect(await open({ ...s, practitionerId: member.practitionerId })).toBe("not_owner");
    expect(await open({ ...s, practitionerId: other.practitionerId })).toBe("not_owner");
    await adminQuery(`do $$ begin set local session_replication_role = replica; update public.practitioners set active = false where id = '${s.practitionerId}'; end $$`);
    expect(await open(s)).toBe("not_owner");
    expect(await open({ ...s, studioId: "00000000-0000-4000-8000-000000000000" })).toBe("not_found");
    await nothingSaved(s.studioId);
  });
  it("a studio that took a live card payment keeps its 30 days; a test payment changes nothing", async () => {
    const s = await newStudio("CA");
    await adminQuery(`do $$ begin set local session_replication_role = replica; update public.payment_charge_attempts set status = 'succeeded' where id = '${s.attemptId}'; end $$`);
    expect(await open(s)).toBe("not_new");
    await nothingSaved(s.studioId);
    await adminQuery(`do $$ begin set local session_replication_role = replica; update public.payment_charge_attempts set stripe_livemode = false where id = '${s.attemptId}'; end $$`);
    expect(await open(s)).toBe("ok");
  });
  it("an exempt studio stays exempt", async () => {
    const s = await newStudio("US");
    expect((await adminQuery("select public.set_studio_platform_fee_exemption($1,true,'agreement','operator:test') r", [s.studioId])).rows[0].r).toBe("ok");
    expect(await open(s)).toBe("refused_exempt");
    await nothingSaved(s.studioId);
    expect(await claim(s)).toMatchObject({ result: "claimed", platform_fee_cents: null });
  });
  it("an exemption that ended leaves the studio free to accept again, and the old acceptance does not count", async () => {
    const exempt = async (s: Payer, on: boolean) => (await adminQuery("select public.set_studio_platform_fee_exemption($1,$2,'agreement','operator:test') r", [s.studioId, on])).rows[0].r;
    const s = await newStudio("US");
    expect(await open(s)).toBe("ok");
    expect([await exempt(s, true), await open(s), await exempt(s, false)]).toEqual(["ok", "refused_exempt", "ok"]);
    expect(await claim(s)).toEqual({ result: "platform_fee_not_enabled" });
    expect(await open(s)).toBe("ok");
    expect(await count("studio_platform_fee_acceptances", s.studioId)).toBe(2);
    expect(await claim(s)).toMatchObject({ result: "claimed", platform_fee_cents: 50 });
    const stopped = await newStudio("CA");
    expect([await open(stopped), await operator(stopped.studioId, false, null), await exempt(stopped, true), await exempt(stopped, false)]).toEqual(["ok", "ok", "ok", "ok"]);
    expect(await open(stopped), "an operator's own stop still counts").toBe("operator");
  });
  it("a fee an operator stopped, or prepared at another rate, stays with the operator", async () => {
    const stopped = await newStudio("US");
    expect(await open(stopped)).toBe("ok");
    expect(await operator(stopped.studioId, false, null)).toBe("ok");
    expect(await open(stopped)).toBe("operator");
    const other = await newStudio("CA");
    expect(await operator(other.studioId, false, 25)).toBe("ok");
    expect(await open(other)).toBe("operator");
    expect((await adminQuery("select enabled, fee_bps from public.studio_platform_fee_settings where studio_id = any($1) order by fee_bps", [[stopped.studioId, other.studioId]])).rows).toEqual([{ enabled: false, fee_bps: 25 }, { enabled: false, fee_bps: 50 }]);
  });
  it("a stop counts by its record, whatever its reason says", async () => {
    const s = await newStudio("US");
    expect(await open(s)).toBe("ok");
    expect((await adminQuery("select public.set_studio_platform_fee($1,false,null,'operator:test','exemption recorded: agreement') r", [s.studioId])).rows[0].r).toBe("ok");
    expect(await open(s)).toBe("operator");
    expect(await stops(s.studioId)).toEqual([{ actor: "operator:test", reason: "exemption recorded: agreement" }]);
  });
  it.each([["was prepared but never on", true], ["was never prepared", false]] as const)("a stop holds when the fee %s", async (_name, prepared) => {
    const s = await newStudio("CA");
    if (prepared) expect(await operator(s.studioId, false, 50)).toBe("ok");
    const before = await count("studio_platform_fee_audit", s.studioId);
    expect(await operator(s.studioId, false, null)).toBe("unchanged");
    expect(await count("studio_platform_fee_audit", s.studioId)).toBe(before);
    expect(await stops(s.studioId)).toEqual([{ actor: "operator:test", reason: "test" }]);
    expect(await open(s)).toBe("operator");
    expect(await claim(s)).toEqual({ result: "platform_fee_not_enabled" });
    expect(await count("studio_platform_fee_acceptances", s.studioId)).toBe(0);
  });
  it("a stop during an exemption still holds after it; an exemption itself is no stop", async () => {
    const s = await newStudio("US");
    const exempt = async (on: boolean) => (await adminQuery("select public.set_studio_platform_fee_exemption($1,$2,'agreement','operator:test') r", [s.studioId, on])).rows[0].r;
    expect([await exempt(true), await stops(s.studioId), await operator(s.studioId, false, null), await exempt(false)]).toEqual(["ok", [], "unchanged", "ok"]);
    expect(await open(s)).toBe("operator");
  });
  it("stops from before 0666 are taken over, and an exemption from before it is not", async () => {
    const sql = readFileSync("supabase/migrations/0666_platform_fee_self_service.sql", "utf8");
    const takeOver = sql.slice(sql.indexOf("insert into public.studio_platform_fee_stops (studio_id, actor, reason, stopped_at)"), sql.indexOf("create or replace function"));
    const stopped = await newStudio("US");
    const exempted = await newStudio("CA");
    for (const s of [stopped, exempted]) expect(await open(s)).toBe("ok");
    expect((await adminQuery("select public.set_studio_platform_fee($1,false,null,'operator:test','exemption recorded: agreement') r", [stopped.studioId])).rows[0].r).toBe("ok");
    expect((await adminQuery("select public.set_studio_platform_fee_exemption($1,true,'agreement','operator:test') r", [exempted.studioId])).rows[0].r).toBe("ok");
    const both = [stopped.studioId, exempted.studioId];
    await adminQuery("delete from public.studio_platform_fee_stops where studio_id = any($1)", [both]);
    await adminQuery(takeOver);
    await adminQuery(takeOver);
    expect((await adminQuery("select studio_id from public.studio_platform_fee_stops where studio_id = any($1)", [both])).rows).toEqual([{ studio_id: stopped.studioId }]);
  });
  it("a studio without a recorded country is refused", async () => {
    const s = await seedStudio("fee-nowhere", { verifiedPaymentJurisdiction: false });
    scenarios.push(s.studioId);
    await adminQuery("delete from public.studio_payment_jurisdictions where studio_id=$1", [s.studioId]);
    expect(await open(s)).toBe("refused_region");
    await nothingSaved(s.studioId);
  });
  it("only the server can run the command", async () => {
    for (const role of ["anon", "authenticated"] as const) {
      await asRole(role, async (q) => { await expect(q("select public.open_studio_platform_fee(gen_random_uuid(), gen_random_uuid(), 50, 'x')")).rejects.toThrow(/permission denied/); });
    }
    await asRole("service_role", async (q) => { expect((await q("select public.open_studio_platform_fee(gen_random_uuid(), gen_random_uuid(), 50, 'x') r")).rows[0].r).toBe("not_found"); });
  });
});
