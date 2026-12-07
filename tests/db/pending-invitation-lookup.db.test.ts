import { randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL } from "@/e2e/helpers/local-env";
import { adminQuery, closePool, seedStudio, type SeededStudio } from "@/tests/db/helpers/harness";
import { findPendingInvitationId } from "@/lib/auth/pending-invitation-lookup";

// The invite lookup decides whether a sign-in request may create an account. It runs through real PostgREST here, with the same service-role
// client shape the login action uses, so the property is proved against the server's own filter semantics: the submitted address matches its
// own invitation, in any letter case, and nothing else. `_`, `%`, `*` and `\` must not let one address reach another address's invitation.

const tag = randomUUID().slice(0, 8);
const domain = `inv-${tag}.test`;
const invited = `jane.doe@${domain}`;
const oddInvited = `o_k%x*y\\z@${domain}`;

let studio: SeededStudio;
let client: SupabaseClient;
let invitedId: string;
let oddId: string;

beforeAll(async () => {
  studio = await seedStudio(`inv${tag}`);
  const ids = await adminQuery(
    `insert into public.pending_invitations (studio_id, email, role, status)
     values ($1, $2, 'practitioner', 'pending'), ($1, $3, 'practitioner', 'pending')
     returning id, email`,
    [studio.studioId, invited, oddInvited],
  );
  invitedId = ids.rows.find((r) => r.email === invited).id;
  oddId = ids.rows.find((r) => r.email === oddInvited).id;
  client = createClient(E2E_SUPABASE_URL, E2E_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
});

afterAll(async () => {
  await adminQuery(`delete from public.pending_invitations where studio_id = $1`, [studio.studioId]);
  await closePool();
});

describe("pending invitation lookup through PostgREST", () => {
  it("control: a LIKE-pattern lookup on the same server does reach another address's invitation", async () => {
    // Shows the server really treats these characters as wildcards, so the cases below are meaningful.
    for (const pattern of [`jane_doe@${domain}`, `j*@${domain}`, `jane%@${domain}`]) {
      const { data } = await client.from("pending_invitations").select("id").ilike("email", pattern).eq("status", "pending");
      expect((data ?? []).map((r) => r.id), pattern).toContain(invitedId);
    }
  });

  it("the invited address matches its own invitation, in any letter case and with surrounding space", async () => {
    for (const input of [invited, `  Jane.Doe@${domain.toUpperCase()} `, `JANE.DOE@${domain}`]) {
      expect(await findPendingInvitationId(client, input), input).toEqual({ id: invitedId, failed: false });
    }
  });

  it("an address containing `_`, `%`, `*` or `\\` matches only itself", async () => {
    expect(await findPendingInvitationId(client, oddInvited)).toEqual({ id: oddId, failed: false });
    expect(await findPendingInvitationId(client, oddInvited.toUpperCase())).toEqual({ id: oddId, failed: false });
  });

  it.each([
    `jane_doe@${domain}`,
    `j*@${domain}`,
    `*@${domain}`,
    `jane%@${domain}`,
    `%@%.%`,
    `*@*.*`,
    `_ane.doe@${domain}`,
    `jane\\.doe@${domain}`,
    `jane.doe@inv-${tag}_test`,
    `oxk%x*y\\z@${domain}`,
    `o_k%x*y\\\\z@${domain}`,
    `o_k%%@${domain}`,
  ])("%s does not match any other address's invitation", async (attempt) => {
    expect(await findPendingInvitationId(client, attempt)).toEqual({ id: null, failed: false });
  });

  it("an accepted invitation is not a pending one", async () => {
    await adminQuery(`update public.pending_invitations set status = 'accepted' where id = $1`, [oddId]);
    expect(await findPendingInvitationId(client, oddInvited)).toEqual({ id: null, failed: false });
  });
});
