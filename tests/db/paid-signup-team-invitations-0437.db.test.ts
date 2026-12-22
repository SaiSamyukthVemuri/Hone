// 0437 (Sam, 7 Dec). AUD1878-06: any studio owner can invite any address, so before 0437 a pending invitation for the
// buyer's address made claim_hone_signup answer 'ineligible' and a first paid invoice hold as 'owner_works_elsewhere':
// any owner could stop a stranger buying a studio. Now a studio TEAM's invitation (not operator_origin) never blocks, is never
// a studio the purchase binds to, and is revoked when the purchase is paid, with one audit row and no email.
// The operator's own owner invitation (admin path, operator_origin, which only the service role or a definer function can
// set) keeps its 0424 meaning; the existing 0424/0430 suites prove that and must stay green.
// AUD1878-07: a studio the paid signup provisions gets a studio_booking_page_reviews row, unreviewed, so its booking
// page is noindex until an operator marks it reviewed; only the service role can read or change it.

import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, adminTx, asUser, closePool, seedStudio, verifyAuthUser } from "./helpers/harness";

afterAll(closePool);

const applySql = "select public.apply_hone_billing_invoice($1,$2,$3,$4,$5,$6,$7,$8,now()) as result";

async function buyer() {
  const user = randomUUID();
  const email = `Buyer-${user.slice(0, 8)}@Example.test`;
  await adminQuery("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [user, email]);
  await verifyAuthUser(user);
  const claim = async () => (await adminQuery("select public.claim_hone_signup($1,'solo','Buyer studio','Buyer','US') as a", [user])).rows[0].a;
  const pay = async (attemptId: string) => {
    const n = randomUUID();
    return (await adminQuery(applySql, ["evt_" + n, attemptId, user, "solo", "cus_" + n, "sub_" + n, "in_" + n, "initial_paid"])).rows[0]
      .result as string;
  };
  const attempt = async (id: string) => (await adminQuery("select * from public.hone_signup_attempts where id=$1", [id])).rows[0];
  return { user, email, claim, pay, attempt };
}

async function teamInvite(email: string, role: "practitioner" | "receptionist" | "owner") {
  const team = await seedStudio(`griefer-${role}`);
  const id = (
    await adminQuery(
      "insert into public.pending_invitations(studio_id,email,role,invited_by) values($1,lower($2),$3,$4) returning id",
      [team.studioId, email, role, team.practitionerId],
    )
  ).rows[0].id as string;
  const status = async () => (await adminQuery("select status from public.pending_invitations where id=$1", [id])).rows[0].status;
  return { team, id, status };
}

describe("a studio team's pending invitation does not stop a purchase", () => {
  it.each(["practitioner", "receptionist", "owner"] as const)(
    "a %s invitation from another studio: the buyer can claim and pay, a NEW studio is made, and the invitation is revoked and audited",
    async (role) => {
      const b = await buyer();
      const inv = await teamInvite(b.email, role);
      const a = await b.claim();
      expect(a.state).toBe("open");
      expect(await b.pay(a.id)).toBe("provisioned");
      const row = await b.attempt(a.id);
      expect(row.state).toBe("paid");
      expect(row.studio_id).not.toBe(inv.team.studioId);
      expect(await inv.status()).toBe("revoked");
      const audit = await adminQuery(
        "select studio_id, target_type, action, outcome, source, metadata from public.admin_action_events where target_id=$1",
        [inv.id],
      );
      expect(audit.rows).toEqual([
        {
          studio_id: inv.team.studioId,
          target_type: "pending_invitation",
          action: "pending_invitation_revoked_on_purchase",
          outcome: "succeeded",
          source: "billing",
          metadata: { attempt_id: a.id, role, purchased_studio_id: row.studio_id },
        },
      ]);
    },
  );

  it("an invitation that arrives while checkout is open does not hold the first payment", async () => {
    const b = await buyer();
    const a = await b.claim();
    const inv = await teamInvite(b.email, "practitioner");
    expect(await b.pay(a.id)).toBe("provisioned");
    expect((await b.attempt(a.id)).held_at).toBeNull();
    expect(await inv.status()).toBe("revoked");
  });

  it("CONTROL: the operator's owner invitation (admin path) still refuses a new claim and is not revoked", async () => {
    const b = await buyer();
    const studio = (await adminQuery("insert into public.studios(name,owner_email,slug) values('Operator studio',$1,$2) returning id", [
      b.email,
      "s-" + randomUUID(),
    ])).rows[0].id;
    expect(
      (await adminQuery("select public.hone_admin_invite_studio_owner($1,$2,'Owner',false) as r", [studio, b.email])).rows[0].r,
    ).toBe("invited");
    expect((await adminQuery("select operator_origin from public.pending_invitations where studio_id=$1", [studio])).rows).toEqual([
      { operator_origin: true },
    ]);
    expect((await b.claim()).state).toBe("ineligible");
    expect((await adminQuery("select status from public.pending_invitations where studio_id=$1", [studio])).rows[0].status).toBe("pending");
  });

  it("an owner writing through the Data API cannot mark an invitation as the operator's, on insert or update", async () => {
    const team = await seedStudio("forger");
    const email = `forged-${randomUUID().slice(0, 8)}@example.test`;
    const id = await asUser(team.userId, async (q) => {
      const r = await q(
        "insert into public.pending_invitations(studio_id,email,role,invited_by,operator_origin) values($1,$2,'owner',null,true) returning id, operator_origin",
        [team.studioId, email],
      );
      expect(r.rows[0].operator_origin).toBe(false);
      const u = await q("update public.pending_invitations set operator_origin = true where id=$1 returning operator_origin", [r.rows[0].id]);
      expect(u.rows).toEqual([{ operator_origin: false }]);
      return r.rows[0].id as string;
    });
    expect((await adminQuery("select operator_origin, invited_by from public.pending_invitations where id=$1", [id])).rows).toEqual([
      { operator_origin: false, invited_by: null },
    ]);
  });

  it("an owner's forged 'operator-looking' owner invitation (no inviter) does not stop a stranger's purchase", async () => {
    const b = await buyer();
    const team = await seedStudio("forger-buy");
    const inv = await asUser(team.userId, async (q) =>
      (await q("insert into public.pending_invitations(studio_id,email,role) values($1,lower($2),'owner') returning id", [
        team.studioId,
        b.email,
      ])).rows[0].id as string,
    );
    const a = await b.claim();
    expect(a.state).toBe("open");
    expect(await b.pay(a.id)).toBe("provisioned");
    const row = await b.attempt(a.id);
    expect(row.studio_id).not.toBe(team.studioId);
    expect(row.held_at).toBeNull();
    expect((await adminQuery("select status from public.pending_invitations where id=$1", [inv])).rows[0].status).toBe("revoked");
  });

  it("an owner cannot re-point an accepted operator invitation at a stranger by updating it back to pending", async () => {
    const team = await seedStudio("repoint");
    const used = `used-${randomUUID().slice(0, 8)}@example.test`;
    expect(
      (await adminQuery("select public.hone_admin_invite_studio_owner($1,$2,'Owner',true) as r", [team.studioId, used])).rows[0].r,
    ).toBe("invited");
    const inv = (await adminQuery("select id from public.pending_invitations where studio_id=$1 and email=$2", [team.studioId, used]))
      .rows[0].id as string;
    await adminQuery("update public.pending_invitations set status='accepted' where id=$1", [inv]);
    const b = await buyer();
    // 0441 made an accepted invitation final, so the re-point is refused outright; the purchase below is the control.
    await expect(
      asUser(team.userId, (q) =>
        q("update public.pending_invitations set status='pending', email=lower($2) where id=$1 returning status, operator_origin", [
          inv,
          b.email,
        ]),
      ),
    ).rejects.toThrow(/already accepted, which is final/);
    expect((await adminQuery("select status, email from public.pending_invitations where id=$1", [inv])).rows[0]).toEqual({
      status: "accepted",
      email: used,
    });
    const a = await b.claim();
    expect(a.state).toBe("open");
    expect(await b.pay(a.id)).toBe("provisioned");
    const row = await b.attempt(a.id);
    expect(row.studio_id).not.toBe(team.studioId);
    expect(row.held_at).toBeNull();
  });

  it("several pending invitations, one a receptionist's: the purchase binds to neither, makes a NEW studio, revokes both and grants no team access", async () => {
    const b = await buyer();
    const desk = await teamInvite(b.email, "receptionist");
    const team = await teamInvite(b.email, "practitioner");
    const a = await b.claim();
    expect(a.state).toBe("open");
    expect(await b.pay(a.id)).toBe("provisioned");
    const row = await b.attempt(a.id);
    expect([desk.team.studioId, team.team.studioId]).not.toContain(row.studio_id);
    expect(await desk.status()).toBe("revoked");
    expect(await team.status()).toBe("revoked");
    const access = await adminQuery(
      `select (select count(*)::int from public.studio_receptionists where user_id=$1) as desks,
              (select count(*)::int from public.practitioners where user_id=$1 and studio_id <> $2) as elsewhere,
              (select count(*)::int from public.practitioners where user_id=$1 and studio_id = $2 and role='owner' and active) as owned`,
      [b.user, row.studio_id],
    );
    expect(access.rows[0]).toEqual({ desks: 0, elsewhere: 0, owned: 1 });
  });

  it("CONTROL: an unpaid claim revokes nothing", async () => {
    const b = await buyer();
    const inv = await teamInvite(b.email, "practitioner");
    expect((await b.claim()).state).toBe("open");
    expect(await inv.status()).toBe("pending");
  });
});

// main's admin path (app/admin/studios/new/actions.ts, before #1878's code) inserts the operator's owner invitation directly
// as service_role, with no inviter and no operator_origin. Without the guard's rule such a row, made after 0437 is applied
// and before #1878's code is live, read as a team invitation: the buyer claimed ('open'), paid ('provisioned') a second
// studio and revoked the operator's invitation. The guard now marks it the operator's.
async function serviceRoleInvite(studio: string, email: string, role: string, invitedBy: string | null = null) {
  return adminTx(async (q) => {
    await q("set local role service_role");
    return (await q(
      "insert into public.pending_invitations(studio_id,email,role,display_name,invited_by) values($1,$2,$3,'Invitee',$4) returning id, operator_origin",
      [studio, email, role, invitedBy],
    )).rows[0] as { id: string; operator_origin: boolean };
  });
}
async function operatorStudio(email: string) {
  return (await adminQuery("insert into public.studios(name,owner_email,slug) values('Operator studio',$1,$2) returning id", [
    email,
    "s-" + randomUUID(),
  ])).rows[0].id as string;
}

describe("main's admin path: a service_role owner invitation with no inviter is the operator's", () => {
  it("the reviewer's window: the invitation is marked the operator's and the buyer's claim is ineligible", async () => {
    const b = await buyer();
    const studio = await operatorStudio(b.email);
    const inv = await serviceRoleInvite(studio, b.email, "owner");
    expect(inv.operator_origin).toBe(true);
    expect((await b.claim()).state).toBe("ineligible");
    expect((await adminQuery("select status from public.pending_invitations where id=$1", [inv.id])).rows[0].status).toBe("pending");
    expect((await adminQuery("select count(*)::int as n from public.hone_signup_attempts where user_id=$1", [b.user])).rows[0].n).toBe(0);
  });

  it("made while Checkout is open: the first payment binds to the operator's studio, provisions none and revokes nothing", async () => {
    const b = await buyer();
    const a = await b.claim();
    expect(a.state).toBe("open");
    const studio = await operatorStudio(b.email);
    const inv = await serviceRoleInvite(studio, b.email, "owner");
    expect(inv.operator_origin).toBe(true);
    expect(await b.pay(a.id)).toBe("bound_existing");
    expect((await b.attempt(a.id)).studio_id).toBe(studio);
    expect((await adminQuery("select status from public.pending_invitations where id=$1", [inv.id])).rows[0].status).not.toBe("revoked");
  });

  it("CONTROL: team, receptionist, inviter-named, postgres and authenticated inserts are unchanged", async () => {
    const team = await seedStudio("origin-controls");
    const mail = () => `ctl-${randomUUID().slice(0, 8)}@example.test`;
    expect((await serviceRoleInvite(team.studioId, mail(), "practitioner")).operator_origin).toBe(false);
    expect((await serviceRoleInvite(team.studioId, mail(), "receptionist")).operator_origin).toBe(false);
    expect((await serviceRoleInvite(team.studioId, mail(), "owner", team.practitionerId)).operator_origin).toBe(false);
    expect((await adminQuery("insert into public.pending_invitations(studio_id,email,role) values($1,$2,'owner') returning operator_origin", [
      team.studioId,
      mail(),
    ])).rows[0].operator_origin).toBe(false);
    const viaOwner = await asUser(team.userId, async (q) =>
      (await q("insert into public.pending_invitations(studio_id,email,role) values($1,$2,'owner') returning operator_origin", [
        team.studioId,
        mail(),
      ])).rows[0].operator_origin,
    );
    expect(viaOwner).toBe(false);
  });
});

describe("a self-serve studio's booking page waits for an operator review", () => {
  it("a provisioned studio gets one unreviewed row; only the service role can read or mark it", async () => {
    const b = await buyer();
    const a = await b.claim();
    expect(await b.pay(a.id)).toBe("provisioned");
    const studio = (await b.attempt(a.id)).studio_id as string;
    const rows = await adminQuery("select reviewed_at, reviewed_by from public.studio_booking_page_reviews where studio_id=$1", [studio]);
    expect(rows.rows).toEqual([{ reviewed_at: null, reviewed_by: null }]);

    const priv = await adminQuery(
      `select r.role, has_table_privilege(r.role, 'public.studio_booking_page_reviews', 'select') as sel,
              has_table_privilege(r.role, 'public.studio_booking_page_reviews', 'insert') as ins,
              has_column_privilege(r.role, 'public.studio_booking_page_reviews', 'reviewed_at', 'update') as upd
         from (values ('anon'), ('authenticated'), ('service_role')) r(role) order by 1`,
    );
    expect(priv.rows).toEqual([
      { role: "anon", sel: false, ins: false, upd: false },
      { role: "authenticated", sel: false, ins: false, upd: false },
      { role: "service_role", sel: true, ins: false, upd: true },
    ]);
    await expect(
      adminQuery("update public.studio_booking_page_reviews set reviewed_at=now() where studio_id=$1", [studio]),
    ).rejects.toMatchObject({ code: "23514" });
    await adminQuery("update public.studio_booking_page_reviews set reviewed_at=now(), reviewed_by='operator@example.test' where studio_id=$1", [studio]);
  });

  it("CONTROL: a studio the operator made (bound, not provisioned) gets no row", async () => {
    const seeded = await seedStudio("operator-made");
    expect((await adminQuery("select count(*)::int as n from public.studio_booking_page_reviews where studio_id=$1", [seeded.studioId])).rows[0].n).toBe(0);
  });
});
