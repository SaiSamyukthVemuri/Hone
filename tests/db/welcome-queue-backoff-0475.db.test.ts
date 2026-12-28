// 0475 (HON-260): failed welcome emails can never block a new signup's welcome, an older valid email is claimed again once
// its backoff passes, and a row at the attempt ceiling becomes 'exhausted' and is counted for the operator alert.
// Each case runs in one transaction that is rolled back, after parking every other owed row, so the untargeted claim
// (the webhook and cron drain) sees only the rows the case makes.
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { verifyAuthUser, adminQuery, adminTx, closePool, seedStudio, type UserQuery } from "./helpers/harness";

afterAll(closePool);

class RolledBack extends Error {}

async function isolated(fn: (q: UserQuery) => Promise<void>) {
  await adminTx(async (q) => {
    await q("update public.studio_welcome_emails set next_attempt_at = now() + interval '1 day' where status in ('pending','sending')");
    await fn(q);
    throw new RolledBack();
  }).catch((error) => {
    if (!(error instanceof RolledBack)) throw error;
  });
}

type Row = { attempts?: number; status?: string; age?: string; leaseLapsed?: boolean; nextAttempt?: string | null };
async function owed(q: UserQuery, label: string, row: Row = {}) {
  const studio = (await seedStudio(label)).studioId;
  await q(
    `insert into public.studio_welcome_emails(studio_id, plan, source, status, attempts, created_at, lease_until, next_attempt_at)
     values ($1, 'solo', 'paid', $2, $3, now() - $4::interval, case when $5 then now() - interval '1 minute' end,
             case when $6::text is null then null else now() + $6::interval end)`,
    [studio, row.status ?? "pending", row.attempts ?? 0, row.age ?? "0 seconds", row.leaseLapsed ?? false, row.nextAttempt ?? null],
  );
  return studio;
}
const claim = async (q: UserQuery) => (await q("select public.claim_studio_welcome_email(null) as w")).rows[0].w as { studio: string } | null;
const counts = async (q: UserQuery) => (await q("select public.hone_stuck_email_counts() as c")).rows[0].c as Record<string, number>;

describe("0475: the welcome queue cannot be blocked", () => {
  it("skips an expired unswept invitation and holds an uncertain send if the eligible recipient changes", async () => {
    await isolated(async (q) => {
      const studio = randomUUID();
      const email = (label: string) => label + "-" + studio + "@example.invalid";
      await q("insert into public.studios(id,name,owner_email) values ($1,'Test studio',$2)", [studio, email("old")]);
      await q("insert into public.studio_welcome_emails(studio_id, plan, source) values ($1,'solo','admin')", [studio]);
      const invite = (label: string, age: string, expiry: string) => q(
        `insert into public.pending_invitations(studio_id,email,role,display_name,created_at,expires_at)
         values ($1,$2,'owner','Test',now()-$3::interval,now()+$4::interval)`, [studio, email(label), age, expiry],
      );
      await invite("old", "15 days", "-1 day");
      const take = async () => (await q("select public.claim_studio_welcome_email($1) as w", [studio])).rows[0].w;
      const expired = await take();
      expect(expired).toMatchObject({ recipient: null, invited: false });
      await q("select public.finish_studio_welcome_email($1,$2,false)", [studio, expired.lease]);
      await q("update public.studio_welcome_emails set lease_until=now()-interval '1 second' where studio_id=$1", [studio]);
      await invite("current", "1 hour", "13 days");
      const current = await take();
      expect(current).toMatchObject({ recipient: email("current"), invited: true });
      await q("select public.freeze_studio_welcome_email($1,$2,jsonb_build_object('to',$3::text))", [studio, current.lease, email("current")]);
      await q("update public.studio_welcome_emails set lease_until=now()-interval '1 second' where studio_id=$1", [studio]);
      await q("update public.pending_invitations set status='revoked' where studio_id=$1 and email=$2", [studio, email("current")]);
      await invite("replacement", "1 minute", "14 days");
      expect(await take()).toBeNull();
      const held = await q("select status, delivery_key, payload->>'to' as recipient from public.studio_welcome_emails where studio_id=$1", [studio]);
      expect(held.rows[0]).toMatchObject({ status: "unconfirmed", delivery_key: current.delivery_key, recipient: email("current") });
    });
  });

  it("a held uncertain send does not end the drain: the same untargeted claim moves on to the next owed row", async () => {
    await isolated(async (q) => {
      const held = await owed(q, "held-send", { age: "2 hours" });
      await q("update public.studio_welcome_emails set payload = jsonb_build_object('to', $2::text), first_send_at = now() - interval '1 hour' where studio_id = $1",
        [held, "former-owner-" + held + "@example.invalid"]);
      const next = await owed(q, "next-owed", { age: "1 hour" });
      expect((await claim(q))?.studio).toBe(next);
      const row = await q("select status from public.studio_welcome_emails where studio_id = $1", [held]);
      expect(row.rows[0].status).toBe("unconfirmed");
    });
  });

  it("5 poisoned old rows and 1 fresh row: the fresh row is claimed within one webhook drain (3 claims)", async () => {
    await isolated(async (q) => {
      for (let i = 0; i < 5; i++) await owed(q, `poisoned-${i}`, { status: "sending", attempts: 3 + i, age: "5 days", leaseLapsed: true });
      const fresh = await owed(q, "fresh");
      const drained: Array<string | undefined> = [];
      for (let i = 0; i < 3; i++) drained.push((await claim(q))?.studio);
      expect(drained).toContain(fresh);
      expect(drained[0]).toBe(fresh);
    });
  });

  it("a claim backs the row off, so a failing row yields to the next owed row", async () => {
    await isolated(async (q) => {
      const failing = await owed(q, "failing", { age: "2 days" });
      const next = await owed(q, "next", { attempts: 1, age: "1 day" });
      expect((await claim(q))?.studio).toBe(failing);
      const row = (await q("select next_attempt_at > now() + interval '9 minutes' as backed_off from public.studio_welcome_emails where studio_id=$1", [failing])).rows[0];
      expect(row.backed_off).toBe(true);
      await q("update public.studio_welcome_emails set lease_until = now() - interval '1 second' where studio_id=$1", [failing]);
      expect((await claim(q))?.studio).toBe(next);
    });
  });

  it("an older valid row whose backoff has expired is still claimed; one still backing off is not", async () => {
    await isolated(async (q) => {
      const waiting = await owed(q, "waiting", { status: "sending", attempts: 4, age: "3 days", leaseLapsed: true, nextAttempt: "1 hour" });
      expect(await claim(q)).toBeNull();
      await q("update public.studio_welcome_emails set next_attempt_at = now() - interval '1 minute' where studio_id=$1", [waiting]);
      expect((await claim(q))?.studio).toBe(waiting);
    });
  });

  it("a row at the attempt ceiling becomes 'exhausted', is never claimed, and surfaces in the monitoring count", async () => {
    await isolated(async (q) => {
      const before = await counts(q);
      const spent = await owed(q, "spent", { status: "sending", attempts: 10, age: "2 hours", leaseLapsed: true });
      expect(await claim(q)).toBeNull();
      expect((await q("select status, lease from public.studio_welcome_emails where studio_id=$1", [spent])).rows[0]).toEqual({ status: "exhausted", lease: null });
      const after = await counts(q);
      expect(after.welcome_exhausted).toBe(before.welcome_exhausted + 1);
      expect(await claim(q)).toBeNull();
    });
  });

  it("an owed row unsent after an hour is counted; a targeted claim (the admin resend) ignores the backoff, never the ceiling", async () => {
    await isolated(async (q) => {
      const before = await counts(q);
      const late = await owed(q, "late", { attempts: 2, age: "2 hours", nextAttempt: "3 hours" });
      expect((await counts(q)).welcome_unsent_1h).toBe(before.welcome_unsent_1h + 1);
      expect((await q("select public.claim_studio_welcome_email($1) as w", [late])).rows[0].w).toMatchObject({ studio: late });
      const spent = await owed(q, "spent-targeted", { attempts: 10 });
      expect((await q("select public.claim_studio_welcome_email($1) as w", [spent])).rows[0].w).toBeNull();
    });
  });

  it("counts an overdue subscription notice through repeated claims before any send, then clears it when sent", async () => {
    await isolated(async (q) => {
      const before = (await counts(q)).notice_overdue_1h;
      const user = randomUUID();
      const email = user + "@example.test";
      await q("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [user, email]);
      await verifyAuthUser(user, q);
      const countryClaim = (await q("select to_regprocedure('public.claim_hone_signup(uuid,text,text,text,text)') is not null as enabled")).rows[0].enabled;
      const claimSql = countryClaim
        ? "select public.claim_hone_signup($1,'solo','Notice studio','Test owner','US') as a"
        : "select public.claim_hone_signup($1,'solo','Notice studio','Test owner') as a";
      const attempt = (await q(claimSql, [user])).rows[0].a.id;
      const invoice = "in_" + user;
      const result = await q(
        "select public.apply_hone_billing_invoice($1,$2,$3,'solo',$4,$5,$6,'initial_paid',now()) as result",
        ["evt_" + user, attempt, user, "cus_" + user, "sub_" + user, invoice],
      );
      expect(result.rows[0].result).toBe("provisioned");
      expect((await counts(q)).notice_overdue_1h).toBe(before);
      const notice = (await q(
        "update public.hone_subscription_notices set due_at=now()-interval '2 hours', retry_at=now()-interval '2 hours' where invoice_id=$1 returning id",
        [invoice],
      )).rows[0].id;
      expect((await counts(q)).notice_overdue_1h).toBe(before + 1);
      for (let i = 0; i < 2; i++) {
        const claimed = (await q("select public.claim_hone_subscription_notice($1) as n", [email])).rows[0].n;
        expect(claimed).toMatchObject({ id: notice });
        expect((await q("select retry_at > now() as leased, first_send_at from public.hone_subscription_notices where id=$1", [notice])).rows[0])
          .toEqual({ leased: true, first_send_at: null });
        expect((await counts(q)).notice_overdue_1h).toBe(before + 1);
        await q("update public.hone_subscription_notices set retry_at=now() where id=$1", [notice]);
      }
      await q("update public.hone_subscription_notices set sent_at=now() where id=$1", [notice]);
      expect((await counts(q)).notice_overdue_1h).toBe(before);
    });
  });

  it("the count is service-role only; it returns counts and nothing else", async () => {
    const privileges = (
      await adminQuery(
        `select r, has_function_privilege(r, 'public.hone_stuck_email_counts()', 'execute') x
           from unnest(array['public','anon','authenticated','service_role']) r`,
      )
    ).rows;
    expect(privileges).toEqual([
      { r: "public", x: false },
      { r: "anon", x: false },
      { r: "authenticated", x: false },
      { r: "service_role", x: true },
    ]);
    const claimExec = (
      await adminQuery(
        `select r, has_function_privilege(r, 'public.claim_studio_welcome_email(uuid)', 'execute') x
           from unnest(array['anon','authenticated','service_role']) r`,
      )
    ).rows;
    expect(claimExec).toEqual([
      { r: "anon", x: false },
      { r: "authenticated", x: false },
      { r: "service_role", x: true },
    ]);
    const c = (await adminQuery("select public.hone_stuck_email_counts() as c")).rows[0].c;
    expect(Object.keys(c).sort()).toEqual(["notice_overdue_1h", "welcome_exhausted", "welcome_unsent_1h"]);
    expect(Object.values(c).every((v) => Number.isInteger(v))).toBe(true);
  });
});
