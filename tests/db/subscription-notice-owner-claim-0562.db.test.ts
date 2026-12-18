import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, adminTx, asRole, closePool } from "./helpers/harness";

// 0562 (HON-70, Sam 18 Dec): with live billing enabled, each subscription notice goes to its own studio's verified owner.
// The claim reads every due notice, so each case runs in one transaction that parks every other notice and is rolled
// back, leaving the shared stack as it was. Synthetic owners only.

afterAll(closePool);

type Q = (t: string, p?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
const ROLLBACK = new Error("rollback");
async function rolledBack(fn: (q: Q) => Promise<void>) {
  await expect(adminTx(async (q) => { await fn(q as Q); throw ROLLBACK; })).rejects.toBe(ROLLBACK);
}

async function paidOwner() {
  const user = randomUUID();
  const email = user + "@example.test";
  await adminQuery("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [user, email]);
  const a = (await adminQuery("select public.claim_hone_signup($1,'solo','Synthetic studio','Test owner','US') as a", [user])).rows[0].a;
  const n = randomUUID();
  const r = (await adminQuery("select public.apply_hone_billing_invoice($1,$2,$3,'solo',$4,$5,$6,'initial_paid',now()) as result",
    ["evt_" + n, a.id, user, "cus_" + n, "sub_" + n, "in_" + n])).rows[0].result;
  expect(r).toBe("provisioned");
  return { user, email, attempt: a.id as string };
}
const park = (q: Q, attempts: string[]) =>
  q("update public.hone_subscription_notices set retry_at = now() + interval '1 day' where not (attempt_id = any($1::uuid[]))", [attempts]);
const claim = async (q: Q) => {
  await q("set local role service_role");
  const r = (await q("select public.claim_hone_subscription_notice_for_owner() as n")).rows[0].n as Record<string, unknown> | null;
  await q("reset role");
  return r;
};

describe("0562 claim_hone_subscription_notice_for_owner", () => {
  it("hands each due notice to its own verified owner, one at a time, then nothing", async () => {
    const a = await paidOwner();
    const b = await paidOwner();
    await rolledBack(async (q) => {
      await park(q, [a.attempt, b.attempt]);
      const first = await claim(q);
      const second = await claim(q);
      expect([first?.recipient, second?.recipient].sort()).toEqual([a.email, b.email].sort());
      expect(first).toMatchObject({ kind: "receipt", lease: expect.any(String) });
      expect(await claim(q)).toBeNull();
    });
  });

  it("skips a notice whose owner's email is no longer confirmed", async () => {
    const a = await paidOwner();
    await rolledBack(async (q) => {
      await park(q, [a.attempt]);
      await q("update auth.users set email_confirmed_at = null where id = $1", [a.user]);
      expect(await claim(q)).toBeNull();
    });
  });

  it("authorize still requires the claimed notice's own recipient", async () => {
    const a = await paidOwner();
    await rolledBack(async (q) => {
      await park(q, [a.attempt]);
      const n = await claim(q);
      const hash = "a".repeat(64);
      const other = (await q("select public.authorize_hone_subscription_notice($1,$2,$3,$4,null) ok", [n?.id, n?.lease, "someone-else@example.test", hash])).rows[0].ok;
      expect(other).toBe(false);
      const own = (await q("select public.authorize_hone_subscription_notice($1,$2,$3,$4,null) ok", [n?.id, n?.lease, a.email, hash])).rows[0].ok;
      expect(own).toBe(true);
    });
  });

  it("only service_role can run it", async () => {
    for (const [role, want] of [["anon", false], ["authenticated", false], ["service_role", true]] as const) {
      const ok = await asRole(role, (q) => q("select has_function_privilege($1, 'public.claim_hone_subscription_notice_for_owner()', 'execute') ok", [role]));
      expect(ok.rows[0].ok).toBe(want);
    }
  });
});
