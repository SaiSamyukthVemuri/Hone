import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import {
  adminQuery,
  asRole,
  asUser,
  closePool,
  seedLegacyRecordStatus,
  seedMember,
  seedStudio,
  type SeededStudio,
} from "./helpers/harness";

const LINK = "select public.link_chart_to_appointment($1, $2, $3) as result";
let A: SeededStudio;
let B: SeededStudio;
let hourOffset = 0;

async function chart(studio: SeededStudio, opts: { practitionerId?: string; clientId?: string } = {}): Promise<string> {
  const id = randomUUID();
  await adminQuery(
    `insert into public.sessions (id, studio_id, client_id, practitioner_id, modality) values ($1, $2, $3, $4, 'electrolysis')`,
    [id, studio.studioId, opts.clientId ?? studio.clientId, opts.practitionerId ?? studio.practitionerId],
  );
  return id;
}

async function visit(studio: SeededStudio, opts: { status?: string; clientId?: string; practitionerId?: string | null } = {}): Promise<string> {
  const id = randomUUID();
  hourOffset += 2;
  await adminQuery(
    `insert into public.appointments
       (id, studio_id, client_id, practitioner_id, status, starts_at, ends_at, blocked_ends_at, duration_minutes, buffer_minutes_snapshot)
     values ($1, $2, $3, $4, $5,
       now() - make_interval(hours => $6), now() - make_interval(hours => $6 - 1),
       now() - make_interval(hours => $6 - 1), 60, 0)`,
    [id, studio.studioId, opts.clientId ?? studio.clientId,
     opts.practitionerId === undefined ? studio.practitionerId : opts.practitionerId, opts.status ?? "completed", hourOffset],
  );
  return id;
}

async function link(userId: string, studioId: string, sessionId: string, appointmentId: string): Promise<string> {
  const r = await asUser(userId, (q) => q(LINK, [studioId, sessionId, appointmentId]));
  return (r.rows[0] as { result: string }).result;
}

async function linkedTo(sessionId: string): Promise<string | null> {
  const r = await adminQuery("select appointment_id from public.sessions where id = $1", [sessionId]);
  return (r.rows[0] as { appointment_id: string | null }).appointment_id;
}

beforeAll(async () => {
  A = await seedStudio("link-a");
  B = await seedStudio("link-b");
});

afterAll(async () => {
  await closePool();
});

describe("0516 link_chart_to_appointment", () => {
  it("links a standalone chart to the same client's completed visit, once", async () => {
    const s = await chart(A);
    const v = await visit(A);
    expect(await link(A.userId, A.studioId, s, v)).toBe("linked");
    expect(await linkedTo(s)).toBe(v);
    expect(await link(A.userId, A.studioId, s, v)).toBe("already_linked");
  });

  it("never relinks a chart and never gives a visit a second live chart", async () => {
    const s = await chart(A);
    const v1 = await visit(A);
    const v2 = await visit(A);
    expect(await link(A.userId, A.studioId, s, v1)).toBe("linked");
    expect(await link(A.userId, A.studioId, s, v2)).toBe("linked_elsewhere");
    expect(await linkedTo(s)).toBe(v1);
    const other = await chart(A);
    expect(await link(A.userId, A.studioId, other, v1)).toBe("appointment_has_chart");
    expect(await linkedTo(other)).toBeNull();
  });

  it("refuses another client's visit, another practitioner's visit, and a cancelled visit", async () => {
    const otherClient = randomUUID();
    await adminQuery("insert into public.clients (id, studio_id, name) values ($1, $2, 'Other client')", [otherClient, A.studioId]);
    const s = await chart(A);
    expect(await link(A.userId, A.studioId, s, await visit(A, { clientId: otherClient }))).toBe("different_client");
    const member = await seedMember(A, "link-member");
    expect(await link(A.userId, A.studioId, s, await visit(A, { practitionerId: member.practitionerId }))).toBe("different_practitioner");
    expect(await link(A.userId, A.studioId, s, await visit(A, { status: "cancelled" }))).toBe("not_checkout_eligible");
    expect(await linkedTo(s)).toBeNull();
  });

  it("links to an unassigned visit and to a confirmed visit", async () => {
    const s1 = await chart(A);
    expect(await link(A.userId, A.studioId, s1, await visit(A, { practitionerId: null }))).toBe("linked");
    const s2 = await chart(A);
    expect(await link(A.userId, A.studioId, s2, await visit(A, { status: "confirmed" }))).toBe("linked");
  });

  it("refuses a legacy finalized chart", async () => {
    const s = await chart(A);
    await seedLegacyRecordStatus(s, "finalized");
    expect(await link(A.userId, A.studioId, s, await visit(A))).toBe("chart_finalized");
    expect(await linkedTo(s)).toBeNull();
  });

  it("refuses a non-owner, another studio's owner, and rows from another studio", async () => {
    const s = await chart(A);
    const v = await visit(A);
    const member = await seedMember(A, "link-nonowner");
    expect(await link(member.userId, A.studioId, s, v)).toBe("not_owner");
    expect(await link(B.userId, A.studioId, s, v)).toBe("not_owner");
    expect(await link(B.userId, B.studioId, s, v)).toBe("not_found");
    const bVisit = await visit(B);
    expect(await link(A.userId, A.studioId, s, bVisit)).toBe("not_found");
    expect(await linkedTo(s)).toBeNull();
  });

  it("is not executable by anon or service_role", async () => {
    for (const role of ["anon", "service_role"] as const) {
      await expect(
        asRole(role, (q) => q(LINK, [A.studioId, randomUUID(), randomUUID()])),
      ).rejects.toMatchObject({ code: "42501" });
    }
  });
});
