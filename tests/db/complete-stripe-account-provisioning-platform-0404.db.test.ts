import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, closePool, seedStudio } from "./helpers/harness";

// 0404 (#1821 Codex P2 u7OT): complete_stripe_account_provisioning binds the account AND its owning platform in ONE statement. Synthetic data
// only. Every account id is namespaced: studio_payment_settings.stripe_account_id is globally unique.
const NS = randomUUID().slice(0, 8);
let n = 0;
const acct = () => `acct_p0404_${NS}_${++n}`;

afterAll(async () => {
  await closePool();
});

type Claim = { attempt_id: string; out_processing_claim_token: string };
async function open(studioId: string, livemode = false): Promise<Claim> {
  const { rows } = await adminQuery(`select * from public.create_or_claim_stripe_account_provisioning($1, $2)`, [studioId, livemode]);
  return rows[0] as Claim;
}
// The legacy (pre-#1821) call shape: FOUR arguments, positional.
const completeLegacy = (c: Claim, account: string, livemode = false) =>
  adminQuery(`select public.complete_stripe_account_provisioning($1, $2, $3, $4)`, [c.attempt_id, c.out_processing_claim_token, account, livemode]);
// The legacy shape as PostgREST sends it: named arguments, four of them.
const completeLegacyNamed = (c: Claim, account: string, livemode = false) =>
  adminQuery(
    `select public.complete_stripe_account_provisioning(p_attempt_id => $1, p_claim_token => $2, p_stripe_account_id => $3, p_stripe_livemode => $4)`,
    [c.attempt_id, c.out_processing_claim_token, account, livemode],
  );
const completeWith = (c: Claim, account: string, platform: string | null, livemode = false) =>
  adminQuery(`select public.complete_stripe_account_provisioning($1, $2, $3, $4, $5)`, [c.attempt_id, c.out_processing_claim_token, account, livemode, platform]);
const rowOf = async (studioId: string, livemode = false) =>
  (await adminQuery(`select stripe_account_id, stripe_platform from public.studio_payment_settings where studio_id = $1 and stripe_livemode = $2`, [studioId, livemode])).rows;
const attemptStatus = async (id: string) => (await adminQuery(`select status from public.stripe_account_provisioning_attempts where id = $1`, [id])).rows[0]?.status as string;
// A binding made before 0402/0404: the account is on the row with NO owner recorded.
async function preBound(studioId: string, account: string, platform: string | null, livemode = false) {
  await adminQuery(
    `insert into public.studio_payment_settings (studio_id, stripe_account_id, stripe_livemode, stripe_platform) values ($1, $2, $3, $4)
     on conflict on constraint studio_payment_settings_studio_mode_uniq do update set stripe_account_id = excluded.stripe_account_id, stripe_platform = excluded.stripe_platform`,
    [studioId, account, livemode, platform],
  );
}

describe("0404: one function, no ambiguous overload", () => {
  it("exactly one complete_stripe_account_provisioning exists, with the platform as a defaulted fifth argument", async () => {
    const r = await adminQuery(
      `select pg_get_function_arguments(p.oid) as args, p.pronargdefaults as defaults from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
        where ns.nspname = 'public' and p.proname = 'complete_stripe_account_provisioning'`,
    );
    expect(r.rows).toEqual([{ args: "p_attempt_id uuid, p_claim_token uuid, p_stripe_account_id text, p_stripe_livemode boolean, p_stripe_platform text DEFAULT NULL::text", defaults: 1 }]);
  });
});

describe("0404: the bind records the owner in the same statement", () => {
  it("a LEGACY four-argument call (positional) records CA", async () => {
    const s = await seedStudio("p0404-legacy");
    const a = acct();
    await completeLegacy(await open(s.studioId), a);
    expect(await rowOf(s.studioId)).toEqual([{ stripe_account_id: a, stripe_platform: "CA" }]);
  });
  it("the legacy NAMED call shape PostgREST uses also works and records CA", async () => {
    const s = await seedStudio("p0404-named");
    const a = acct();
    await completeLegacyNamed(await open(s.studioId), a);
    expect(await rowOf(s.studioId)).toEqual([{ stripe_account_id: a, stripe_platform: "CA" }]);
  });
  it("an explicit US call records US, and an explicit CA call records CA", async () => {
    const u = await seedStudio("p0404-us");
    const au = acct();
    await completeWith(await open(u.studioId), au, "US");
    expect(await rowOf(u.studioId)).toEqual([{ stripe_account_id: au, stripe_platform: "US" }]);
    const c = await seedStudio("p0404-ca");
    const ac = acct();
    await completeWith(await open(c.studioId), ac, "CA");
    expect(await rowOf(c.studioId)).toEqual([{ stripe_account_id: ac, stripe_platform: "CA" }]);
  });
  it("the binding is mode-scoped: a US live bind leaves a CA test row untouched", async () => {
    const s = await seedStudio("p0404-modes");
    const t = acct(), l = acct();
    await completeWith(await open(s.studioId, false), t, "CA", false);
    await completeWith(await open(s.studioId, true), l, "US", true);
    expect(await rowOf(s.studioId, false)).toEqual([{ stripe_account_id: t, stripe_platform: "CA" }]);
    expect(await rowOf(s.studioId, true)).toEqual([{ stripe_account_id: l, stripe_platform: "US" }]);
  });
  it("a value other than CA or US is refused before anything is written", async () => {
    const s = await seedStudio("p0404-bad");
    const c = await open(s.studioId);
    for (const bad of ["GB", "ca", ""]) {
      await expect(completeWith(c, acct(), bad)).rejects.toThrow(/p_stripe_platform must be CA or US/);
    }
    expect(await rowOf(s.studioId)).toEqual([]);
    expect(await attemptStatus(c.attempt_id)).not.toBe("succeeded");
  });
});

describe("0404: an already-bound row", () => {
  it("a NULL owner is FILLED IN by an explicit call (self-healing)", async () => {
    const s = await seedStudio("p0404-heal-us");
    const a = acct();
    const c = await open(s.studioId);
    await preBound(s.studioId, a, null);
    await completeWith(c, a, "US");
    expect(await rowOf(s.studioId)).toEqual([{ stripe_account_id: a, stripe_platform: "US" }]);
    expect(await attemptStatus(c.attempt_id)).toBe("succeeded");
  });
  it("a NULL owner is filled with CA by a legacy call", async () => {
    const s = await seedStudio("p0404-heal-legacy");
    const a = acct();
    const c = await open(s.studioId);
    await preBound(s.studioId, a, null);
    await completeLegacy(c, a);
    expect(await rowOf(s.studioId)).toEqual([{ stripe_account_id: a, stripe_platform: "CA" }]);
  });
  it("the same owner is a no-op, and a legacy (unspecified) call never overrides a recorded owner", async () => {
    const s = await seedStudio("p0404-noop");
    const a = acct();
    const c1 = await open(s.studioId);
    await preBound(s.studioId, a, "US");
    await completeWith(c1, a, "US");
    expect(await rowOf(s.studioId)).toEqual([{ stripe_account_id: a, stripe_platform: "US" }]);
    const t = await seedStudio("p0404-noop2");
    const b = acct();
    const c2 = await open(t.studioId);
    await preBound(t.studioId, b, "US");
    await completeLegacy(c2, b);
    expect(await rowOf(t.studioId)).toEqual([{ stripe_account_id: b, stripe_platform: "US" }]);
  });
  it("a CONFLICTING explicit owner for the same account is REFUSED and nothing changes", async () => {
    const s = await seedStudio("p0404-conflict");
    const a = acct();
    const c = await open(s.studioId);
    await preBound(s.studioId, a, "CA");
    await expect(completeWith(c, a, "US")).rejects.toThrow(/already recorded as owned by CA/);
    expect(await rowOf(s.studioId)).toEqual([{ stripe_account_id: a, stripe_platform: "CA" }]);
    expect(await attemptStatus(c.attempt_id)).not.toBe("succeeded");
  });
  it("a DIFFERENT account is still refused as in 0103", async () => {
    const s = await seedStudio("p0404-other");
    const a = acct();
    const c = await open(s.studioId);
    await preBound(s.studioId, a, "CA");
    await expect(completeWith(c, acct(), "CA")).rejects.toThrow(/already bound to/);
    expect(await rowOf(s.studioId)).toEqual([{ stripe_account_id: a, stripe_platform: "CA" }]);
  });
});

describe("0404: grants are exact", () => {
  it("service_role alone may execute; public, anon and authenticated may not", async () => {
    const sig = "public.complete_stripe_account_provisioning(uuid, uuid, text, boolean, text)";
    const r = await adminQuery(
      `select has_function_privilege('service_role', '${sig}', 'execute') as service_role,
              has_function_privilege('authenticated', '${sig}', 'execute') as authenticated,
              has_function_privilege('anon', '${sig}', 'execute') as anon`,
    );
    expect(r.rows).toEqual([{ service_role: true, authenticated: false, anon: false }]);
    const acl = await adminQuery(
      `select coalesce(string_agg(case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end || '=' || a.privilege_type, ',' order by 1), '') as acl
         from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
        where p.oid = '${sig}'::regprocedure and a.grantee <> p.proowner`,
    );
    expect(acl.rows[0].acl).toBe("service_role=EXECUTE");
  });
});
