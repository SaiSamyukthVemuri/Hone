import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  adminQuery,
  asUser,
  closePool,
  seedMember,
  seedStudio,
  userQuery,
  type SeededStudio,
  verifyAuthUser,
} from "./helpers/harness";
import { randomUUID } from "node:crypto";
// Security: studios and owner memberships are created only by the service-role path and the handle_new_user trigger.
let s: SeededStudio;
let member: { userId: string; practitionerId: string };
let foreign: SeededStudio;
let noStudioUserId: string;
beforeAll(async () => {
  s = await seedStudio("inviteonly");
  member = await seedMember(s, "inviteonly-member");
  foreign = await seedStudio("inviteonly-foreign");
  noStudioUserId = randomUUID();
  await adminQuery(`insert into auth.users (id, email) values ($1, $2)`, [
    noStudioUserId,
    `inviteonly-nostudio-${noStudioUserId.slice(0, 8)}@harness.local`,
  ]);
});
afterAll(async () => {
  await closePool();
});
describe("a no-studio authenticated user cannot bootstrap access", () => {
  it("cannot INSERT a studio (no INSERT policy on studios)", async () => {
    await expect(
      userQuery(
        noStudioUserId,
        `insert into public.studios (id, name, owner_email)
         values ($1, 'Rogue Studio', 'rogue@example.com')`,
        [randomUUID()],
      ),
    ).rejects.toThrow(/row-level security/i);
  });
  it("cannot INSERT a practitioner to add themselves to an existing studio", async () => {
    await expect(
      userQuery(
        noStudioUserId,
        `insert into public.practitioners
           (id, studio_id, user_id, display_name, email, role, active)
         values ($1, $2, $3, 'Self Add', 'self@example.com', 'owner', true)`,
        [randomUUID(), s.studioId, noStudioUserId],
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });
  it("cannot INSERT a pending invitation for any studio", async () => {
    await expect(
      userQuery(
        noStudioUserId,
        `insert into public.pending_invitations (studio_id, email, role)
         values ($1, 'invitee@example.com', 'owner')`,
        [s.studioId],
      ),
    ).rejects.toThrow(/row-level security/i);
  });
  it("sees no studio, practitioner, or invitation rows (cross-studio default-deny)", async () => {
    await asUser(noStudioUserId, async (q) => {
      const studios = await q(`select id from public.studios`);
      const pracs = await q(`select id from public.practitioners`);
      const invs = await q(`select id from public.pending_invitations`);
      expect(studios.rowCount).toBe(0);
      expect(pracs.rowCount).toBe(0);
      expect(invs.rowCount).toBe(0);
    });
  });
});
describe("a non-owner member cannot create memberships or escalate", () => {
  it("cannot INSERT a practitioner — now refused by PRIVILEGE, not RLS", async () => {
    await expect(
      userQuery(
        member.userId,
        `insert into public.practitioners
           (id, studio_id, user_id, display_name, email, role, active)
         values ($1, $2, $3, 'Member Add', 'memberadd@example.com', 'practitioner', true)`,
        [randomUUID(), s.studioId, randomUUID()],
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });
  it("cannot INSERT an invitation (owner-only)", async () => {
    await expect(
      userQuery(
        member.userId,
        `insert into public.pending_invitations (studio_id, email, role)
         values ($1, 'memberinvite@example.com', 'owner')`,
        [s.studioId],
      ),
    ).rejects.toThrow(/row-level security/i);
  });
  it("cannot escalate their own role to owner — now a hard error, not a silent no-op", async () => {
    await expect(
      userQuery(
        member.userId,
        `update public.practitioners set role = 'owner' where id = $1`,
        [member.practitionerId],
      ),
    ).rejects.toMatchObject({ code: "42501" });
    const after = await adminQuery(
      `select role from public.practitioners where id = $1`,
      [member.practitionerId],
    );
    expect(after.rows[0].role).toBe("practitioner");
  });
});
describe("the supported invited-owner flow still works (positive controls)", () => {
  it("an owner CAN write an invitation in their own studio; a foreign owner cannot", async () => {
    const ok = await userQuery(
      s.userId,
      `insert into public.pending_invitations (studio_id, email, role)
       values ($1, $2, 'practitioner')`,
      [s.studioId, `invited-${randomUUID().slice(0, 8)}@example.com`],
    );
    expect(ok.rowCount).toBe(1);
    await expect(
      userQuery(
        foreign.userId,
        `insert into public.pending_invitations (studio_id, email, role)
         values ($1, 'cross@example.com', 'owner')`,
        [s.studioId],
      ),
    ).rejects.toThrow(/row-level security/i);
  });
  it("an invited first sign-in provisions NOTHING from the trigger; explicit acceptance links it", async () => {
    const studioId = s.studioId;
    const email = `inviteflow-${randomUUID().slice(0, 8)}@harness.local`;
    await adminQuery(
      `insert into public.pending_invitations (studio_id, email, role, display_name)
       values ($1, $2, 'practitioner', 'Invited Tech')`,
      [studioId, email],
    );
    const userId = randomUUID();
    await adminQuery(`insert into auth.users (id, email) values ($1, $2)`, [
      userId,
      email,
    ]);
    await verifyAuthUser(userId);
    const afterSignin = await adminQuery(
      `select count(*)::int as n from public.practitioners p
         join auth.users u on u.id = p.user_id where lower(u.email) = lower($1)`,
      [email],
    );
    expect(afterSignin.rows[0].n).toBe(0);
    await adminQuery(`select public.admin_accept_pending_invitation($1)`, [
      userId,
    ]);
    const created = await adminQuery(
      `select p.role, p.studio_id from public.practitioners p
         join auth.users u on u.id = p.user_id
        where lower(u.email) = lower($1)`,
      [email],
    );
    expect(created.rowCount).toBe(1);
    expect(created.rows[0].studio_id).toBe(studioId);
    expect(created.rows[0].role).toBe("practitioner");
  });
});
