import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, asRole, closePool, seedStudio, type SeededStudio } from "./helpers/harness";
import { cleanupPaymentScenario, seedEligibleQuickCheckoutScenario } from "./helpers/payment-seed";

// 0597: the capped, prepared, accepted, audited platform fee of a studio in Canada or the US. Real database, real roles. Source contract: tests/migrations/platform-fee-0597.test.ts.

const studios: SeededStudio[] = [];
const scenarios: string[] = [];
async function studioWith(country: "US" | "CA"): Promise<SeededStudio> {
  const s = await seedStudio(`fee-${country}`, { verifiedPaymentJurisdiction: false });
  studios.push(s);
  await adminQuery(
    `insert into public.studio_payment_jurisdictions (studio_id, payment_country, payment_currency, source, verification_reference)
     values ($1, $2, $3, 'operator', 'fee-test') on conflict (studio_id) do update set payment_country = excluded.payment_country, payment_currency = excluded.payment_currency`,
    [s.studioId, country, country === "US" ? "usd" : "cad"],
  );
  return s;
}
const accept = async (s: SeededStudio, bps = 50, version = "v-test") =>
  (await adminQuery(`select public.accept_studio_platform_fee($1,$2,$3,$4) as r`, [s.studioId, s.practitionerId, bps, version])).rows[0].r as string;
const prepare = async (s: { studioId: string }, bps = 50, wording: string | null = "v-test", told: string | null = null) => setFee(s.studioId, false, bps, undefined, undefined, undefined, wording, told);
const setFee = async (studioId: string, enabled: boolean, bps: number | null, actor = "operator:test", reason = "pilot", ref: string | null = "agreement-1", wording: string | null = null, told: string | null = null) =>
  (await adminQuery(`select public.set_studio_platform_fee($1,$2,$3,$4,$5,$6,$7,$8::date) as r`, [studioId, enabled, bps, actor, reason, ref, wording, told])).rows[0].r as string;
const daysAgo = async (n: number) => (await adminQuery(`select ((now() at time zone 'utc')::date - $1::int)::text d`, [n])).rows[0].d as string;

afterAll(async () => {
  for (const id of scenarios) await cleanupPaymentScenario(id).catch(() => undefined);
  for (const s of studios) {
    await adminQuery(`delete from public.studio_platform_fee_audit where studio_id = $1`, [s.studioId]).catch(() => undefined);
    await adminQuery(`delete from public.studio_platform_fee_settings where studio_id = $1`, [s.studioId]).catch(() => undefined);
  }
  await closePool();
});

describe("the command", () => {
  it.each(["US", "CA"] as const)("%s: prepare, accept, enable and stop, with one audit row for each change and none for a repeat", async (country) => {
    const s = await studioWith(country);
    expect(await setFee(s.studioId, false, null)).toBe("unchanged"); // nothing to stop
    expect(await setFee(s.studioId, true, 50)).toBe("refused_not_prepared");
    expect(await prepare(s)).toBe("ok");
    expect(await prepare(s)).toBe("unchanged");
    expect(await setFee(s.studioId, true, 50)).toBe("refused_not_accepted");
    expect(await accept(s)).toBe("ok");
    expect(await setFee(s.studioId, true, 50)).toBe("ok");
    expect(await setFee(s.studioId, true, 50)).toBe("unchanged");
    expect(await setFee(s.studioId, true, 25)).toBe("refused_not_accepted"); // the acceptance names one rate
    expect(await setFee(s.studioId, false, null)).toBe("ok");
    expect(await setFee(s.studioId, false, null)).toBe("unchanged");
    expect(await prepare(s, 25)).toBe("ok"); // another rate starts again with the owner
    expect(await setFee(s.studioId, true, 25)).toBe("refused_not_accepted");
    const rows = (await adminQuery(`select old_enabled, new_enabled, old_fee_bps, new_fee_bps, actor, reason from public.studio_platform_fee_audit where studio_id=$1 order by changed_at, id`, [s.studioId])).rows;
    const by = { actor: "operator:test", reason: "pilot" };
    expect(rows).toEqual([
      { old_enabled: null, new_enabled: false, old_fee_bps: null, new_fee_bps: 50, ...by },
      { old_enabled: false, new_enabled: true, old_fee_bps: 50, new_fee_bps: 50, ...by },
      { old_enabled: true, new_enabled: false, old_fee_bps: 50, new_fee_bps: 50, ...by },
      { old_enabled: false, new_enabled: false, old_fee_bps: 50, new_fee_bps: 25, ...by },
    ]);
  });

  it("refuses a studio with no recorded country and currency, and records nothing", async () => {
    const none = await seedStudio("fee-none", { verifiedPaymentJurisdiction: false });
    studios.push(none);
    await adminQuery(`delete from public.studio_payment_jurisdictions where studio_id=$1`, [none.studioId]);
    for (const enabled of [true, false]) expect(await setFee(none.studioId, enabled, 50, undefined, undefined, undefined, "v-test")).toBe("refused_region");
    expect((await adminQuery(`select count(*)::int n from public.studio_platform_fee_settings where studio_id=$1`, [none.studioId])).rows[0].n).toBe(0);
    expect((await adminQuery(`select count(*)::int n from public.studio_platform_fee_audit where studio_id=$1`, [none.studioId])).rows[0].n).toBe(0);
  });

  it.each([
    ["rate above the cap", true, 51, "a", "r", "ref"],
    ["rate zero", true, 0, "a", "r", "ref"],
    ["no rate", true, null, "a", "r", "ref"],
    ["no actor", true, 50, "", "r", "ref"],
    ["no reason", true, 50, "a", "  ", "ref"],
    ["no verification reference", true, 50, "a", "r", null],
    ["preparing above the cap", false, 51, "a", "r", "ref"],
    ["preparing without a reference", false, 50, "a", "r", null],
    ["preparing without a wording version", false, 50, "a", "r", "ref"],
  ] as const)("invalid input is refused: %s", async (_n, enabled, bps, actor, reason, ref) => {
    const s = await studioWith("US");
    expect(await setFee(s.studioId, enabled, bps as number | null, actor, reason, ref as string | null)).toBe("invalid_input");
    expect((await adminQuery(`select count(*)::int n from public.studio_platform_fee_audit where studio_id=$1`, [s.studioId])).rows[0].n).toBe(0);
  });

  it("an unknown studio is not_found", async () => {
    expect(await setFee("00000000-0000-4000-8000-000000000000", true, 50)).toBe("not_found");
  });
});

describe("the owner's acceptance", () => {
  it("nothing can be enabled before the owner accepted that rate, through the command or around it", async () => {
    const s = await studioWith("US");
    await prepare(s);
    expect(await setFee(s.studioId, true, 50)).toBe("refused_not_accepted");
    await expect(adminQuery(`insert into public.studio_platform_fee_settings (studio_id, enabled, fee_bps, wording_version, verification_reference) values ($1,true,50,'v-test','x')`, [s.studioId])).rejects.toThrow(/has not accepted/);
    expect((await adminQuery(`select count(*)::int n from public.studio_platform_fee_audit where studio_id=$1`, [s.studioId])).rows[0].n).toBe(1);
  });
  it("records rate, wording, owner and time once, and enables nothing", async () => {
    const s = await studioWith("CA");
    expect(await accept(s)).toBe("not_prepared");
    await prepare(s);
    expect(await accept(s, 25)).toBe("not_prepared");
    expect(await accept(s)).toBe("ok");
    expect(await accept(s)).toBe("already_accepted");
    expect(await accept(s, 50, "v-next")).toBe("not_prepared"); // only the wording that was prepared
    expect(await prepare(s, 50, "v-next")).toBe("ok");
    expect(await accept(s, 50, "v-next")).toBe("ok");
    const rows = (await adminQuery(`select fee_bps, wording_version, accepted_by_practitioner_id, accepted_at is not null as dated from public.studio_platform_fee_acceptances where studio_id=$1 order by wording_version desc`, [s.studioId])).rows;
    expect(rows).toEqual([
      { fee_bps: 50, wording_version: "v-test", accepted_by_practitioner_id: s.practitionerId, dated: true },
      { fee_bps: 50, wording_version: "v-next", accepted_by_practitioner_id: s.practitionerId, dated: true },
    ]);
    expect((await adminQuery(`select enabled from public.studio_platform_fee_settings where studio_id=$1`, [s.studioId])).rows).toEqual([{ enabled: false }]);
  });
  it("only an active owner of the studio can accept", async () => {
    const s = await studioWith("US");
    const ca = await studioWith("CA");
    await prepare(s);
    expect(await accept({ ...s, practitionerId: ca.practitionerId })).toBe("not_owner");
    await adminQuery(`update public.practitioners set active = false where id=$1`, [s.practitionerId]);
    expect(await accept(s)).toBe("not_owner");
    expect(await accept(s, 51)).toBe("invalid_input");
    expect(await accept(s, 50, " ")).toBe("invalid_input");
    expect((await adminQuery(`select count(*)::int n from public.studio_platform_fee_acceptances where studio_id = any($1)`, [[s.studioId, ca.studioId]])).rows[0].n).toBe(0);
  });
});

describe("the database itself holds the cap and the country rule (a writer that skips the command)", () => {
  it("a rate above 50 bps cannot be stored", async () => {
    const s = await studioWith("US");
    await expect(adminQuery(`insert into public.studio_platform_fee_settings (studio_id, enabled, fee_bps, wording_version, verification_reference) values ($1,false,51,'v-test','x')`, [s.studioId])).rejects.toThrow(/studio_platform_fee_settings_bps_check/);
  });
  it("an enabled row for a studio without a recorded country cannot be stored", async () => {
    const s = await studioWith("CA");
    await prepare(s); await accept(s);
    await adminQuery(`delete from public.studio_payment_jurisdictions where studio_id=$1`, [s.studioId]);
    await expect(adminQuery(`update public.studio_platform_fee_settings set enabled = true where studio_id=$1`, [s.studioId])).rejects.toThrow(/country and currency agree/);
  });
  it.each([["US", "CA", "cad"], ["CA", "US", "usd"]] as const)("the country of a %s studio cannot change while its fee is on (and can once it is off)", async (from, country, currency) => {
    const s = await studioWith(from);
    await prepare(s); await accept(s);
    expect(await setFee(s.studioId, true, 50)).toBe("ok");
    const move = () => adminQuery(`update public.studio_payment_jurisdictions set payment_country=$2, payment_currency=$3 where studio_id=$1`, [s.studioId, country, currency]);
    await expect(move()).rejects.toThrow(/enabled platform fee/);
    await setFee(s.studioId, false, null);
    await move();
  });
});

const setExempt = async (studioId: string, exempt: boolean, reason = "agreement-7", actor = "operator@example.test") =>
  (await adminQuery(`select public.set_studio_platform_fee_exemption($1,$2,$3,$4) as r`, [studioId, exempt, actor, reason])).rows[0].r as string;

describe("a recorded exemption", () => {
  const settings = async (studioId: string) => (await adminQuery(`select enabled from public.studio_platform_fee_settings where studio_id=$1`, [studioId])).rows;
  it.each(["US", "CA"] as const)("%s: it stops a running fee, nothing can be prepared, accepted or switched on, and ending it starts nothing", async (country) => {
    const s = await studioWith(country);
    await prepare(s); await accept(s);
    expect(await setFee(s.studioId, true, 50)).toBe("ok");
    expect(await setExempt(s.studioId, true)).toBe("ok");
    expect(await setExempt(s.studioId, true)).toBe("unchanged");
    expect(await settings(s.studioId)).toEqual([]);
    expect([await prepare(s), await setFee(s.studioId, true, 50), await accept(s), await setFee(s.studioId, false, null)]).toEqual(["refused_exempt", "refused_exempt", "not_prepared", "unchanged"]);
    await expect(adminQuery(`insert into public.studio_platform_fee_settings (studio_id, enabled, fee_bps, wording_version, verification_reference) values ($1,false,50,'v-test','x')`, [s.studioId])).rejects.toThrow(/exempt from the platform fee/);
    expect((await adminQuery(`select old_enabled, new_enabled, reason from public.studio_platform_fee_audit where studio_id=$1 order by changed_at desc limit 1`, [s.studioId])).rows).toEqual([{ old_enabled: true, new_enabled: false, reason: "exemption recorded: agreement-7" }]);
    expect(await setExempt(s.studioId, false, "agreement ended")).toBe("ok");
    expect(await setExempt(s.studioId, false)).toBe("unchanged");
    expect(await settings(s.studioId)).toEqual([]);
    expect(await setFee(s.studioId, true, 50)).toBe("refused_not_prepared");
    expect(await prepare(s)).toBe("ok");
    expect(await setFee(s.studioId, true, 50)).toBe("refused_not_accepted"); // the acceptance from before the exemption does not count
    const history = (await adminQuery(`select exempt, reason, actor, recorded_at is not null dated from public.studio_platform_fee_exemptions where studio_id=$1 order by position`, [s.studioId])).rows;
    expect(history).toEqual([{ exempt: true, reason: "agreement-7", actor: "operator@example.test", dated: true }, { exempt: false, reason: "agreement ended", actor: "operator@example.test", dated: true }]);
  });
  it("needs a studio, a person and a reason; a studio that never had one has none to end", async () => {
    const s = await studioWith("US");
    expect([await setExempt(s.studioId, true, " "), await setExempt(s.studioId, true, "r", ""), await setExempt(s.studioId, true, "r".repeat(1001)), await setExempt("00000000-0000-4000-8000-000000000000", true), await setExempt(s.studioId, false)])
      .toEqual(["invalid_input", "invalid_input", "invalid_input", "not_found", "unchanged"]);
    expect((await adminQuery(`select count(*)::int n from public.studio_platform_fee_exemptions where studio_id=$1`, [s.studioId])).rows[0].n).toBe(0);
  });
});

describe("the wording", () => {
  it.each(["draft-2026-12-23", " Draft 3", "DRAFT"])("%j can be neither prepared nor stored, nor kept while switching on", async (draft) => {
    const s = await studioWith("CA");
    expect(await prepare(s, 50, draft)).toBe("refused_draft_wording");
    await expect(adminQuery(`insert into public.studio_platform_fee_settings (studio_id, enabled, fee_bps, wording_version, verification_reference) values ($1,false,50,$2,'x')`, [s.studioId, draft])).rejects.toThrow(/wording_check/);
    await prepare(s); await accept(s);
    expect(await setFee(s.studioId, true, 50, undefined, undefined, undefined, draft)).toBe("refused_draft_wording");
    expect(await accept(s, 50, draft)).toBe("not_prepared");
  });
  it("an acceptance of other words does not count, through the command or around it", async () => {
    const s = await studioWith("US");
    await prepare(s); await accept(s);
    expect(await prepare(s, 50, "v-next")).toBe("ok");
    expect(await setFee(s.studioId, true, 50)).toBe("refused_not_accepted");
    await expect(adminQuery(`update public.studio_platform_fee_settings set enabled = true where studio_id=$1`, [s.studioId])).rejects.toThrow(/has not accepted/);
  });
});

const makeLive = (studioId: string) => adminQuery(
  `update public.payment_charge_attempts a set stripe_livemode = true, stripe_account_id = coalesce(a.stripe_account_id, s.stripe_account_id) from public.studio_payment_settings s where s.studio_id = a.studio_id and a.studio_id=$1`,
  [studioId],
);

describe("the 30 days' notice", () => {
  const withPayment = async (livemode: boolean) => {
    const sc = await seedEligibleQuickCheckoutScenario({ attempt: "succeeded" });
    scenarios.push(sc.studioId);
    if (livemode) await makeLive(sc.studioId);
    const s = { studioId: sc.studioId, practitionerId: sc.practitionerId } as SeededStudio;
    await prepare(s); await accept(s);
    return s;
  };
  it("a studio that already took a live card payment through Hone: 30 days are refused, more than 30 whole days are enough, and the day is kept", async () => {
    const s = await withPayment(true);
    const enable = () => setFee(s.studioId, true, 50);
    expect(await enable()).toBe("refused_notice");
    expect(await prepare(s, 50, null, await daysAgo(-1))).toBe("invalid_input"); // not a day in the future
    expect(await prepare(s, 50, null, await daysAgo(30))).toBe("ok");
    expect(await enable()).toBe("refused_notice");
    await expect(adminQuery(`update public.studio_platform_fee_settings set enabled = true where studio_id=$1`, [s.studioId])).rejects.toThrow(/not told 30 days before/);
    const told = await daysAgo(31);
    expect(await prepare(s, 50, null, told)).toBe("ok");
    expect(await enable()).toBe("ok");
    const audit = (await adminQuery(`select owner_told_on::text told, new_enabled from public.studio_platform_fee_audit where studio_id=$1 order by changed_at desc, id limit 1`, [s.studioId])).rows[0];
    expect(audit).toEqual({ told, new_enabled: true });
  });
  it.each([["rate", 25, "v-test"], ["wording", 50, "v-next"]] as const)("another %s starts again: the old day is dropped, a new day and a new acceptance are needed, also on the way back to the first one", async (_n, bps, wording) => {
    const s = await withPayment(true);
    await prepare(s, 50, null, await daysAgo(100));
    expect(await setFee(s.studioId, true, 50)).toBe("ok");
    const setting = async () => (await adminQuery(`select enabled, fee_bps, wording_version, owner_told_on::text told, fee_started_at from public.studio_platform_fee_settings where studio_id=$1`, [s.studioId])).rows[0];
    const change = async (b: number, w: string) => {
      expect(await setFee(s.studioId, true, b, undefined, undefined, undefined, w)).toBe("refused_not_accepted");
      if ((await setting()).enabled) expect(await setFee(s.studioId, false, null)).toBe("ok");
      expect(await prepare(s, b, w)).toBe("ok");
      expect(await setting()).toEqual({ enabled: false, fee_bps: b, wording_version: w, told: null, fee_started_at: null });
      expect(await setFee(s.studioId, true, b)).toBe("refused_not_accepted");
      expect(await accept(s, b, w)).toBe("ok");
      expect(await accept(s, b, w)).toBe("already_accepted");
      expect(await setFee(s.studioId, true, b)).toBe("refused_notice");
      expect(await prepare(s, b, null, await daysAgo(30))).toBe("ok");
      expect(await setFee(s.studioId, true, b)).toBe("refused_notice");
      expect(await prepare(s, b, null, await daysAgo(31))).toBe("ok");
      expect(await setFee(s.studioId, true, b)).toBe("ok");
    };
    await change(bps, wording);
    await change(50, "v-test");
    await expect(adminQuery(`update public.studio_platform_fee_settings set fee_bps = 10 where studio_id=$1`, [s.studioId])).rejects.toThrow(/has not accepted/);
  });
  it("a new studio, or one with test payments only, needs the acceptance alone", async () => {
    const tests = await withPayment(false);
    expect(await setFee(tests.studioId, true, 50)).toBe("ok");
    const s = await studioWith("CA");
    await prepare(s); await accept(s);
    expect(await setFee(s.studioId, true, 50)).toBe("ok");
  });
});

describe("the claim that also stores the fee", () => {
  const ready = async (country: "US" | "CA", livemode = true) => {
    const sc = await seedEligibleQuickCheckoutScenario({ attempt: "ready", country });
    scenarios.push(sc.studioId);
    if (livemode) await makeLive(sc.studioId);
    const id = (await adminQuery(`select id from public.payment_charge_attempts where studio_id=$1`, [sc.studioId])).rows[0].id as string;
    const s = { studioId: sc.studioId, practitionerId: sc.practitionerId } as SeededStudio;
    return { ...s, id, on: async () => { await prepare(s); await accept(s); expect(await setFee(s.studioId, true, 50)).toBe("ok"); } };
  };
  const claim = async (a: { id: string; practitionerId: string }, inUse = true) =>
    (await adminQuery(`select public.claim_session_payment_with_platform_fee($1,$2,$3,$4) as r`, [a.id, a.practitionerId, `key-${a.id}`, inUse])).rows[0].r as Record<string, unknown>;
  const row = async (id: string) => (await adminQuery(`select status, platform_fee_bps bps, platform_fee_cents cents from public.payment_charge_attempts where id=$1`, [id])).rows[0];

  it.each(["US", "CA"] as const)("%s, enabled: the first claim stores the fee, the second is told the same one, also after the fee was stopped", async (country) => {
    const a = await ready(country); await a.on();
    expect(await claim(a)).toMatchObject({ result: "claimed", attempt_id: a.id, platform_fee_cents: 113 });
    await setFee(a.studioId, false, null);
    expect(await claim(a)).toMatchObject({ result: "already_pending", platform_fee_cents: 113 });
    expect(await row(a.id)).toEqual({ status: "pending_stripe", bps: 50, cents: 113 });
  });
  it.each([["US", true], ["US", false], ["CA", true]] as const)("%s, exempt, never took a payment (switch %s): claimed without a fee, and the payment keeps the exemption it was claimed under", async (country, inUse) => {
    const a = await ready(country);
    expect(await claim(a, inUse)).toEqual({ result: "platform_fee_not_enabled" });
    expect(await setExempt(a.studioId, true)).toBe("ok");
    const exemption = (await adminQuery(`select id from public.studio_platform_fee_exemptions where studio_id=$1`, [a.studioId])).rows[0].id;
    expect(await claim(a, inUse)).toMatchObject({ result: "claimed", platform_fee_cents: null, platform_fee_exemption_id: exemption });
    expect(await setExempt(a.studioId, false)).toBe("ok");
    expect(await claim(a, inUse)).toMatchObject({ result: "already_pending", platform_fee_cents: null, platform_fee_exemption_id: exemption });
    expect(await row(a.id)).toEqual({ status: "pending_stripe", bps: null, cents: null });
    await expect(adminQuery(`update public.payment_charge_attempts set platform_fee_exemption_id = null where id=$1`, [a.id])).rejects.toThrow(/never changes/);
    await expect(adminQuery(`update public.payment_charge_attempts set platform_fee_bps = 50, platform_fee_cents = 113 where id=$1`, [a.id])).rejects.toThrow(/platform_fee_check/);
  });
  it("the exemption recorded after the claim: the payment keeps its fee; ended: the next US payment is refused again", async () => {
    const a = await ready("US"); await a.on();
    await claim(a);
    await setExempt(a.studioId, true);
    expect(await claim(a)).toMatchObject({ result: "already_pending", platform_fee_cents: 113, platform_fee_exemption_id: null });
    const b = await ready("US");
    await setExempt(b.studioId, true); await setExempt(b.studioId, false);
    expect(await claim(b)).toEqual({ result: "platform_fee_not_enabled" });
  });
  it("recorded while a payment is being claimed: it waits for the claim, and neither blocks the other for good", async () => {
    const a = await ready("US"); await a.on();
    let recorded: string | null = null; let done: Promise<void> = Promise.resolve();
    await asRole("service_role", async (q) => {
      const r = (await q(`select public.claim_session_payment_with_platform_fee('${a.id}','${a.practitionerId}','key-${a.id}') as r`)).rows[0].r;
      expect(r).toMatchObject({ result: "claimed", platform_fee_cents: 113 });
      done = setExempt(a.studioId, true).then((x) => { recorded = x; });
      await new Promise((ok) => setTimeout(ok, 400));
      expect(recorded).toBeNull();
    });
    await done;
    expect(recorded).toBe("ok");
  });
  it("US, the platform's switch off, fee enabled, no exemption: a live payment is still refused", async () => {
    const a = await ready("US"); await a.on();
    expect(await claim(a, false)).toEqual({ result: "platform_fee_not_enabled" });
  });
  it("two claims at once: one wins, both get the same fee", async () => {
    const a = await ready("CA"); await a.on();
    const both = await Promise.all([claim(a), claim(a)]);
    expect(both.map((r) => r.result).sort()).toEqual(["already_pending", "claimed"]);
    expect(both.map((r) => r.platform_fee_cents)).toEqual([113, 113]);
  });
  // A live card payment the studio took before, for a visit that is not in this test. Its links are not checked, only its own row.
  const tookOne = (a: { id: string }) => adminQuery(`do $$ begin
    set local session_replication_role = replica;
    insert into public.payment_charge_attempts select (jsonb_populate_record(null::public.payment_charge_attempts, to_jsonb(p) || jsonb_build_object('id', gen_random_uuid(),
      'session_id', gen_random_uuid(), 'appointment_id', gen_random_uuid(), 'status', 'succeeded', 'platform_fee_bps', null, 'platform_fee_cents', null, 'charged_at', now(), 'stripe_charge_id', 'ch_before_' || p.id,
      'stripe_payment_intent_id', 'pi_before_' || p.id, 'stripe_idempotency_key', 'before_' || p.id, 'submission_id', null))).* from public.payment_charge_attempts p where p.id = '${a.id}';
  end $$`);
  it("Canada, live, no enabled fee: a studio that never took a card payment is not claimed; one that did goes on without a fee", async () => {
    const a = await ready("CA");
    expect(await claim(a)).toEqual({ result: "platform_fee_not_enabled" });
    await prepare(a as unknown as SeededStudio); await accept(a as unknown as SeededStudio);
    expect(await claim(a)).toEqual({ result: "platform_fee_not_enabled" });
    expect(await row(a.id)).toEqual({ status: "ready", bps: null, cents: null });
    await tookOne(a);
    expect(await claim(a)).toMatchObject({ result: "claimed", platform_fee_cents: null });
    const test = await ready("CA", false);
    expect(await claim(test)).toMatchObject({ result: "claimed", platform_fee_cents: null });
  });
  const started = async (a: { studioId: string }) => (await adminQuery(`select fee_started_at is not null s from public.studio_platform_fee_settings where studio_id=$1`, [a.studioId])).rows[0].s;
  const another = async (a: { id: string }) => (await adminQuery(`select id from public.payment_charge_attempts where studio_id = (select studio_id from public.payment_charge_attempts where id=$1) and status = 'ready'`, [a.id])).rows[0]?.id as string;
  // The studio's next payment: the same visit again, after the first payment was moved to a visit that is not in this test.
  const nextReady = async (a: { id: string }) => {
    await adminQuery(`do $$ declare v uuid; begin
      set local session_replication_role = replica;
      select session_id into v from public.payment_charge_attempts where id = '${a.id}';
      update public.payment_charge_attempts set session_id = gen_random_uuid(), appointment_id = null where id = '${a.id}';
      insert into public.payment_charge_attempts select (jsonb_populate_record(null::public.payment_charge_attempts, to_jsonb(p) || jsonb_build_object('id', gen_random_uuid(), 'session_id', v,
        'status', 'ready', 'platform_fee_bps', null, 'platform_fee_cents', null, 'stripe_idempotency_key', null, 'stripe_payment_intent_id', null, 'submission_id', null))).* from public.payment_charge_attempts p where p.id = '${a.id}';
    end $$`);
    return another(a);
  };
  it("Canada, enabled as a new studio while the platform's switch was off, then paid without a fee: no fee until its owner was told 30 days before", async () => {
    const a = await ready("CA"); await a.on();
    await tookOne(a);
    expect(await claim(a)).toMatchObject({ result: "claimed", platform_fee_cents: null });
    expect(await started(a)).toBe(false);
    const b = { ...a, id: await nextReady(a) };
    const toldAgain = async (days: number) => setFee(a.studioId, true, 50, undefined, undefined, undefined, null, await daysAgo(days));
    expect(await toldAgain(30)).toBe("refused_notice");
    expect(await toldAgain(31)).toBe("ok");
    expect(await claim(b)).toMatchObject({ result: "claimed", platform_fee_cents: 113 });
    expect(await started(a)).toBe(true);
  });
  it.each(["US", "CA"] as const)("%s, a new studio whose fee started with its first payment: the next payment carries it too, without a notice", async (country) => {
    const a = await ready(country); await a.on();
    expect(await claim(a)).toMatchObject({ result: "claimed", platform_fee_cents: 113 });
    expect(await started(a)).toBe(true);
    await tookOne(a);
    expect(await claim({ ...a, id: await nextReady(a) })).toMatchObject({ result: "claimed", platform_fee_cents: 113 });
  });
  it("US, a no-show charge before the first treatment payment holds nothing up; a test payment starts nothing", async () => {
    const a = await ready("US"); await a.on();
    await adminQuery(`do $$ begin set local session_replication_role = replica;
      insert into public.payment_charge_attempts select (jsonb_populate_record(null::public.payment_charge_attempts, to_jsonb(p) || jsonb_build_object('id', gen_random_uuid(), 'session_id', null, 'appointment_id', gen_random_uuid(),
        'charge_reason', 'no_show_fee', 'appointment_policy_acknowledgement_id', gen_random_uuid(), 'card_authorization_signature_id', null, 'status', 'succeeded', 'charged_at', now(), 'stripe_charge_id', 'ch_noshow_' || p.id, 'stripe_payment_intent_id', 'pi_noshow_' || p.id,
        'stripe_idempotency_key', 'noshow_' || p.id, 'submission_id', null))).* from public.payment_charge_attempts p where p.id = '${a.id}';
    end $$`);
    expect(await claim(a)).toMatchObject({ result: "claimed", platform_fee_cents: 113 });
    const test = await ready("CA", false); await test.on();
    expect(await claim(test)).toMatchObject({ result: "claimed", platform_fee_cents: 113 });
    expect(await started(test)).toBe(false);
  });
  it("Canada, claimed before the fee was switched on: the repeat carries none", async () => {
    const a = await ready("CA");
    await adminQuery(`select * from public.claim_session_payment_charge_attempt($1,$2,$3)`, [a.id, a.practitionerId, `key-${a.id}`]);
    await a.on();
    expect(await claim(a)).toMatchObject({ result: "already_pending", platform_fee_cents: null });
    expect(await row(a.id)).toEqual({ status: "pending_stripe", bps: null, cents: null });
  });
  it("a live US payment of a studio whose fee is not enabled is not claimed; a test payment is, without a fee", async () => {
    const live = await ready("US");
    expect(await claim(live)).toEqual({ result: "platform_fee_not_enabled" });
    expect(await row(live.id)).toEqual({ status: "ready", bps: null, cents: null });
    const test = await ready("US", false);
    expect(await claim(test)).toMatchObject({ result: "claimed", platform_fee_cents: null });
  });
  it("a person of another studio claims nothing and stores nothing", async () => {
    const a = await ready("CA"); await a.on();
    const other = await studioWith("CA");
    expect(await claim({ ...a, practitionerId: other.practitionerId })).toMatchObject({ result: "not_authorized", platform_fee_cents: null });
    expect(await row(a.id)).toEqual({ status: "ready", bps: null, cents: null });
  });
});

describe("roles", () => {
  it("no browser or service role can write either table; only service_role can run the command; the audit table cannot be edited by anyone", async () => {
    const s = await studioWith("US");
    await prepare(s); await accept(s);
    expect(await setFee(s.studioId, true, 50)).toBe("ok");
    for (const role of ["anon", "authenticated", "service_role"] as const) {
      await asRole(role, async (q) => {
        for (const sql of [
          `insert into public.studio_platform_fee_settings (studio_id, enabled, fee_bps, wording_version, verification_reference) values ('${s.studioId}', true, 50, 'v', 'x')`,
          `update public.studio_platform_fee_settings set fee_bps = 1`,
          `delete from public.studio_platform_fee_settings`,
          `insert into public.studio_platform_fee_audit (studio_id, new_enabled, new_fee_bps, wording_version, actor, reason) values ('${s.studioId}', true, 50, 'v', 'a', 'r')`,
          `update public.studio_platform_fee_audit set reason = 'x'`,
          `delete from public.studio_platform_fee_audit`,
          `insert into public.studio_platform_fee_acceptances (studio_id, fee_bps, wording_version, accepted_by_practitioner_id) values ('${s.studioId}', 50, 'x', '${s.practitionerId}')`,
          `update public.studio_platform_fee_acceptances set fee_bps = 1`,
          `delete from public.studio_platform_fee_acceptances`,
          `insert into public.studio_platform_fee_exemptions (studio_id, exempt, reason, actor) values ('${s.studioId}', true, 'r', 'a')`,
          `update public.studio_platform_fee_exemptions set exempt = false`,
          `delete from public.studio_platform_fee_exemptions`,
          `select public.platform_fee_exemption('${s.studioId}')`,
        ]) {
          await q("savepoint sp");
          await expect(q(sql), `${role}: ${sql}`).rejects.toThrow(/permission denied/);
          await q("rollback to savepoint sp");
        }
      });
    }
    const fn = "public.set_studio_platform_fee(uuid, boolean, integer, text, text, text, text, date)";
    for (const f of [fn, "public.accept_studio_platform_fee(uuid, uuid, integer, text)", "public.record_platform_fee_state(uuid, text, integer, jsonb)", "public.platform_fee_hone_refund_ids(uuid)", "public.claim_session_payment_with_platform_fee(uuid, uuid, text, boolean)", "public.set_studio_platform_fee_exemption(uuid, boolean, text, text)", "public.platform_fee_accounts(boolean)", "public.platform_fee_totals(uuid)", "public.studio_took_card_payment(uuid)"]) {
      const privs = (await adminQuery(
        `select r, has_function_privilege(r, '${f}', 'execute') p from unnest(array['anon','authenticated','service_role']) r`,
      )).rows;
      expect(Object.fromEntries(privs.map((x) => [x.r, x.p])), f).toEqual({ anon: false, authenticated: false, service_role: true });
    }
    for (const role of ["anon", "authenticated"] as const) {
      await asRole(role, async (q) => {
        await expect(q(`select ${fn.split("(")[0]}('${s.studioId}', false, null, 'a', 'r', null)`)).rejects.toThrow(/permission denied/);
      });
    }
    await asRole("anon", async (q) => {
      await expect(q(`select * from public.studio_platform_fee_settings`)).rejects.toThrow(/permission denied/);
    });
  });
});

describe("the fee frozen on an attempt", () => {
  const seedAttempt = async (country: "US" | "CA", attempt: "ready" | "succeeded" = "succeeded") => {
    const sc = await seedEligibleQuickCheckoutScenario({ attempt, country });
    scenarios.push(sc.studioId);
    const row = (await adminQuery(`select id, amount_cents from public.payment_charge_attempts where studio_id=$1`, [sc.studioId])).rows[0] as { id: string; amount_cents: number };
    return { ...row, fee: Math.floor((row.amount_cents * 50 + 5000) / 10000) };
  };
  const freeze = (id: string, cents: number | null, bps: number | null = 50) => adminQuery(`update public.payment_charge_attempts set platform_fee_bps=$3, platform_fee_cents=$2 where id=$1`, [id, cents, bps]);
  const record = async (id: string, fee: number, returns: unknown, feeId = `fee_${id}`) =>
    (await adminQuery(`select public.record_platform_fee_state($1,$2,$3,$4::jsonb) as r`, [id, feeId, fee, JSON.stringify(returns)])).rows[0].r as string;
  const state = async (id: string) =>
    (await adminQuery(`select platform_fee_refunded_cents as returned, jsonb_array_length(platform_fee_returns) as parts, platform_fee_checked_at is not null as checked from public.payment_charge_attempts where id=$1`, [id])).rows[0];

  it.each(["US", "CA"] as const)("%s: $225.00 carries exactly $1.13, and neither changes nor disappears once set", async (country) => {
    const a = await seedAttempt(country, "ready");
    expect([a.amount_cents, a.fee]).toEqual([22500, 113]);
    await expect(freeze(a.id, a.fee + 1)).rejects.toThrow(/platform_fee_check/);
    await expect(freeze(a.id, null)).rejects.toThrow(/platform_fee_check/);
    await freeze(a.id, a.fee);
    await expect(freeze(a.id, a.fee + 1)).rejects.toThrow();
    await expect(freeze(a.id, null, null)).rejects.toThrow(/fixed once set|platform_fee_check/);
  });

  it("a late cancellation fee and a no-show fee cannot carry a platform fee, whoever writes it", async () => {
    const def = (await adminQuery(`select pg_get_constraintdef(oid) d from pg_constraint where conname='payment_charge_attempts_platform_fee_check'`)).rows[0].d as string;
    expect(def).toMatch(/charge_reason = 'session_payment'/);
  });

  it("Stripe's fee refunds are recorded once each, in any order, and never add up to more than the fee", async () => {
    const a = await seedAttempt("US");
    await freeze(a.id, a.fee);
    const one = { id: "fr_1", amount: 45, created: 1766500000 };
    const two = { id: "fr_2", amount: 68, created: 1766500100 };
    expect(await record(a.id, a.fee, [])).toBe("ok");
    expect(await state(a.id)).toEqual({ returned: 0, parts: 0, checked: true });
    expect(await record(a.id, a.fee, [two])).toBe("ok");
    expect(await record(a.id, a.fee, [one])).toBe("ok"); // an older answer arriving later takes nothing away
    expect(await record(a.id, a.fee, [one, two])).toBe("ok");
    expect(await state(a.id)).toEqual({ returned: 113, parts: 2, checked: true });
    expect(await record(a.id, a.fee, [{ id: "fr_3", amount: 1, created: 1766500200 }])).toBe("returns_conflict");
    expect(await record(a.id, a.fee, [{ ...one, amount: 44 }])).toBe("returns_conflict");
    expect(await record(a.id, a.fee, [{ id: "", amount: 1, created: 1 }])).toBe("returns_conflict");
    expect(await record(a.id, a.fee, { id: "fr_9" })).toBe("returns_conflict");
    expect(await state(a.id)).toEqual({ returned: 113, parts: 2, checked: true });
    await expect(adminQuery(`update public.payment_charge_attempts set platform_fee_refunded_cents=0 where id=$1`, [a.id])).rejects.toThrow(/always the sum of platform_fee_returns/);
    await expect(adminQuery(`update public.payment_charge_attempts set platform_fee_returns='[]' where id=$1`, [a.id])).rejects.toThrow(/never changed or removed/);
  });

  it("a part Stripe took back when a refund failed is an entry of its own, and only such an entry may be negative", async () => {
    const a = await seedAttempt("US");
    await freeze(a.id, a.fee);
    const back = { id: "fr_1", amount: 57, created: 1 }, taken = { id: "txn_1", amount: -57, created: 2, failed_refund: "re_1" };
    expect(await record(a.id, a.fee, [back])).toBe("ok");
    expect(await record(a.id, a.fee, [{ ...taken, failed_refund: undefined }])).toBe("returns_conflict");
    expect(await record(a.id, a.fee, [{ ...taken, amount: 57 }])).toBe("returns_conflict");
    expect(await record(a.id, a.fee, [{ ...taken, amount: -58 }])).toBe("returns_conflict");
    for (let i = 0; i < 2; i++) expect(await record(a.id, a.fee, [back, taken])).toBe("ok");
    expect(await state(a.id)).toEqual({ returned: 0, parts: 2, checked: true });
    expect(await record(a.id, a.fee, [{ id: "fr_2", amount: 57, created: 3 }])).toBe("returns_conflict");
    expect(await record(a.id, a.fee, [{ id: "fr_2", amount: 56, created: 3, dispute: "dp_1" }])).toBe("ok");
    expect(await state(a.id)).toEqual({ returned: 56, parts: 3, checked: true });
  });

  it("a part returned by hand after Stripe took it back is kept, up to what was taken back for that refund", async () => {
    const a = await seedAttempt("US");
    await freeze(a.id, a.fee);
    const open = async () => (await adminQuery(`select public.platform_fee_taken_back_open(false, (select studio_id from public.payment_charge_attempts where id=$1), 100) id`, [a.id])).rows.map((r) => r.id);
    const back = { id: "fr_1", amount: 113, created: 1 }, taken = { id: "txn_1", amount: -113, created: 2, failed_refund: "re_1" };
    const hand = { id: "txn_2", amount: 100, created: 3, returned_for: "re_1" };
    expect(await record(a.id, a.fee, [back, hand])).toBe("returns_conflict");
    expect(await record(a.id, a.fee, [back, taken])).toBe("ok");
    expect(await open()).toEqual([a.id]);
    expect(await record(a.id, a.fee, [{ ...hand, amount: 114 }])).toBe("returns_conflict");
    expect(await record(a.id, a.fee, [{ ...hand, returned_for: "re_2" }])).toBe("returns_conflict");
    expect(await record(a.id, a.fee, [{ ...hand, amount: -1 }])).toBe("returns_conflict");
    for (let i = 0; i < 2; i++) expect(await record(a.id, a.fee, [back, taken, hand])).toBe("ok");
    expect(await state(a.id)).toEqual({ returned: 100, parts: 3, checked: true });
    expect(await open()).toEqual([a.id]);
    expect(await record(a.id, a.fee, [{ id: "txn_3", amount: 13, created: 4, returned_for: "re_1" }])).toBe("ok");
    expect(await state(a.id)).toEqual({ returned: 113, parts: 4, checked: true });
    expect(await open()).toEqual([]);
    expect(await record(a.id, a.fee, [{ id: "txn_4", amount: 1, created: 5, returned_for: "re_1" }])).toBe("returns_conflict");
  });

  it("one failed refund has one entry, whichever of two arrives first, also at the same moment", async () => {
    const operator = { id: "operator:re_1", amount: -57, created: 2, failed_refund: "re_1" }, stripes = { id: "txn_1", amount: -57, created: 3, failed_refund: "re_1" };
    const back = { id: "fr_1", amount: 57, created: 1 };
    for (const [first, second] of [[operator, stripes], [stripes, operator]]) {
      const a = await seedAttempt("US");
      await freeze(a.id, a.fee);
      expect(await Promise.all([record(a.id, a.fee, [back, first]), record(a.id, a.fee, [back, second])])).toEqual(["ok", "ok"]);
      expect(await state(a.id)).toEqual({ returned: 0, parts: 2, checked: true });
      expect(await record(a.id, a.fee, [back, { ...second, id: "txn_9", amount: -56 }])).toBe("returns_conflict");
      const b = await seedAttempt("US");
      await freeze(b.id, b.fee);
      expect(await record(b.id, b.fee, [back, first, second])).toBe("returns_conflict");
    }
  });

  it("an operator can note that nothing was taken back, which closes the payment; a plain return of 0 stays refused", async () => {
    const a = await seedAttempt("US");
    await freeze(a.id, a.fee);
    const back = { id: "fr_1", amount: 57, created: 1 };
    expect(await record(a.id, a.fee, [back])).toBe("ok");
    await adminQuery(`update public.payment_charge_attempts set platform_fee_checked_at=null where id=$1`, [a.id]);
    expect(await record(a.id, a.fee, [{ id: "fr_2", amount: 0, created: 2 }])).toBe("returns_conflict");
    expect(await record(a.id, a.fee, [{ id: "operator:re_1", amount: 0, created: 2, failed_refund: "re_1" }])).toBe("ok");
    expect(await state(a.id)).toEqual({ returned: 57, parts: 2, checked: true });
  });

  it("the accounts to ask come the longest unasked first", async () => {
    const [a, b] = [await seedAttempt("US"), await seedAttempt("CA")];
    const studio = new Map<string, string>();
    for (const x of [a, b]) {
      await freeze(x.id, x.fee);
      const sid = (await adminQuery(`select studio_id from public.payment_charge_attempts where id=$1`, [x.id])).rows[0].studio_id as string;
      await makeLive(sid);
      studio.set(sid, x.id);
    }
    const order = async () => (await adminQuery(`select studio_id, payment_id from public.platform_fee_accounts(true)`)).rows.filter((r) => studio.has(r.studio_id));
    expect((await order()).every((r) => studio.get(r.studio_id) === r.payment_id)).toBe(true);
    const asked = (id: string, at: string) => adminQuery(`update public.payment_charge_attempts set platform_fee_disputes_asked_at=$2 where id=$1`, [id, at]);
    await asked(a.id, "2026-12-02T00:00:00Z");
    expect((await order()).map((r) => r.payment_id)).toEqual([b.id, a.id]);
    await asked(b.id, "2026-12-03T00:00:00Z");
    expect((await order()).map((r) => r.payment_id)).toEqual([a.id, b.id]);
  });

  it("a return after a lost dispute is kept apart, the operator sees both totals, and only live payments count", async () => {
    const a = await seedAttempt("US");
    await freeze(a.id, a.fee);
    const studioId = (await adminQuery(`select studio_id from public.payment_charge_attempts where id=$1`, [a.id])).rows[0].studio_id as string;
    expect(await record(a.id, a.fee, [{ id: "fr_1", amount: 45, created: 1 }, { id: "fr_2", amount: 68, created: 2, dispute: "dp_1" }])).toBe("ok");
    expect((await adminQuery(`select platform_fee_returns r from public.payment_charge_attempts where id=$1`, [a.id])).rows[0].r).toEqual([{ id: "fr_1", amount: 45, created: 1 }, { id: "fr_2", amount: 68, created: 2, dispute: "dp_1" }]);
    expect(await record(a.id, a.fee, [{ id: "fr_2", amount: 68, created: 2 }])).toBe("returns_conflict");
    const totals = async () => (await adminQuery(`select currency, payments::int, fee_cents::int, returned_cents::int, returned_for_disputes_cents::int, unchecked_payments::int, unchecked_fee_cents::int from public.platform_fee_totals($1)`, [studioId])).rows;
    expect(await totals()).toEqual([]);
    await makeLive(studioId);
    expect(await totals()).toEqual([{ currency: "usd", payments: 1, fee_cents: 113, returned_cents: 113, returned_for_disputes_cents: 68, unchecked_payments: 0, unchecked_fee_cents: 0 }]);
    await adminQuery(`update public.payment_charge_attempts set platform_fee_checked_at=null where id=$1`, [a.id]);
    expect(await totals()).toEqual([{ currency: "usd", payments: 1, fee_cents: 113, returned_cents: 0, returned_for_disputes_cents: 0, unchecked_payments: 1, unchecked_fee_cents: 113 }]);
    const accounts = async (live: boolean) => (await adminQuery(`select studio_id from public.platform_fee_accounts($1)`, [live])).rows.map((r) => r.studio_id);
    expect([(await accounts(true)).filter((x) => x === studioId).length, (await accounts(false)).includes(studioId)]).toEqual([1, false]);
  });

  it("another fee amount or another fee object at Stripe is reported and nothing is written", async () => {
    const a = await seedAttempt("US");
    expect(await record(a.id, a.fee, [])).toBe("no_fee");
    await freeze(a.id, a.fee);
    expect(await record(a.id, a.fee + 1, [])).toBe("fee_differs");
    expect((await state(a.id)).checked).toBe(false);
    expect(await record(a.id, a.fee, [])).toBe("ok");
    expect(await record(a.id, a.fee, [], "fee_other")).toBe("fee_differs");
    expect(await record("00000000-0000-4000-8000-000000000000", 1, [])).toBe("not_found");
  });
});
