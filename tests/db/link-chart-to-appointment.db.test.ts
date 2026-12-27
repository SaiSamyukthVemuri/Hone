import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { Pool, type PoolClient } from "pg";
import {
  adminQuery,
  asRole,
  asUser,
  closePool,
  resolveLocalDbUrl,
  seedLegacyRecordStatus,
  seedMember,
  seedStudio,
  type SeededStudio,
} from "./helpers/harness";
import { seedQuickCheckoutScenario } from "./helpers/payment-seed";
import { expectBlockedOn } from "./helpers/waitlist-concurrency";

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

const START = "select session_id, reused from public.start_session($1, $2, $3, 90, $4)";
const chartsOn = async (visitId: string) =>
  ((await adminQuery("select id from public.sessions where appointment_id = $1 and deleted_at is null", [visitId])).rows as { id: string }[]).map((r) => r.id);

describe("0516 against a chart start at the same moment, on two connections", () => {
  let pool: Pool;
  beforeAll(() => { pool = new Pool({ connectionString: resolveLocalDbUrl(), max: 4 }); });
  afterAll(async () => { await pool.end(); });

  async function signedIn(userId: string): Promise<{ c: PoolClient; pid: number }> {
    const c = await pool.connect();
    await c.query("begin");
    await c.query("set local role authenticated");
    await c.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: userId, role: "authenticated" })]);
    return { c, pid: (await c.query("select pg_backend_pid() as pid")).rows[0].pid as number };
  }

  // The first command runs and stays open; the second is seen waiting on it; then both commit in that order.
  async function inOrder(first: { user: string; sql: string; args: unknown[] }, second: { user: string; sql: string; args: unknown[] }) {
    const a = await signedIn(first.user);
    const b = await signedIn(second.user);
    try {
      const one = (await a.c.query(first.sql, first.args)).rows[0];
      const waiting = b.c.query(second.sql, second.args);
      await expectBlockedOn(b.pid, "the second command waits for the first");
      await a.c.query("commit");
      const two = (await waiting).rows[0];
      await b.c.query("commit");
      return [one, two];
    } finally {
      for (const { c } of [a, b]) { await c.query("rollback").catch(() => undefined); c.release(); }
    }
  }
  const linkOf = (s: string, v: string) => ({ user: A.userId, sql: LINK, args: [A.studioId, s, v] });
  const startBy = (user: string, v: string, modality = "electrolysis") => ({ user, sql: START, args: [A.clientId, modality, v, A.studioId] });

  it("the same practitioner starts a chart while the link is open: the start reuses the linked chart", async () => {
    const s = await chart(A);
    const v = await visit(A);
    const [linked, started] = await inOrder(linkOf(s, v), startBy(A.userId, v));
    expect(linked.result).toBe("linked");
    expect(started).toEqual({ session_id: s, reused: true });
    expect(await chartsOn(v)).toEqual([s]);
  });

  it("a colleague's chart start comes first: the link waits and is refused", async () => {
    const colleague = await seedMember(A, "link-start-first");
    const s = await chart(A);
    const v = await visit(A, { practitionerId: null });
    const [started, linked] = await inOrder(startBy(colleague.userId, v), linkOf(s, v));
    expect(linked.result).toBe("appointment_has_chart");
    expect(await linkedTo(s)).toBeNull();
    expect(await chartsOn(v)).toEqual([started.session_id]);
  });

  // Known limit, not made by 0516: start_session (0241) does not look for a chart of a colleague or of the other modality.
  it("start_session alone gives an unassigned visit two charts, with no link and no race", async () => {
    const colleague = await seedMember(A, "link-no-race");
    const v = await visit(A, { practitionerId: null });
    for (const user of [A.userId, colleague.userId]) await asUser(user, (q) => q(START, [A.clientId, "electrolysis", v, A.studioId]));
    expect(await chartsOn(v)).toHaveLength(2);
  });

  it.each(["colleague", "other modality"] as const)("a %s chart start that waits for the link still makes its chart, and the visit is still paid once", async (kind) => {
    const colleague = await seedMember(A, "link-second-chart");
    const s = await chart(A);
    const v = await visit(A, { practitionerId: null });
    const start = kind === "colleague" ? startBy(colleague.userId, v) : startBy(A.userId, v, "laser");
    const [linked, started] = await inOrder(linkOf(s, v), start);
    expect(linked.result).toBe("linked");
    expect(started.reused).toBe(false);
    expect((await chartsOn(v)).sort()).toEqual([s, started.session_id as string].sort());
    const pay = () => asUser(A.userId, (q) => q("select result from public.record_appointment_settlement($1, $2, 'paid_cash', 4500, null, false)", [A.studioId, v]));
    expect((await pay()).rows[0].result).toBe("recorded");
    expect((await pay()).rows[0].result).toBe("already_settled");
  });
});

describe("0516 and money that is already recorded", () => {
  it("a visit that already has two charts keeps both, takes no third by linking, and is paid once", async () => {
    const colleague = await seedMember(A, "link-two-charts");
    const v = await visit(A);
    const two = [await chart(A), await chart(A, { practitionerId: colleague.practitionerId })];
    await adminQuery("update public.sessions set appointment_id = $1 where id = any($2::uuid[])", [v, two]);
    const seen = async () => (await asUser(A.userId, (q) => q("select to_jsonb(s) as row from public.sessions s where s.appointment_id = $1 order by s.id", [v]))).rows;
    const before = await seen();
    expect(before).toHaveLength(2);
    expect(await link(A.userId, A.studioId, two[0], v)).toBe("already_linked");
    const walkIn = await chart(A);
    expect(await link(A.userId, A.studioId, walkIn, v)).toBe("appointment_has_chart");
    expect(await linkedTo(walkIn)).toBeNull();
    const pay = () => asUser(A.userId, (q) => q("select result from public.record_appointment_settlement($1, $2, 'paid_cash', 4500, null, false)", [A.studioId, v]));
    expect((await pay()).rows[0].result).toBe("recorded");
    expect((await pay()).rows[0].result).toBe("already_settled");
    expect(await seen()).toEqual(before);
  });

  it("a chart with an older paid price, linked to a paid visit, cannot be paid a second time", async () => {
    const p = await seedQuickCheckoutScenario({ label: "link-paid", withCard: true, cardStatus: "active", withTemplate: true, withSignature: true, signatureCurrent: true, connect: "enabled" });
    await adminQuery("update public.sessions set deleted_at = now() where id = $1", [p.sessionId]);
    const walkIn = randomUUID();
    await adminQuery(
      `insert into public.sessions (id, studio_id, client_id, practitioner_id, modality, price_paid_cents)
       select $1, s.studio_id, s.client_id, s.practitioner_id, s.modality, 4500 from public.sessions s where s.id = $2`, [walkIn, p.sessionId]);
    const pay = (method: string) => asUser(p.practitionerUserId, (q) => q("select result from public.record_appointment_settlement($1, $2, $3, 4500, null, false)", [p.studioId, p.appointmentId, method]));
    expect((await pay("paid_cash")).rows[0].result).toBe("recorded");
    const money = async () => (await adminQuery(
      `select (select coalesce(jsonb_agg(to_jsonb(x) order by x.id), '[]') from public.appointment_settlements x where x.appointment_id = $1) as settlements,
              (select price_paid_cents from public.sessions where id = $2) as price`, [p.appointmentId, walkIn])).rows[0];
    const before = await money();
    expect(await link(p.practitionerUserId, p.studioId, walkIn, p.appointmentId)).toBe("linked");
    expect(await money()).toEqual(before);
    expect((await pay("paid_e_transfer")).rows[0].result).toBe("already_settled");
    expect(await money()).toEqual(before);
  });
});
