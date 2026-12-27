import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { POLICY_PUBLISHED_ON } from "@/lib/legal/policy-dates";
import { adminQuery, adminTx, closePool, verifyAuthUser, type UserQuery } from "./helpers/harness";

// 0596 on the real database: new acceptances name the new version, saved ones keep their version and their time. Each
// test runs the undo and the change inside one transaction and rolls it back, so other suites see the migrated state.
const EARLIER = "2026-05-22";
const body = (path: string) => readFileSync(path, "utf8").replace(/^(begin|commit);$/gm, "");
const UP = body("supabase/migrations/0596_policy_version_publish_day.sql");
const DOWN = body("supabase/rollbacks/0596_policy_version_publish_day.down.sql");

afterAll(closePool);

class RolledBack extends Error {}
const undone = (work: (q: UserQuery) => Promise<void>) =>
  adminTx(async (q) => {
    await work(q);
    throw new RolledBack();
  }).catch((error) => {
    if (!(error instanceof RolledBack)) throw error;
  });

const person = async (q: UserQuery) => {
  const id = randomUUID();
  const email = id + "@example.test";
  await q("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [id, email]);
  await verifyAuthUser(id, q);
  return { id, email };
};
const buy = async (q: UserQuery) => {
  const owner = await person(q);
  const attempt = (await q("select public.claim_hone_signup($1,'studio','Example studio','Example owner','US') as a", [owner.id])).rows[0].a.id as string;
  const ref = randomUUID();
  await q("select public.apply_hone_billing_invoice($1,$2,$3,'studio',$4,$5,$6,'initial_paid',now())",
    ["evt_" + ref, attempt, owner.id, "cus_" + ref, "sub_" + ref, "in_" + ref]);
  const studio = (await q("select studio_id from public.hone_signup_attempts where id=$1", [attempt])).rows[0].studio_id as string;
  return { ...owner, attempt, studio };
};
const invite = (q: UserQuery, studio: string, email: string) =>
  q("insert into public.pending_invitations(studio_id,email,role,display_name) values($1,$2,'practitioner','Example person')", [studio, email]);
const accept = async (q: UserQuery, user: string) =>
  (await q("select public.admin_accept_pending_invitation($1) as r", [user])).rows[0].r as { status: string };
const TABLES = ["hone_signup_attempts", "practitioners", "studio_receptionists"];
const COLUMNS = "terms_accepted_at, terms_version, privacy_accepted_at, privacy_version";
const saved = async (q: UserQuery) =>
  Object.fromEntries(await Promise.all(TABLES.map(async (t) => [t, (await q(`select id, ${COLUMNS} from public.${t} order by id`)).rows])));
const membership = async (q: UserQuery, studio: string, user: string) =>
  (await q(`select ${COLUMNS} from public.practitioners where studio_id=$1 and user_id=$2`, [studio, user])).rows[0];

describe("0596: the policy version saved with an acceptance", () => {
  it("is the publish date of the pages", async () => {
    expect((await adminQuery("select public.current_terms_version() t, public.current_privacy_version() p")).rows[0])
      .toEqual({ t: POLICY_PUBLISHED_ON, p: POLICY_PUBLISHED_ON });
  });

  it("leaves every saved acceptance as it was, in both directions, and gives new ones the new version", () => undone(async (q) => {
    await q(DOWN);
    const early = await buy(q);
    const member = await person(q);
    await invite(q, early.studio, member.email);
    expect((await accept(q, member.id)).status).toBe("linked");
    // Moved into the past, so a rewritten time cannot look like the saved one.
    for (const t of TABLES) await q(`update public.${t} set terms_accepted_at=terms_accepted_at-interval '40 days', privacy_accepted_at=privacy_accepted_at-interval '40 days' where terms_accepted_at is not null`);
    const before = await saved(q);
    expect(await membership(q, early.studio, early.id)).toMatchObject({ terms_version: EARLIER, privacy_version: EARLIER });
    const first = await membership(q, early.studio, member.id);
    expect(first).toMatchObject({ terms_version: EARLIER, privacy_version: EARLIER });

    await q(UP);
    expect(await saved(q)).toEqual(before);

    const late = await buy(q);
    expect(await membership(q, late.studio, late.id)).toMatchObject({ terms_version: POLICY_PUBLISHED_ON, privacy_version: POLICY_PUBLISHED_ON });
    expect((await q("select terms_version, privacy_version from public.hone_signup_attempts where id=$1", [late.attempt])).rows[0])
      .toEqual({ terms_version: POLICY_PUBLISHED_ON, privacy_version: POLICY_PUBLISHED_ON });

    // Joining another studio needs a new acceptance. It is saved there, and the first one stays.
    await invite(q, late.studio, member.email);
    await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: member.id, role: "authenticated" })]);
    expect((await q("select public.reconcile_my_pending_invitation() as r")).rows[0].r.status).toBe("acceptance_required");
    expect((await accept(q, member.id)).status).toBe("linked");
    expect(await membership(q, late.studio, member.id)).toMatchObject({ terms_version: POLICY_PUBLISHED_ON, privacy_version: POLICY_PUBLISHED_ON });
    expect(await membership(q, early.studio, member.id)).toEqual(first);

    const after = await saved(q);
    await q(DOWN);
    expect(await saved(q)).toEqual(after);
  }));

  it("refuses to run when the version is already another one", () => undone(async (q) => {
    await expect(q(UP)).rejects.toThrow("0596 expects the policy version 2026-05-22");
  }));
});
