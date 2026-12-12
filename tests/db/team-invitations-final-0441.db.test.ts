import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, asUser, closePool, seedStudio } from "./helpers/harness";
import { cleanupPaymentScenario } from "./helpers/payment-seed";

// 0441 (HON-169): launch readiness B5. Each test drives the write the guard must refuse and
// checks the row did not change; each control proves the allowed write still lands.
const studios: string[] = [];
afterAll(async () => {
  for (const id of studios) await cleanupPaymentScenario(id).catch(() => undefined);
  await closePool();
});

const q = async <T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> => (await adminQuery(text, params)).rows as T[];
const refused = (p: Promise<unknown>, message: RegExp) => expect(p).rejects.toMatchObject({ code: "23514", message: expect.stringMatching(message) });


describe("0441 a team invitation is final once accepted or revoked", () => {
  async function invitation(status: "pending" | "accepted" | "revoked") {
    const s = await seedStudio(`inv-${status}`);
    studios.push(s.studioId);
    const [row] = await q<{ id: string }>(
      `insert into public.pending_invitations (studio_id, email, invited_by, role, status, accepted_at)
       values ($1, $2, $3, 'practitioner', $4, $5) returning id`,
      [s.studioId, `invitee-${randomUUID().slice(0, 8)}@harness.local`, s.practitionerId, status, status === "accepted" ? new Date().toISOString() : null],
    );
    return { ...s, inviteId: row.id };
  }
  const inviteStatus = async (id: string) => (await q(`select status from public.pending_invitations where id = $1`, [id]))[0].status;

  it("the studio owner (allowed to update invitations by RLS) cannot reopen a revoked invitation", async () => {
    const s = await invitation("revoked");
    await refused(
      asUser(s.userId, (u) => u(`update public.pending_invitations set status = 'pending' where id = $1`, [s.inviteId])),
      /already revoked, which is final/,
    );
    expect(await inviteStatus(s.inviteId)).toBe("revoked");
  });

  it("an accepted invitation cannot be reopened or revoked, and a revoked one cannot be accepted", async () => {
    const accepted = await invitation("accepted");
    await refused(adminQuery(`update public.pending_invitations set status = 'pending' where id = $1`, [accepted.inviteId]), /already accepted, which is final/);
    await refused(adminQuery(`update public.pending_invitations set status = 'revoked' where id = $1`, [accepted.inviteId]), /already accepted, which is final/);
    expect(await inviteStatus(accepted.inviteId)).toBe("accepted");
    const revoked = await invitation("revoked");
    await refused(adminQuery(`update public.pending_invitations set status = 'accepted', accepted_at = now() where id = $1`, [revoked.inviteId]), /already revoked, which is final/);
    expect(await inviteStatus(revoked.inviteId)).toBe("revoked");
  });

  it("control: the owner can still change a non-status column on an accepted or revoked invitation", async () => {
    for (const status of ["accepted", "revoked"] as const) {
      const s = await invitation(status);
      const res = await asUser(s.userId, (u) =>
        u(`update public.pending_invitations set display_name = 'Renamed' where id = $1 returning status, display_name`, [s.inviteId]),
      );
      expect(res.rows).toEqual([{ status, display_name: "Renamed" }]);
    }
  });

  it("after a revoke the owner can send a fresh invitation to the same email (only one PENDING invitation per email is unique)", async () => {
    const s = await invitation("pending");
    const [{ email }] = await q<{ email: string }>(`select email from public.pending_invitations where id = $1`, [s.inviteId]);
    await asUser(s.userId, (u) => u(`update public.pending_invitations set status = 'revoked' where id = $1`, [s.inviteId]));
    const fresh = await asUser(s.userId, (u) =>
      u(
        `insert into public.pending_invitations (studio_id, email, invited_by, role, status)
         values ($1, $2, $3, 'practitioner', 'pending') returning id, status`,
        [s.studioId, email.toUpperCase(), s.practitionerId],
      ),
    );
    expect(fresh.rows).toEqual([{ id: expect.any(String), status: "pending" }]);
    expect(await inviteStatus(s.inviteId)).toBe("revoked");
  });

  it("control: a pending invitation can still be revoked by the owner or accepted", async () => {
    const a = await invitation("pending");
    await asUser(a.userId, (u) => u(`update public.pending_invitations set status = 'revoked' where id = $1`, [a.inviteId]));
    expect(await inviteStatus(a.inviteId)).toBe("revoked");
    const b = await invitation("pending");
    await adminQuery(`update public.pending_invitations set status = 'accepted', accepted_at = now() where id = $1`, [b.inviteId]);
    expect(await inviteStatus(b.inviteId)).toBe("accepted");
    await adminQuery(`update public.pending_invitations set status = 'accepted', accepted_at = now() where id = $1`, [b.inviteId]);
    expect(await inviteStatus(b.inviteId)).toBe("accepted");
  });
});

describe("0441 the guard function is not callable", () => {
  it("pending_invitations_final_status_guard: no EXECUTE for anon, authenticated or service_role", async () => {
    const [r] = await q(
      `select has_function_privilege('anon', $1, 'execute') a, has_function_privilege('authenticated', $1, 'execute') u,
              has_function_privilege('service_role', $1, 'execute') s`,
      ["public.pending_invitations_final_status_guard()"],
    );
    expect(r).toEqual({ a: false, u: false, s: false });
  });
});
