import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, adminTx, closePool } from "./helpers/harness";
import { cleanupPaymentScenario, seedEligibleQuickCheckoutScenario } from "./helpers/payment-seed";

// The release stop between 0597 and the application: the studios it counts are the ones whose live payment the real claim refuses while the switch is off.
const STOP = readFileSync("scripts/ops/platform-fee-refusal-stop.sql", "utf8");
const NAMES = readFileSync("scripts/ops/platform-fee-refusal-names.sql", "utf8");
const RUNBOOK = readFileSync("docs/billing/ACTIVATION-RUNBOOK.md", "utf8");
const scenarios: string[] = [];
type Payer = { studioId: string; practitionerId: string; attemptId: string };

async function studio(country: "US" | "CA", live = true): Promise<Payer> {
  const sc = await seedEligibleQuickCheckoutScenario({ attempt: "ready", country });
  scenarios.push(sc.studioId);
  const attemptId = (await adminQuery("select id from public.payment_charge_attempts where studio_id=$1", [sc.studioId])).rows[0].id as string;
  if (live) {
    await adminQuery(`do $$ begin set local session_replication_role = replica; update public.payment_charge_attempts a set stripe_livemode = true,
      stripe_account_id = coalesce(a.stripe_account_id, (select p.stripe_account_id from public.studio_payment_settings p where p.studio_id = a.studio_id)) where id = '${attemptId}'; end $$`);
  }
  return { studioId: sc.studioId, practitionerId: sc.practitionerId, attemptId };
}
const exempt = async (s: Payer, on: boolean) =>
  expect((await adminQuery("select public.set_studio_platform_fee_exemption($1,$2,'operator:test','agreement') r", [s.studioId, on])).rows[0].r).toBe("ok");
const succeeded = (s: Payer) => adminQuery(`do $$ begin set local session_replication_role = replica; update public.payment_charge_attempts set status = 'succeeded' where id = '${s.attemptId}'; end $$`);
const refusedNow = async (s: Payer) =>
  (await adminQuery("select public.claim_session_payment_with_platform_fee($1,$2,$3,false) r", [s.attemptId, s.practitionerId, `key-${s.attemptId}`])).rows[0].r.result === "platform_fee_not_enabled";
const listed = async (s: Payer) => ((await adminQuery(NAMES)).rows as { id: string; refused: string }[]).find((r) => r.id === s.studioId)?.refused ?? null;
const answer = () => adminQuery(STOP).then(() => "GO", (error: Error) => error.message);

afterAll(async () => {
  for (const id of scenarios) await cleanupPaymentScenario(id).catch(() => undefined);
  await closePool();
});

describe("the stop before the application with the platform fee", () => {
  it("both files hold the same rule", () => {
    const rule = (sql: string) => sql.split("-- the rule: begin")[1]?.split("-- the rule: end")[0];
    expect(rule(STOP)).toBeTruthy();
    expect(rule(STOP)).toBe(rule(NAMES));
  });

  it("a US studio is named and stops the release until its exemption is recorded, as the claim refuses it", async () => {
    const s = await studio("US");
    expect(await listed(s)).toBe("from this release on");
    expect(await answer()).toMatch(/^STOP: \d+ studio\(s\) would be refused/);
    expect(await refusedNow(s)).toBe(true);
    await exempt(s, true);
    expect(await listed(s)).toBeNull();
    expect(await refusedNow(s)).toBe(false);
  });

  it("an exemption that ended no longer counts", async () => {
    const s = await studio("US");
    await exempt(s, true);
    await exempt(s, false);
    expect(await listed(s)).toBe("from this release on");
    expect(await refusedNow(s)).toBe(true);
  });

  it("a Canadian studio that took a card payment is never named; a new one only for the day the switch is on", async () => {
    const s = await studio("CA");
    expect(await listed(s)).toBe("when HONE_PLATFORM_FEE is on, until its owner accepts");
    await succeeded(s);
    expect(await listed(s)).toBeNull();
  });

  it("test payments count for nothing, and neither answer holds a name", async () => {
    const s = await studio("US", false);
    expect(await listed(s)).toBeNull();
    const live = await studio("US");
    const name = (await adminQuery("select name from public.studios where id=$1", [live.studioId])).rows[0].name as string;
    expect(await answer()).not.toContain(name);
  });

  it.each([true, false])("without a recorded country no payment can be prepared; the account's country takes it off the stop and opens nothing, the studio's country opens payments (took a card before: %s)", async (took) => {
    const s = await studio("CA");
    if (took) await succeeded(s);
    await adminQuery(`do $$ begin set local session_replication_role = replica;
      update public.studio_payment_settings set stripe_livemode = true, stripe_account_country = null, stripe_account_default_currency = null, stripe_account_observed_at = null where studio_id = '${s.studioId}';
      update public.client_payment_methods set stripe_livemode = true where studio_id = '${s.studioId}';
      update public.client_stripe_customers set stripe_livemode = true where studio_id = '${s.studioId}';
      delete from public.studio_payment_jurisdictions where studio_id = '${s.studioId}'; end $$`);
    // Always taken back: only the answer of the database counts.
    const prepare = () => adminTx(async (query) => {
      await query("insert into public.payment_charge_attempts select (jsonb_populate_record(a, jsonb_build_object('id', gen_random_uuid(), 'status', 'blocked'))).* from public.payment_charge_attempts a where a.id = $1", [s.attemptId]);
      throw new Error("prepared");
    }).then(() => "", (error: Error) => error.message);
    const runbook = async (block: string) => {
      const sql = RUNBOOK.split(`<!-- ${block} -->`)[1].split("```sql")[1].split("```")[0]
        .replace("<studio id>", s.studioId).replace("<who>", "operator:test").replace("<why>", "test").replace("<where the country was read, with the day>", "test");
      expect(sql).not.toMatch(/<[a-z]/);
      return (await adminQuery(sql)).rows.map((r) => r.out_result);
    };
    expect(await prepare()).toMatch(/payment_jurisdiction_missing/);
    expect(await listed(s)).toBe("from this release on");

    expect(await runbook("account-country")).toEqual(["recorded"]);
    expect(await prepare()).toMatch(/payment_jurisdiction_missing/);
    const later = took ? null : "when HONE_PLATFORM_FEE is on, until its owner accepts";
    expect(await listed(s)).toBe(later);

    expect(await runbook("studio-country")).toEqual(["initialized"]);
    expect(await prepare()).toBe("prepared");
    expect(await listed(s)).toBe(later);
  });

  it("counts exactly the named studios, and answers GO once each of them is exempt", async () => {
    const named = async () => ((await adminQuery(NAMES)).rows as { id: string; refused: string }[]).filter((r) => r.refused === "from this release on").map((r) => r.id);
    await studio("US");
    expect(await answer()).toContain(`STOP: ${(await named()).length} studio(s)`);
    // One transaction that is taken back, so studios of other tests keep their state.
    const all = `do $$ begin perform public.set_studio_platform_fee_exemption(id, true, 'operator:test', 'agreement') from unnest('{${(await named()).join(",")}}'::uuid[]) id; end $$;`;
    expect(await adminQuery(`begin; ${all} ${STOP} rollback;`).then(() => "GO", (error: Error) => error.message)).toBe("GO");
    expect((await named()).length).toBeGreaterThan(0);
  });
});
