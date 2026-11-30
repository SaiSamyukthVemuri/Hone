import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, closePool } from "./helpers/harness";
import { cleanupPaymentScenario, seedQuickCheckoutScenario } from "./helpers/payment-seed";

// 0402: studio_payment_settings.stripe_platform. Synthetic values only. Proves the column shape, both constraints, the backfill statement
// (against rows seeded the way pre-0402 accounts look), and that the column carries the table's existing privileges like its neighbours.
const UP = readFileSync("supabase/migrations/0402_studio_payment_settings_stripe_platform.sql", "utf8");
const BACKFILL = UP.replace(/--[^\n]*/g, "").match(/update public\.studio_payment_settings[\s\S]*?;/)?.[0] ?? "";
const created: string[] = [];

async function studioWithAccount() {
  const s = await seedQuickCheckoutScenario({ attempt: "none" });
  created.push(s.studioId);
  return s;
}
const platformOf = async (studioId: string) =>
  (await adminQuery(`select stripe_platform from public.studio_payment_settings where studio_id = $1`, [studioId])).rows.map((r) => r.stripe_platform as string | null);

afterAll(async () => {
  for (const id of created) await cleanupPaymentScenario(id).catch(() => undefined);
  await closePool();
});

describe("0402: the column", () => {
  it("is a nullable text column with NO default", async () => {
    const r = await adminQuery(
      `select data_type, is_nullable, column_default from information_schema.columns where table_schema = 'public' and table_name = 'studio_payment_settings' and column_name = 'stripe_platform'`,
    );
    expect(r.rows).toEqual([{ data_type: "text", is_nullable: "YES", column_default: null }]);
  });
  it("a new account row starts NULL: nothing defaults it to CA", async () => {
    const s = await studioWithAccount();
    expect(await platformOf(s.studioId)).toEqual([null]);
  });
  it("accepts CA and US, and refuses any other value", async () => {
    const s = await studioWithAccount();
    for (const v of ["CA", "US"]) {
      await adminQuery(`update public.studio_payment_settings set stripe_platform = $2 where studio_id = $1`, [s.studioId, v]);
      expect(await platformOf(s.studioId)).toEqual([v]);
    }
    for (const bad of ["GB", "ca", ""]) {
      await expect(adminQuery(`update public.studio_payment_settings set stripe_platform = $2 where studio_id = $1`, [s.studioId, bad])).rejects.toThrow(/studio_payment_settings_stripe_platform_check/);
    }
  });
  it("a recorded platform requires an account (a placeholder row cannot carry an owner)", async () => {
    const s = await studioWithAccount();
    await expect(adminQuery(`update public.studio_payment_settings set stripe_account_id = null, stripe_platform = 'CA' where studio_id = $1`, [s.studioId])).rejects.toThrow();
  });
});

describe("0402: the backfill statement", () => {
  it("is the migration's own statement", () => {
    expect(BACKFILL).toMatch(/set stripe_platform = 'CA'/);
  });
  it("sets CA on an account row with no platform, leaves a recorded US alone, and never touches a row without an account", async () => {
    const a = await studioWithAccount(); // account, NULL platform: a pre-0402 row
    const b = await studioWithAccount();
    await adminQuery(`update public.studio_payment_settings set stripe_platform = 'US' where studio_id = $1`, [b.studioId]);
    const before = (await adminQuery(`select count(*)::int as n from public.studio_payment_settings where stripe_account_id is not null and stripe_platform is null`)).rows[0].n;
    expect(before).toBeGreaterThanOrEqual(1);
    await adminQuery(BACKFILL);
    expect(await platformOf(a.studioId)).toEqual(["CA"]);
    expect(await platformOf(b.studioId)).toEqual(["US"]);
    const left = (await adminQuery(`select count(*)::int as n from public.studio_payment_settings where stripe_account_id is not null and stripe_platform is null`)).rows[0].n;
    expect(left).toBe(0);
    // idempotent
    await adminQuery(BACKFILL);
    expect(await platformOf(a.studioId)).toEqual(["CA"]);
  });
});

describe("0402: ownership is per (studio, mode, account), and the keys the resolvers rely on hold", () => {
  const ins = (studio: string, acct: string | null, live: boolean | null, platform: string | null) =>
    adminQuery(
      `insert into public.studio_payment_settings (studio_id, stripe_account_id, stripe_account_status, stripe_charges_enabled, stripe_payouts_enabled, stripe_livemode, stripe_platform)
       values ($1,$2,'enabled',true,true,$3,$4)`,
      [studio, acct, live, platform],
    );
  it("one studio holds a CA-owned TEST account and a US-owned LIVE account at once, and each mode's row reads back its own owner", async () => {
    const s = await studioWithAccount(); // its test row, NULL platform
    await adminQuery(`update public.studio_payment_settings set stripe_platform = 'CA' where studio_id = $1`, [s.studioId]);
    await ins(s.studioId, `acct_live_${randomUUID().slice(0, 8)}`, true, "US");
    const r = await adminQuery(`select stripe_livemode, stripe_platform from public.studio_payment_settings where studio_id = $1 order by stripe_livemode`, [s.studioId]);
    expect(r.rows).toEqual([{ stripe_livemode: false, stripe_platform: "CA" }, { stripe_livemode: true, stripe_platform: "US" }]);
    // The resolver's exact filter returns exactly one row per mode.
    for (const [live, want] of [[false, "CA"], [true, "US"]] as const) {
      const q = await adminQuery(
        `select stripe_platform from public.studio_payment_settings where studio_id = $1 and stripe_livemode = $2 and stripe_account_id is not null limit 1`,
        [s.studioId, live],
      );
      expect(q.rows).toEqual([{ stripe_platform: want }]);
    }
  });
  it("a second row for the same (studio, mode) is refused (0103), so (studio, mode) names at most one account", async () => {
    const s = await studioWithAccount();
    await expect(ins(s.studioId, `acct_dup_${randomUUID().slice(0, 8)}`, false, null)).rejects.toThrow(/duplicate key|unique/i);
  });
  it("an account id is unique across studios (0032), so (account id, event mode) names at most one row for the webhook's maybeSingle", async () => {
    const a = await studioWithAccount();
    const b = await seedQuickCheckoutScenario({ attempt: "none", connect: "missing_account" });
    created.push(b.studioId);
    const acct = (await adminQuery(`select stripe_account_id from public.studio_payment_settings where studio_id = $1`, [a.studioId])).rows[0].stripe_account_id as string;
    await expect(ins(b.studioId, acct, false, null)).rejects.toThrow(/duplicate key|unique/i);
  });
  it("a livemode-null placeholder row carries no account and no platform (it can never match the resolver's filter)", async () => {
    const b = await seedQuickCheckoutScenario({ attempt: "none", connect: "missing_account" });
    created.push(b.studioId);
    await ins(b.studioId, null, null, null);
    const q = await adminQuery(`select count(*)::int as n from public.studio_payment_settings where studio_id = $1 and stripe_livemode = false and stripe_account_id is not null`, [b.studioId]);
    expect(q.rows[0].n).toBe(0);
    await expect(ins(b.studioId, null, null, "CA")).rejects.toThrow(/studio_payment_settings_stripe_platform_account_check/);
  });
});

describe("0402: privileges match the neighbouring columns", () => {
  it.each(["anon", "authenticated", "service_role"])("%s has exactly the same select and update privilege on stripe_platform as on stripe_account_country", async (role) => {
    const q = (col: string, priv: string) =>
      adminQuery(`select has_column_privilege($1, 'public.studio_payment_settings', $2, $3) as ok`, [role, col, priv]).then((r) => r.rows[0].ok as boolean);
    for (const priv of ["select", "update", "insert"]) {
      expect(await q("stripe_platform", priv), `${role} ${priv}`).toBe(await q("stripe_account_country", priv));
    }
  });
  it("row level security is still on", async () => {
    const r = await adminQuery(`select relrowsecurity from pg_class where oid = 'public.studio_payment_settings'::regclass`);
    expect(r.rows[0].relrowsecurity).toBe(true);
  });
});
