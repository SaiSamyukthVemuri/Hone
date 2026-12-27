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
    const { rows } = await adminQuery(
      "insert into public.sessions (studio_id, client_id, practitioner_id, performed_by_practitioner_id, modality) values ($1, $2, $3, $3, 'electrolysis') returning id",
      [studio.studioId, studio.clientId, studio.practitionerId],
    );
    const earlier = (rows[0] as { id: string }).id;
    const [linked, started] = await overlap(
      [studio.userId, studio.userId],
      (c) => c.query<{ r: string }>("select public.link_chart_to_appointment($1, $2, $3) as r", [studio.studioId, earlier, id]).then((r) => r.rows[0]!.r),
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
