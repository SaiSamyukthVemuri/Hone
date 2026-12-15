import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { adminQuery, asRole, closePool, resolveLocalDbUrl, seedStudio, type SeededStudio } from "./helpers/harness";

const HOOK = "public.hone_before_user_created(jsonb)";
let s: SeededStudio;
let invited: string;

async function decide(email: string | null): Promise<Record<string, unknown>> {
  const event = { metadata: { name: "before-user-created" }, user: { email, app_metadata: { provider: "email" } } };
  const { rows } = await adminQuery(`select public.hone_before_user_created($1::jsonb) as r`, [JSON.stringify(event)]);
  return rows[0].r as Record<string, unknown>;
}

async function setSelfServe(open: boolean): Promise<void> {
  await adminQuery(`update public.auth_signup_policy set self_serve_open = $1, updated_at = now() where id = 1`, [open]);
}

const refused = { error: { http_code: 403, message: "Signups not allowed for this instance" } };

beforeAll(async () => {
  s = await seedStudio("signuphook");
  invited = `signuphook-${randomUUID().slice(0, 8)}@harness.local`;
  await adminQuery(`insert into public.pending_invitations (studio_id, email, role) values ($1, $2, 'owner')`, [s.studioId, invited]);
});
afterAll(async () => {
  await setSelfServe(false);
  await closePool();
});

describe("before-user-created hook while paid self-serve signup is held", () => {
  it("refuses an address with no invitation", async () => {
    await setSelfServe(false);
    expect(await decide(`stranger-${randomUUID().slice(0, 8)}@harness.local`)).toEqual(refused);
  });

  it("allows the invited address, whatever its case or surrounding space", async () => {
    await setSelfServe(false);
    expect(await decide(invited)).toEqual({});
    expect(await decide(`  ${invited.toUpperCase()} `)).toEqual({});
  });

  it("refuses an address that only pattern-matches an invitation", async () => {
    await setSelfServe(false);
    expect(await decide(invited.replace("-", "_"))).toEqual(refused);
    expect(await decide(invited.replace(/^[^@]+/, "%"))).toEqual(refused);
  });

  it("refuses once the invitation is no longer pending", async () => {
    await setSelfServe(false);
    const email = `signuphook-revoked-${randomUUID().slice(0, 8)}@harness.local`;
    await adminQuery(`insert into public.pending_invitations (studio_id, email, role) values ($1, $2, 'practitioner')`, [s.studioId, email]);
    expect(await decide(email)).toEqual({});
    await adminQuery(`update public.pending_invitations set status = 'revoked' where lower(email) = $1`, [email]);
    expect(await decide(email)).toEqual(refused);
  });

  it("refuses a creation with no email", async () => {
    await setSelfServe(false);
    expect(await decide(null)).toEqual(refused);
  });
});

describe("before-user-created hook once paid self-serve signup is open", () => {
  it("allows a buyer with no invitation, and still allows the invited address", async () => {
    await setSelfServe(true);
    expect(await decide(`buyer-${randomUUID().slice(0, 8)}@harness.local`)).toEqual({});
    expect(await decide(invited)).toEqual({});
  });

  it("refuses the same buyer again when the allowance is closed", async () => {
    const buyer = `buyer-${randomUUID().slice(0, 8)}@harness.local`;
    await setSelfServe(true);
    expect(await decide(buyer)).toEqual({});
    await setSelfServe(false);
    expect(await decide(buyer)).toEqual(refused);
  });

  it("starts closed and stays a single row", async () => {
    const { rows } = await adminQuery(`select id, self_serve_open from public.auth_signup_policy`);
    expect(rows).toHaveLength(1);
    await expect(adminQuery(`insert into public.auth_signup_policy (id) values (2)`)).rejects.toThrow();
  });
});

describe("flipping the allowance is one audited operator statement", () => {
  it("each UPDATE of the row stamps updated_at and writes one admin_action_events row with before, after and the database role", async () => {
    const mark = (await adminQuery(`select clock_timestamp() as t`)).rows[0].t;
    await adminQuery(`update public.auth_signup_policy set self_serve_open = true where id = 1`);
    await adminQuery(`update public.auth_signup_policy set self_serve_open = false where id = 1`);
    const rows = (await adminQuery(
      `select actor_role, target_type, target_id, action, outcome, source, metadata from public.admin_action_events
        where target_type = 'auth_signup_policy' and created_at >= $1 order by created_at, (metadata->>'after')::boolean desc`, [mark])).rows;
    expect(rows).toEqual([
      { actor_role: "operator", target_type: "auth_signup_policy", target_id: "1", action: "auth_signup_self_serve_changed", outcome: "succeeded", source: "sql", metadata: { before: false, after: true, db_role: "postgres" } },
      { actor_role: "operator", target_type: "auth_signup_policy", target_id: "1", action: "auth_signup_self_serve_changed", outcome: "succeeded", source: "sql", metadata: { before: true, after: false, db_role: "postgres" } },
    ]);
    const { rows: [p] } = await adminQuery(`select updated_at >= $1 as stamped, self_serve_open from public.auth_signup_policy`, [mark]);
    expect(p).toEqual({ stamped: true, self_serve_open: false });
  });

  it("no API role can execute the audit trigger function", async () => {
    const { rows } = await adminQuery(
      `select r.rolname, has_function_privilege(r.rolname, 'public.auth_signup_policy_audit()', 'execute') as can
         from pg_roles r where r.rolname in ('anon', 'authenticated', 'service_role') order by r.rolname`);
    expect(rows.every((r) => r.can === false)).toBe(true);
  });
});

describe("only the auth service can call the hook or see the policy", () => {
  it("grants execute to supabase_auth_admin and to no API role", async () => {
    const { rows } = await adminQuery(
      `select r.rolname, has_function_privilege(r.rolname, $1, 'execute') as can
         from pg_roles r where r.rolname in ('supabase_auth_admin', 'anon', 'authenticated', 'service_role', 'authenticator')
        order by r.rolname`,
      [HOOK],
    );
    expect(Object.fromEntries(rows.map((r) => [r.rolname, r.can]))).toEqual({
      anon: false,
      authenticated: false,
      authenticator: false,
      service_role: false,
      supabase_auth_admin: true,
    });
  });

  it("the auth service role itself gets both answers when it calls the hook", async () => {
    await setSelfServe(false);
    const url = new URL(resolveLocalDbUrl());
    url.username = "supabase_auth_admin";
    const auth = new pg.Client({ connectionString: url.toString() });
    await auth.connect();
    try {
      const call = async (email: string) =>
        (await auth.query("select public.hone_before_user_created($1::jsonb) as r", [
          JSON.stringify({ metadata: { name: "before-user-created" }, user: { email } }),
        ])).rows[0].r;
      expect((await auth.query("select current_user as u")).rows[0].u).toBe("supabase_auth_admin");
      expect(await call(invited)).toEqual({});
      expect(await call(`stranger-${randomUUID().slice(0, 8)}@harness.local`)).toEqual(refused);
    } finally {
      await auth.end();
    }
  });

  it.each(["anon", "authenticated", "service_role"] as const)("%s can neither call the hook nor read the policy", async (role) => {
    await expect(asRole(role, (q) => q(`select public.hone_before_user_created('{}'::jsonb)`))).rejects.toMatchObject({ code: "42501" });
    await expect(asRole(role, (q) => q(`select self_serve_open from public.auth_signup_policy`))).rejects.toMatchObject({ code: "42501" });
  });
});
