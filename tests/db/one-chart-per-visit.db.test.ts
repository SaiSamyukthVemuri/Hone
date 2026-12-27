// Two starts for one visit that overlap on two real connections must end with one chart.
// The first transaction stays open until the second call has either answered or waits for a lock, so the overlap never depends on timing.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client } from "pg";
import { adminQuery, closePool, resolveLocalDbUrl, seedLegacyRecordStatus, seedMember, seedStudio, type SeededStudio } from "./helpers/harness";

type Start = { session_id: string; reused: boolean };

let studio: SeededStudio;
let member: { userId: string; practitionerId: string };
let hours = 0;

beforeAll(async () => {
  studio = await seedStudio("one-chart");
  member = await seedMember(studio, "one-chart");
});
beforeEach(() => adminQuery("delete from public.sessions where client_id = $1", [studio.clientId]));
afterAll(closePool);

async function visit(practitionerId: string | null): Promise<string> {
  const id = randomUUID();
  hours += 2;
  await adminQuery(
    `insert into public.appointments (id, studio_id, client_id, practitioner_id, starts_at, ends_at, duration_minutes, status)
     values ($1, $2, $3, $4, now() - make_interval(hours => $5 + 1), now() - make_interval(hours => $5), 60, 'confirmed')`,
    [id, studio.studioId, studio.clientId, practitionerId, hours],
  );
  return id;
}

async function connectAs(userId: string): Promise<{ client: Client; pid: number }> {
  const client = new Client({ connectionString: resolveLocalDbUrl() });
  await client.connect();
  const { rows } = await client.query<{ pid: number }>("select pg_backend_pid() as pid");
  await client.query("set statement_timeout = '15s'");
  await client.query("set role authenticated");
  await client.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: userId, role: "authenticated" })]);
  return { client, pid: rows[0]!.pid };
}

const start = (client: Client, modality: string, appointmentId: string) =>
  client
    .query<Start>("select * from public.start_session($1, $2, $3, 90, $4)", [studio.clientId, modality, appointmentId, studio.studioId])
    .then((r) => r.rows[0]!);

async function overlap<A, B>(users: [string, string], first: (c: Client) => Promise<A>, second: (c: Client) => Promise<B>): Promise<[A, B]> {
  const a = await connectAs(users[0]);
  const b = await connectAs(users[1]);
  try {
    await a.client.query("begin");
    const one = await first(a.client);
    let settled = false;
    const two = second(b.client).finally(() => { settled = true; });
    two.catch(() => undefined);
    for (const until = Date.now() + 10_000; !settled; await new Promise((r) => setTimeout(r, 20))) {
      const { rows } = await adminQuery("select 1 from pg_locks where pid = $1 and not granted", [b.pid]);
      if (rows.length > 0) break;
      if (Date.now() > until) throw new Error("the second call neither answered nor waited for a lock");
    }
    await a.client.query("commit");
    return [one, await two];
  } finally {
    await a.client.end();
    await b.client.end();
  }
}

const perTreatment = (on: boolean, studioId = studio.studioId) =>
  adminQuery("update public.studios set separate_chart_per_treatment = $2 where id = $1", [studioId, on]);
const linkAs = (c: Client, chartId: string, appointmentId: string) =>
  c.query<{ r: string }>("select public.link_chart_to_appointment($1, $2, $3) as r", [studio.studioId, chartId, appointmentId]).then((r) => r.rows[0]!.r);
async function looseChart(modality: string): Promise<string> {
  const { rows } = await adminQuery(
    "insert into public.sessions (studio_id, client_id, practitioner_id, performed_by_practitioner_id, modality) values ($1, $2, $3, $3, $4) returning id",
    [studio.studioId, studio.clientId, studio.practitionerId, modality],
  );
  return (rows[0] as { id: string }).id;
}
async function asMember<T>(userId: string, run: (c: Client) => Promise<T>): Promise<T> {
  const { client } = await connectAs(userId);
  try { return await run(client); } finally { await client.end(); }
}

const charts = async (appointmentId: string) =>
  (await adminQuery("select id from public.sessions where appointment_id = $1 and deleted_at is null", [appointmentId])).rows.map((r) => (r as { id: string }).id);

describe("one chart for one visit, two overlapping starts", () => {
  it("the same person and the same treatment, twice: one chart (holds since 0241)", async () => {
    const id = await visit(studio.practitionerId);
    const [one, two] = await overlap([studio.userId, studio.userId], (c) => start(c, "electrolysis", id), (c) => start(c, "electrolysis", id));
    expect(await charts(id)).toEqual([one.session_id]);
    expect(two).toEqual({ session_id: one.session_id, reused: true });
  });

  it("the same person in two tabs, electrolysis in one and laser in the other: one chart", async () => {
    const id = await visit(studio.practitionerId);
    const [one, two] = await overlap([studio.userId, studio.userId], (c) => start(c, "electrolysis", id), (c) => start(c, "laser", id));
    expect(await charts(id)).toEqual([one.session_id]);
    expect(two).toEqual({ session_id: one.session_id, reused: true });
  });

  it("two people on a visit that is assigned to nobody: one chart", async () => {
    const id = await visit(null);
    const [one, two] = await overlap([studio.userId, member.userId], (c) => start(c, "electrolysis", id), (c) => start(c, "electrolysis", id));
    expect(await charts(id)).toEqual([one.session_id]);
    expect(two).toEqual({ session_id: one.session_id, reused: true });
  });

  it("the owner links an earlier chart while a chart of the other treatment is started: one chart", async () => {
    const id = await visit(studio.practitionerId);
    const earlier = await looseChart("electrolysis");
    const [linked, started] = await overlap(
      [studio.userId, studio.userId],
      (c) => linkAs(c, earlier, id),
      (c) => start(c, "laser", id),
    );
    expect(linked).toBe("linked");
    expect(await charts(id)).toEqual([earlier]);
    expect(started).toEqual({ session_id: earlier, reused: true });
  });

  it("two different visits of one client keep a chart each", async () => {
    const [a, b] = [await visit(studio.practitionerId), await visit(studio.practitionerId)];
    const [one, two] = await overlap([studio.userId, studio.userId], (c) => start(c, "electrolysis", a), (c) => start(c, "laser", b));
    expect(await charts(a)).toEqual([one.session_id]);
    expect(await charts(b)).toEqual([two.session_id]);
  });

  it("the older start command without a studio follows the same rule, in both choices", async () => {
    const old = (c: Client, modality: string, id: string) =>
      c.query<Start>("select * from public.start_session($1, $2, $3, 90)", [studio.clientId, modality, id]).then((r) => r.rows[0]!);
    const one = await visit(studio.practitionerId);
    const [first, second] = await overlap([studio.userId, studio.userId], (c) => start(c, "electrolysis", one), (c) => old(c, "laser", one));
    expect(second).toEqual({ session_id: first.session_id, reused: true });
    expect(await charts(one)).toHaveLength(1);
    await perTreatment(true);
    try {
      const two = await visit(studio.practitionerId);
      const [e, l] = await overlap([studio.userId, studio.userId], (c) => old(c, "electrolysis", two), (c) => old(c, "laser", two));
      expect((await charts(two)).sort()).toEqual([e.session_id, l.session_id].sort());
      expect(await asMember(studio.userId, (c) => old(c, "laser", two))).toEqual({ session_id: l.session_id, reused: true });
    } finally {
      await perTreatment(false);
    }
  });

  it("another studio's choice has no effect here", async () => {
    const other = await seedStudio("one-chart-other");
    await perTreatment(true, other.studioId);
    const id = await visit(studio.practitionerId);
    const [one, two] = await overlap([studio.userId, studio.userId], (c) => start(c, "electrolysis", id), (c) => start(c, "laser", id));
    expect(two).toEqual({ session_id: one.session_id, reused: true });
    expect(await charts(id)).toHaveLength(1);
  });

  // Last on purpose: a voided chart cannot be deleted again, so the cleanup before each test could not remove it.
  it.each(["deleted", "voided"] as const)("a visit whose only chart is %s starts a new one, also for another person", async (state) => {
    const id = await visit(null);
    const a = await connectAs(studio.userId);
    const b = await connectAs(member.userId);
    try {
      const gone = (await start(a.client, "electrolysis", id)).session_id;
      if (state === "deleted") await adminQuery("update public.sessions set deleted_at = now() where id = $1", [gone]);
      else await seedLegacyRecordStatus(gone, "void");
      const mine = await start(a.client, "electrolysis", id);
      expect(mine.session_id).not.toBe(gone);
      expect(mine.reused).toBe(false);
      expect(await start(b.client, "laser", id)).toEqual({ session_id: mine.session_id, reused: true });
    } finally {
      await a.client.end();
      await b.client.end();
    }
  });
});

describe("one chart for each treatment", () => {
  beforeEach(() => perTreatment(true));
  afterAll(() => perTreatment(false));

  it("the same treatment twice at the same moment, by one person or by two: one chart", async () => {
    for (const second of [studio.userId, member.userId]) {
      const id = await visit(null);
      const [one, two] = await overlap([studio.userId, second], (c) => start(c, "laser", id), (c) => start(c, "laser", id));
      expect(await charts(id)).toEqual([one.session_id]);
      expect(two).toEqual({ session_id: one.session_id, reused: true });
    }
  });

  it("two treatments at the same moment, by one person or by two: two charts, and every later start opens its own", async () => {
    for (const second of [studio.userId, member.userId]) {
      const id = await visit(null);
      const [one, two] = await overlap([studio.userId, second], (c) => start(c, "electrolysis", id), (c) => start(c, "laser", id));
      expect(two.reused).toBe(false);
      expect((await charts(id)).sort()).toEqual([one.session_id, two.session_id].sort());
      await adminQuery("update public.sessions set started_at = now() - interval '5 hours' where appointment_id = $1", [id]);
      await asMember(studio.userId, async (c) => {
        expect(await start(c, "electrolysis", id)).toEqual({ session_id: one.session_id, reused: true });
        expect(await start(c, "laser", id)).toEqual({ session_id: two.session_id, reused: true });
      });
      expect(await charts(id)).toHaveLength(2);
    }
  });

  it("a link and a start of the same treatment at the same moment: one chart; of the other treatment: two", async () => {
    const same = await visit(studio.practitionerId), laser = await looseChart("laser");
    const [linked, started] = await overlap([studio.userId, studio.userId], (c) => linkAs(c, laser, same), (c) => start(c, "laser", same));
    expect([linked, started]).toEqual(["linked", { session_id: laser, reused: true }]);
    expect(await charts(same)).toEqual([laser]);

    const both = await visit(studio.practitionerId);
    await asMember(studio.userId, async (c) => {
      const first = await start(c, "electrolysis", both);
      expect(await linkAs(c, await looseChart("electrolysis"), both)).toBe("appointment_has_chart");
      const second = await looseChart("laser");
      expect(await linkAs(c, second, both)).toBe("linked");
      expect((await charts(both)).sort()).toEqual([first.session_id, second].sort());
    });
  });

  it("the choice counts at each start: on gives the second chart, off again changes and adds nothing", async () => {
    const id = await visit(studio.practitionerId);
    await perTreatment(false);
    await asMember(studio.userId, async (c) => {
      const one = await start(c, "electrolysis", id);
      expect(await start(c, "laser", id)).toEqual({ session_id: one.session_id, reused: true });
      await perTreatment(true);
      const two = await start(c, "laser", id);
      expect(two.reused).toBe(false);
      const rows = async () => (await adminQuery("select to_jsonb(s) as row from public.sessions s where s.appointment_id = $1 order by s.id", [id])).rows;
      const before = await rows();
      await perTreatment(false);
      for (const modality of ["electrolysis", "laser"]) expect((await start(c, modality, id)).session_id).toBe(two.session_id);
      expect(await linkAs(c, await looseChart("laser"), id)).toBe("appointment_has_chart");
      expect(await rows()).toEqual(before);
    });
  });

  it("a deleted chart of one treatment gives way to a new one, and the other treatment's chart stays", async () => {
    const id = await visit(studio.practitionerId);
    await asMember(studio.userId, async (c) => {
      const kept = await start(c, "electrolysis", id);
      const gone = await start(c, "laser", id);
      await adminQuery("update public.sessions set deleted_at = now() where id = $1", [gone.session_id]);
      const again = await start(c, "laser", id);
      expect(again.reused).toBe(false);
      expect((await charts(id)).sort()).toEqual([kept.session_id, again.session_id].sort());
    });
  });

  it("only an active owner of the studio changes the choice", async () => {
    const flip = "update public.studios set separate_chart_per_treatment = false where id = $1 returning id";
    const outsider = await seedStudio("one-chart-outsider");
    for (const user of [member.userId, outsider.userId]) {
      expect(await asMember(user, async (c) => (await c.query(flip, [studio.studioId])).rowCount)).toBe(0);
    }
    expect(await asMember(studio.userId, async (c) => (await c.query(flip, [studio.studioId])).rowCount)).toBe(1);
  });
});
