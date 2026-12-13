// HON-203 (launch blocker): in production every due subscription notice goes to its own studio owner. 0387's claim only
// returns notices addressed to one test inbox, so 0445 adds claim_hone_owner_subscription_notice(), the same claim without
// that filter, for the service role only. Authorize and finish are 0387's, unchanged: lease, payload hash and sent_at still
// make a notice go out at most once. The worker's mode decision: tests/lib/subscriptions/notice-route.test.ts.

import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, closePool, userQuery } from "./helpers/harness";

afterAll(closePool);

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);

async function paidOwner() {
  const user = randomUUID();
  const email = user + "@example.test";
  await adminQuery("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [user, email]);
  const attempt = (await adminQuery("select public.claim_hone_signup($1,'solo','Notice studio','Test owner','US') as a", [user])).rows[0].a;
  const n = randomUUID();
  const result = (
    await adminQuery("select public.apply_hone_billing_invoice($1,$2,$3,'solo',$4,$5,$6,'initial_paid',now()) as r", [
      "evt_" + n, attempt.id, user, "cus_" + n, "sub_" + n, "in_" + n,
    ])
  ).rows[0].r;
  expect(result).toBe("provisioned");
  const notice = (
    await adminQuery("select id from public.hone_subscription_notices where attempt_id=$1 and kind='receipt'", [attempt.id])
  ).rows[0].id as string;
  return { user, email, notice };
}

type Claimed = { id: string; lease: string; recipient: string; deadline: string | null };
const claimOwner = async () => (await adminQuery("select public.claim_hone_owner_subscription_notice() as n")).rows[0].n as Claimed | null;

// Drains every claimable notice (the stack may hold other suites' rows) and returns what was claimed.
async function drain(): Promise<Claimed[]> {
  const out: Claimed[] = [];
  for (let i = 0; i < 500; i++) {
    const n = await claimOwner();
    if (!n || (n as { needs_review?: boolean }).needs_review) break;
    out.push(n);
  }
  return out;
}
const mine = (claimed: Claimed[], ids: string[]) => claimed.filter((n) => ids.includes(n.id));
const authorize = async (n: Claimed, recipient: string, hash: string, lease = n.lease) =>
  (await adminQuery("select public.authorize_hone_subscription_notice($1,$2,$3,$4,$5) as ok", [n.id, lease, recipient, hash, n.deadline]))
    .rows[0].ok as boolean;
const finish = async (id: string, lease: string) =>
  (await adminQuery("select public.finish_hone_subscription_notice($1,$2) as ok", [id, lease])).rows[0].ok as boolean;
const expireLease = (id: string) => adminQuery("update public.hone_subscription_notices set retry_at=now() where id=$1", [id]);

describe("claim_hone_owner_subscription_notice (0445)", () => {
  it("claims each owner's due notice exactly once, addressed to that owner, and a second claim finds nothing of theirs", async () => {
    const a = await paidOwner();
    const b = await paidOwner();
    const first = mine(await drain(), [a.notice, b.notice]);
    expect(first.map((n) => [n.id, n.recipient]).sort()).toEqual([[a.notice, a.email], [b.notice, b.email]].sort());
    expect(mine(await drain(), [a.notice, b.notice])).toEqual([]);
  });

  it("two workers claiming at once never get the same notice", async () => {
    const owners = await Promise.all([paidOwner(), paidOwner(), paidOwner()]);
    const ids = owners.map((o) => o.notice);
    const rounds = await Promise.all([drain(), drain()]);
    const got = rounds.flatMap((r) => mine(r, ids)).map((n) => n.id);
    expect(got.sort()).toEqual([...ids].sort());
  });

  it("authorize binds the owner's address and the lease; finish is once; a sent notice is never claimed again", async () => {
    const a = await paidOwner();
    const b = await paidOwner();
    const [n] = mine(await drain(), [a.notice]);
    expect(await authorize(n, b.email, HASH_A)).toBe(false);
    expect(await authorize(n, a.email, HASH_A, randomUUID())).toBe(false);
    expect(await authorize(n, a.email, HASH_A)).toBe(true);
    expect(await finish(n.id, randomUUID())).toBe(false);
    expect(await finish(n.id, n.lease)).toBe(true);
    expect(await finish(n.id, n.lease)).toBe(false);
    await expireLease(n.id);
    expect(mine(await drain(), [a.notice])).toEqual([]);
  });

  it("a retry after an ambiguous send reclaims the same notice, must reuse the same message, and the old lease is dead", async () => {
    const a = await paidOwner();
    const [n] = mine(await drain(), [a.notice]);
    expect(await authorize(n, a.email, HASH_A)).toBe(true);
    await expireLease(n.id);
    const [again] = mine(await drain(), [a.notice]);
    expect(again.id).toBe(n.id);
    expect(again.lease).not.toBe(n.lease);
    expect(await finish(n.id, n.lease)).toBe(false);
    expect(await authorize(again, a.email, HASH_B)).toBe(false);
    expect(await authorize(again, a.email, HASH_A)).toBe(true);
    expect(await finish(again.id, again.lease)).toBe(true);
    await expireLease(n.id);
    expect(mine(await drain(), [a.notice])).toEqual([]);
  });

  it("a notice first handed to the mail provider over 23 hours ago is left for review, never re-sent", async () => {
    const a = await paidOwner();
    await adminQuery("update public.hone_subscription_notices set first_send_at=now()-interval '24 hours', payload_hash=$2 where id=$1", [
      a.notice, HASH_A,
    ]);
    expect(mine(await drain(), [a.notice])).toEqual([]);
    expect(await claimOwner()).toEqual({ needs_review: true });
  });

  it("does not change 0387's test-inbox claim: it still returns only that inbox's notice", async () => {
    const a = await paidOwner();
    const b = await paidOwner();
    const n = (await adminQuery("select public.claim_hone_subscription_notice($1) as n", [a.email])).rows[0].n;
    expect(n).toMatchObject({ id: a.notice, recipient: a.email });
    expect((await adminQuery("select public.claim_hone_subscription_notice($1) as n", [a.email])).rows[0].n).toBeNull();
    expect(mine(await drain(), [a.notice, b.notice]).map((x) => x.id)).toEqual([b.notice]);
  });

  it("only the service role can call it", async () => {
    const rows = (
      await adminQuery(
        `select r, has_function_privilege(r, 'public.claim_hone_owner_subscription_notice()', 'execute') ok
         from unnest(array['anon','authenticated','service_role']) r`,
      )
    ).rows.map((r) => [r.r, r.ok]);
    expect(rows).toEqual([["anon", false], ["authenticated", false], ["service_role", true]]);
    const acl = (
      await adminQuery("select proacl::text[] acl from pg_proc where oid='public.claim_hone_owner_subscription_notice()'::regprocedure")
    ).rows[0].acl as string[];
    expect(acl.some((e) => e.startsWith("=X"))).toBe(false);
    const a = await paidOwner();
    await expect(userQuery(a.user, "select public.claim_hone_owner_subscription_notice()")).rejects.toThrow(/permission denied/);
  });
});
