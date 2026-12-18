import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, closePool, userQuery } from "./helpers/harness";

// HON-300 (0555). Since 0481 an invitation past expires_at holds no seat. An owner may update invitations under RLS, so
// without 0555 moving an expired row's expiry forward would take a seat back with no recount. A re-invite after expiry is a
// new row instead, which the insert seat trigger counts. The solo-downgrade impact lists only the invitations it counts.
afterAll(closePool);

const address = () => randomUUID() + "@example.test";

async function studioOwner() {
  const owner = randomUUID();
  await adminQuery("insert into auth.users(id,email,email_confirmed_at) values ($1,$2,now())", [owner, address()]);
  const attempt = (await adminQuery("select public.claim_hone_signup($1,'studio','Expiry test','Owner','US') as r", [owner])).rows[0].r.id;
  const applied = await adminQuery(
    "select public.apply_hone_billing_invoice($1,$2,$3,'studio',$4,$5,$6,'initial_paid',now()) as r",
    ["evt_" + owner, attempt, owner, "cus_" + owner, "sub_" + owner, "in_" + owner],
  );
  expect(applied.rows[0].r).toBe("provisioned");
  const member = (await adminQuery("select id, studio_id from public.practitioners where user_id=$1", [owner])).rows[0];
  return { owner, practitioner: member.id as string, studio: member.studio_id as string };
}

type Studio = Awaited<ReturnType<typeof studioOwner>>;

async function invite(s: Studio, expiresIn: string) {
  const email = address();
  const id = (await adminQuery(
    "insert into public.pending_invitations(studio_id, invited_by, email, role) values ($1,$2,$3,'practitioner') returning id",
    [s.studio, s.practitioner, email],
  )).rows[0].id as string;
  await adminQuery("update public.pending_invitations set expires_at = now() + $2::interval where id = $1", [id, expiresIn]);
  return { id, email };
}

const used = async (s: Studio) =>
  (await userQuery(s.owner, "select public.my_hone_team_seats($1) as seats", [s.studio])).rows[0].seats.practitioner_used as number;
const impact = async (s: Studio) =>
  (await userQuery(s.owner, "select public.my_hone_solo_impact($1) as impact", [s.studio])).rows[0].impact;
const refused = (p: Promise<unknown>) =>
  expect(p).rejects.toMatchObject({ code: "23514", message: expect.stringMatching(/already expired/) });

describe("0555 an expired invitation stays expired", () => {
  it("refuses the owner moving an expired invitation's expiry forward, so it cannot take a seat back", async () => {
    const s = await studioOwner();
    const expired = await invite(s, "-1 day");
    await invite(s, "7 days");
    await invite(s, "7 days");
    expect(await used(s)).toBe(3);
    await refused(userQuery(s.owner, "update public.pending_invitations set expires_at = now() + interval '14 days' where id = $1", [expired.id]));
    expect(await used(s)).toBe(3);
  });

  it("refuses the service role too", async () => {
    const s = await studioOwner();
    const expired = await invite(s, "-1 hour");
    await refused(adminQuery("update public.pending_invitations set expires_at = now() + interval '1 day' where id = $1", [expired.id]));
  });

  it("lets the owner extend an invitation that is still open, and close an expired one", async () => {
    const s = await studioOwner();
    const live = await invite(s, "1 day");
    const expired = await invite(s, "-1 day");
    await userQuery(s.owner, "update public.pending_invitations set expires_at = now() + interval '14 days' where id = $1", [live.id]);
    await userQuery(s.owner, "update public.pending_invitations set status = 'expired' where id = $1", [expired.id]);
    const rows = (await adminQuery("select id, status, expires_at > now() + interval '13 days' as extended from public.pending_invitations where id = any($1) order by id", [[live.id, expired.id]])).rows;
    expect(Object.fromEntries(rows.map((r) => [r.id, [r.status, r.extended]]))).toEqual({
      [live.id]: ["pending", true],
      [expired.id]: ["expired", false],
    });
  });

  it("counts a re-invite after expiry as a new seat, within the plan limit", async () => {
    const s = await studioOwner();
    await invite(s, "7 days");
    const expired = await invite(s, "-1 day");
    await userQuery(s.owner, "update public.pending_invitations set status = 'expired' where id = $1", [expired.id]);
    await userQuery(s.owner, "insert into public.pending_invitations(studio_id, invited_by, email, role) values ($1,$2,$3,'practitioner')", [s.studio, s.practitioner, expired.email]);
    expect(await used(s)).toBe(3);
  });

  it("lists only the invitations it counts in the solo impact", async () => {
    const s = await studioOwner();
    const live = await invite(s, "7 days");
    const expired = await invite(s, "-1 day");
    expect((await impact(s)).invitations).toEqual([live.email]);
    expect((await impact(s)).invitations).not.toContain(expired.email);
  });

  it("changes the solo impact version when an invitation expires", async () => {
    const s = await studioOwner();
    const live = await invite(s, "7 days");
    const before = (await impact(s)).version;
    await adminQuery("update public.pending_invitations set expires_at = now() - interval '1 minute' where id = $1", [live.id]);
    const after = await impact(s);
    expect(after.invitations).toEqual([]);
    expect(after.version).not.toBe(before);
  });
});
