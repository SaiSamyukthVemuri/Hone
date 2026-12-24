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
import { seedQuickCheckoutScenario } from "./helpers/payment-seed";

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

  it("treats a deleted chart as gone, and lets its visit take another chart", async () => {
    const v = await visit(A);
    const deleted = await chart(A);
    expect(await link(A.userId, A.studioId, deleted, v)).toBe("linked");
    await adminQuery("update public.sessions set deleted_at = now() where id = $1", [deleted]);
    expect(await link(A.userId, A.studioId, deleted, v)).toBe("not_found");
    const s = await chart(A);
    expect(await link(A.userId, A.studioId, s, v)).toBe("linked");
  });

  it("two charts linked to one visit at the same moment: one wins", async () => {
    const member = await seedMember(A, "link-race");
    const v = await visit(A, { practitionerId: null });
    const charts = [await chart(A), await chart(A, { practitionerId: member.practitionerId })];
    const results = await Promise.all(charts.map((s) => link(A.userId, A.studioId, s, v)));
    expect(results.sort()).toEqual(["appointment_has_chart", "linked"]);
    const live = await adminQuery("select count(*)::int as n from public.sessions where appointment_id = $1 and deleted_at is null", [v]);
    expect((live.rows[0] as { n: number }).n).toBe(1);
  });

  it("a double submit of one chart links it once", async () => {
    const s = await chart(A);
    const v = await visit(A);
    const results = await Promise.all([link(A.userId, A.studioId, s, v), link(A.userId, A.studioId, s, v)]);
    expect(results.sort()).toEqual(["already_linked", "linked"]);
  });

  it("refuses a chart with a card attempt, even one that failed", async () => {
    const p = await seedQuickCheckoutScenario({ label: "link-attempt", withCard: true, cardStatus: "active", withTemplate: true, withSignature: true, signatureCurrent: true, connect: "enabled", attempt: "failed" });
    await adminQuery("update public.sessions set appointment_id = null where id = $1", [p.sessionId]);
    expect(await link(p.practitionerUserId, p.studioId, p.sessionId as string, p.appointmentId)).toBe("chart_has_card_attempt");
    expect(await linkedTo(p.sessionId as string)).toBeNull();
  });

  it("changes no money or visit row, and leaves a finished chart finished with no edit mark (0558)", async () => {
    const s = await chart(A);
    const v = await visit(A, { status: "confirmed" });
    await adminQuery("update public.sessions set chart_completed_at = now(), chart_completed_by = $2 where id = $1", [s, A.practitionerId]);
    const read = async () => (await adminQuery(
      `select a.status,
              (select chart_completed_at from public.sessions where id = $2) as completed_at,
              (select count(*)::int from public.appointment_settlements where appointment_id = $1) as settlements,
              (select count(*)::int from public.visit_bills where appointment_id = $1) as bills,
              (select count(*)::int from public.payment_charge_attempts where appointment_id = $1 or session_id = $2) as attempts,
              (select count(*)::int from public.session_chart_events where session_id = $2) as events
         from public.appointments a where a.id = $1`, [v, s])).rows[0];
    const before = await read();
    expect(await link(A.userId, A.studioId, s, v)).toBe("linked");
    expect(await read()).toEqual(before);
    expect(before).toMatchObject({ status: "confirmed", settlements: 0, bills: 0, attempts: 0, events: 0 });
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
