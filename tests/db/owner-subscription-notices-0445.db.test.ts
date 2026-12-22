// HON-203 (launch blocker): in production every due subscription notice goes to its own studio owner. 0387's claim only
// returns notices addressed to one test inbox, so 0445 adds claim_hone_owner_subscription_notice(), the same claim without
// that filter, for the service role only. Authorize and finish are 0387's, unchanged: lease, payload hash and sent_at still
// make a notice go out at most once. The worker's mode decision: tests/lib/subscriptions/notice-route.test.ts.

import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { verifyAuthUser, adminTx, adminQuery, closePool, userQuery } from "./helpers/harness";

afterAll(closePool);

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);

async function paidOwner() {
  const user = randomUUID();
  const email = user + "@example.test";
  await adminQuery("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [user, email]);
  await verifyAuthUser(user);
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
// A separate connection holds only unrelated rows. Both real workers can race for
// the fixture via SKIP LOCKED. A concurrent foreign insert aborts the claim before commit.
async function isolated<T>(ids: string[], run: () => Promise<T>) {
  return adminTx(async (q) => {
    await q("select id from public.hone_subscription_notices where not (id = any($1::uuid[])) for update skip locked", [ids]);
    return run();
  });
}

async function worker(ids: string[]) {
  const out: Claimed[] = [];
  for (let i = 0; i <= ids.length; i++) {
    const n = await adminTx(async (q) => {
      const row = (await q("select public.claim_hone_owner_subscription_notice() as n")).rows[0].n;
      if (!row || row.needs_review) return null;
      expect(ids).toContain(row.id);
      return row;
    });
    if (!n) return out;
    out.push(n);
  }
  throw new Error("Claimed more notices than the fixture created");
}
const drain = (ids: string[]) => isolated(ids, () => worker(ids));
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
    const first = (await drain([a.notice, b.notice]));
    expect(first.map((n) => [n.id, n.recipient]).sort()).toEqual([[a.notice, a.email], [b.notice, b.email]].sort());
    expect((await drain([a.notice, b.notice]))).toEqual([]);
  });

  it("leaves an unrelated owner's lease and retry timestamp unchanged", async () => {
    const other = await paidOwner();
    const ours = await paidOwner();
    const read = async () => (await adminQuery("select lease, retry_at::text from public.hone_subscription_notices where id=$1", [other.notice])).rows[0];
    const before = await read();
    expect(before).toBeDefined();
    expect((await drain([ours.notice])).map(n => n.id)).toEqual([ours.notice]);
    expect(await read()).toEqual(before);
  });

  it("two workers claiming at once never get the same notice", async () => {
    const owners = await Promise.all([paidOwner(), paidOwner(), paidOwner()]);
    const ids = owners.map((o) => o.notice);
    const rounds = await isolated(ids, () => Promise.all([worker(ids), worker(ids)]));
    const got = rounds.flat().map((n) => n.id);
    expect(got.sort()).toEqual([...ids].sort());
  });

  it("authorize binds the owner's address and the lease; finish is once; a sent notice is never claimed again", async () => {
    const a = await paidOwner();
    const b = await paidOwner();
    const [n] = (await drain([a.notice]));
    expect(await authorize(n, b.email, HASH_A)).toBe(false);
    expect(await authorize(n, a.email, HASH_A, randomUUID())).toBe(false);
    expect(await authorize(n, a.email, HASH_A)).toBe(true);
    expect(await finish(n.id, randomUUID())).toBe(false);
    expect(await finish(n.id, n.lease)).toBe(true);
    expect(await finish(n.id, n.lease)).toBe(false);
    await expireLease(n.id);
    expect((await drain([a.notice]))).toEqual([]);
  });

  it("a retry after an ambiguous send reclaims the same notice, must reuse the same message, and the old lease is dead", async () => {
    const a = await paidOwner();
    const [n] = (await drain([a.notice]));
    expect(await authorize(n, a.email, HASH_A)).toBe(true);
    await expireLease(n.id);
    const [again] = (await drain([a.notice]));
    expect(again.id).toBe(n.id);
    expect(again.lease).not.toBe(n.lease);
    expect(await finish(n.id, n.lease)).toBe(false);
    expect(await authorize(again, a.email, HASH_B)).toBe(false);
    expect(await authorize(again, a.email, HASH_A)).toBe(true);
    expect(await finish(again.id, again.lease)).toBe(true);
    await expireLease(n.id);
    expect((await drain([a.notice]))).toEqual([]);
  });

  it("a notice first handed to the mail provider over 23 hours ago is left for review, never re-sent", async () => {
    const a = await paidOwner();
    const rollback = new Error("rollback expired fixture");
    await expect(isolated([a.notice], () => adminTx(async (q) => {
      await q("update public.hone_subscription_notices set first_send_at=now()-interval '24 hours', payload_hash=$2 where id=$1", [a.notice, HASH_A]);
      for (let i = 0; i < 2; i++) {
        expect((await q("select public.claim_hone_owner_subscription_notice() as n")).rows[0].n).toEqual({ needs_review: true });
      }
      throw rollback;
    }))).rejects.toBe(rollback);
  });

  it("does not change 0387's test-inbox claim: it still returns only that inbox's notice", async () => {
    const a = await paidOwner();
    const b = await paidOwner();
    const n = (await adminQuery("select public.claim_hone_subscription_notice($1) as n", [a.email])).rows[0].n;
    expect(n).toMatchObject({ id: a.notice, recipient: a.email });
    expect((await adminQuery("select public.claim_hone_subscription_notice($1) as n", [a.email])).rows[0].n).toBeNull();
    expect((await drain([a.notice, b.notice])).map((x) => x.id)).toEqual([b.notice]);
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
