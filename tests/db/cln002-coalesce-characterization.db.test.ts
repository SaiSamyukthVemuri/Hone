import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import {
  adminQuery,
  closePool,
  resolveLocalDbUrl,
  seedStudio,
  type SeededStudio,
} from "./helpers/harness";
import { resolveStartSessionShape, type StartSessionShape } from "./helpers/start-session-shape";

const COALESCE_MINUTES = 90;
const CALL5 = "select * from public.start_session($1,$2,$3,$4,$5)";
const CALL4 = "select * from public.start_session($1,$2,$3,$4)";

type Start = { session_id: string; reused: boolean };

let S: SeededStudio;
let user: Client;
let shape: StartSessionShape;

async function detectShape(): Promise<StartSessionShape> {
  const src = await adminQuery(
    `select p.prosrc from pg_proc p
      where p.oid = 'public.start_session(uuid,text,uuid,integer,uuid)'::regprocedure`,
  );
  if (src.rows.length !== 1) throw new Error(`expected one five-argument start_session, found ${src.rows.length}`);
  const hist = await adminQuery(`select version from supabase_migrations.schema_migrations order by version`);
  return resolveStartSessionShape({
    prosrc: (src.rows[0] as { prosrc: string }).prosrc,
    migrationsRecorded: (hist.rows as Array<{ version: string }>).map((r) => r.version),
  });
}

beforeAll(async () => {
  shape = await detectShape();
  S = await seedStudio("cln002-char");
  user = new Client({ connectionString: resolveLocalDbUrl() });
  await user.connect();
  await user.query("set statement_timeout = '15s'");
  await user.query("set role authenticated");
  await user.query("select set_config('request.jwt.claims', $1, false)", [
    JSON.stringify({ sub: S.userId, role: "authenticated" }),
  ]);
});

afterAll(async () => {
  await user?.end();
  await closePool();
});

let slot = 0;
async function appointment(): Promise<string> {
  const id = randomUUID();
  slot += 2;
  await adminQuery(
    `insert into public.appointments
       (id,studio_id,client_id,practitioner_id,starts_at,ends_at,duration_minutes,status)
     values ($1,$2,$3,$4,now()-make_interval(hours=>$5+1),now()-make_interval(hours=>$5),60,'confirmed')`,
    [id, S.studioId, S.clientId, S.practitionerId, slot],
  );
  return id;
}

async function start(appointmentId: string | null, call: string = CALL5): Promise<Start> {
  const args: unknown[] = [S.clientId, "electrolysis", appointmentId, COALESCE_MINUTES];
  if (call === CALL5) args.push(S.studioId);
  const r = await user.query(call, args);
  return r.rows[0] as Start;
}

async function links(): Promise<Array<{ id: string; appointment_id: string | null }>> {
  const r = await adminQuery(
    `select id, appointment_id from public.sessions
      where client_id=$1 and deleted_at is null order by started_at, id`,
    [S.clientId],
  );
  return r.rows as Array<{ id: string; appointment_id: string | null }>;
}

async function purge(): Promise<void> {
  await adminQuery(`delete from public.sessions where client_id=$1`, [S.clientId]);
}

describe("CLN-002 baseline: start_session behaviour that holds before and after 0241", () => {
  it("a start for A creates one chart linked to A", async () => {
    await purge();
    const a = await appointment();
    const first = await start(a);
    expect(first.reused).toBe(false);
    expect(await links()).toEqual([{ id: first.session_id, appointment_id: a }]);
  });

  it("a second start for A inside the window reuses A's chart and keeps its link", async () => {
    await purge();
    const a = await appointment();
    const first = await start(a);
    const again = await start(a);
    expect(again).toEqual({ session_id: first.session_id, reused: true });
    expect(await links()).toEqual([{ id: first.session_id, appointment_id: a }]);
  });

  it("a start with no appointment reuses the recent chart without relinking it", async () => {
    await purge();
    const a = await appointment();
    const first = await start(a);
    expect(await start(null)).toEqual({ session_id: first.session_id, reused: true });
    expect(await links()).toEqual([{ id: first.session_id, appointment_id: a }]);
  });

  it("outside the coalesce window a start for B creates B's own chart", async () => {
    await purge();
    const a = await appointment();
    const b = await appointment();
    const first = await start(a);
    await adminQuery(`update public.sessions set started_at = now() - interval '91 minutes' where id=$1`, [first.session_id]);
    const second = await start(b);
    expect(second.reused).toBe(false);
    expect(second.session_id).not.toBe(first.session_id);
    expect(await links()).toEqual([
      { id: first.session_id, appointment_id: a },
      { id: second.session_id, appointment_id: b },
    ]);
  });
});

describe("CLN-002 start_session shape", () => {
  it("resolves to exactly one shape from the database (never guessed)", () => {
    expect(["0181", "0241"]).toContain(shape);
  });
});

describe("CLN-002 contract for the start_session this database runs", () => {
  for (const [label, call] of [["five-argument", CALL5], ["legacy four-argument", CALL4]] as const) {
    async function targetContract(): Promise<void> {
      await purge();
      const a = await appointment();
      const b = await appointment();
      const first = await start(a, call);
      const second = await start(b, call);
      expect(second.reused).toBe(false);
      expect(second.session_id).not.toBe(first.session_id);
      expect(await links()).toEqual([
        { id: first.session_id, appointment_id: a },
        { id: second.session_id, appointment_id: b },
      ]);
    }

    it(`${label}: a start for B inside A's window follows the contract of the detected shape`, async () => {
      if (shape === "0241") {
        await targetContract();
        return;
      }
      await purge();
      const a = await appointment();
      const b = await appointment();
      const first = await start(a, call);
      const second = await start(b, call);
      expect(second).toEqual({ session_id: first.session_id, reused: true });
      expect(await links()).toEqual([{ id: first.session_id, appointment_id: a }]);
      await expect(targetContract()).rejects.toThrow();
    });
  }

  it("a start for B inside the window never takes a chart linked to a different appointment (both chains)", async () => {
    await purge();
    const a = await appointment();
    const b = await appointment();
    const first = await start(a);
    const second = await start(b);
    expect((await links()).find((l) => l.id === first.session_id)?.appointment_id).toBe(a);
    expect(second.session_id === first.session_id).toBe(shape === "0181");
  });
});
