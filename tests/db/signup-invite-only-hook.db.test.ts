import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, asRole, closePool, seedStudio, type SeededStudio } from "./helpers/harness";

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

  it.each(["anon", "authenticated", "service_role"] as const)("%s can neither call the hook nor read the policy", async (role) => {
    await expect(asRole(role, (q) => q(`select public.hone_before_user_created('{}'::jsonb)`))).rejects.toMatchObject({ code: "42501" });
    await expect(asRole(role, (q) => q(`select self_serve_open from public.auth_signup_policy`))).rejects.toMatchObject({ code: "42501" });
  });
});
