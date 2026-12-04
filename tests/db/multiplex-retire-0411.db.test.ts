import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { MULTIPLEX_CONVERT_RETIRE_REASON as REASON } from "@/lib/machines/multiplex-convert";
import { MACHINE_CATALOGUE } from "@/lib/machines/catalogue";
import { planContractPublication } from "@/lib/machines/contract-publication";
import { adminQuery, adminTx, asRole, closePool, resolveLocalDbUrl, seedMember, seedSession, seedStudio, userQuery, type SeededStudio } from "@/tests/db/helpers/harness";

// 0411 retire_multiplex_legacy_area: the MultiPlex switch's check-and-retire in ONE transaction under the earlier area's row lock (HON-8, retirement race).
// The command's own contract, read from a migrated database: refusal writes nothing; a success voids exactly the seen passes and retires the block alone; tenant and role are
// soft_delete_session_block's; and the row lock serialises it against add_electrolysis_pass and the 0223 capture command in BOTH orders (two real connections), so no write can land between
// its check and its write. A machine-settings capture (0223) the caller did not see refuses the retire exactly like an unseen pass: the capture commands do not move the block's version.

let studio: SeededStudio;
let other: SeededStudio;
let sessionId = "";
const RETIRE = `select public.retire_multiplex_legacy_area($1::uuid, $2::uuid, $3::uuid, $4::timestamptz, $5::uuid[], $6::uuid[], $7::text) as r`;
const SIG = "public.retire_multiplex_legacy_area(uuid,uuid,uuid,timestamptz,uuid[],uuid[],text)";
const ADD_PASS = `select * from public.add_electrolysis_pass($1::uuid, $2::uuid, $3::uuid, null, 'Chin', array['Chin']::text[], null, null, 'thermo', null, null, null, null, null, null, 'Picoflash', 10, 15, null, '13.56 MHz', 77, null, null, 40, 3, null)`;

// A machine-settings capture on a legacy area, through the real 0223 command as the practitioner: xCell Pur MultiPlex, published from the shipped catalogue.
const PUR = "dectro-apilus:xcell-pur";
const pur = planContractPublication(MACHINE_CATALOGUE).publish.find((p) => p.p_machine_profile_id === PUR && p.p_mode_key === "multiplex")!;
let purPublished = false;
let machineId = "";
const CAPTURE = `select public.record_treatment_setup_group($1::uuid, $2::uuid, 'multiplex', null, '{}'::smallint[], $3::jsonb, $4::uuid, $5::uuid, 'g') as n`;
const captureReadings = () => {
  const fields = pur.p_fields as Array<{ stage_key: string; field_key: string; native_unit: string; decimals: number; optional: boolean }>;
  return JSON.stringify(fields.filter((f) => !f.optional).map((f) => ({ ...(f.stage_key ? { stage_key: f.stage_key } : {}), field_key: f.field_key, value: f.native_unit === "count" ? "3" : "1", native_unit: f.native_unit, decimals: f.decimals, observation_source: "practitioner-entered" })));
};
const capturesOn = async (blockId: string) => (await adminQuery(`select id from public.treatment_setup_captures where session_block_id=$1 order by id`, [blockId])).rows.map((r) => r.id as string);
async function capture(blockId: string): Promise<string> {
  const before = new Set(await capturesOn(blockId));
  await userQuery(studio.userId, CAPTURE, [blockId, machineId, captureReadings(), sessionId, studio.clientId]);
  const made = (await capturesOn(blockId)).filter((id) => !before.has(id));
  expect(made, "the capture landed on the legacy area").toHaveLength(1);
  return made[0]!;
}

beforeAll(async () => {
  await adminQuery("select public.sync_machine_profile_contract($1,$2,$3,$4,$5,$6::jsonb)", [pur.p_machine_profile_id, pur.p_machine_profile_version, pur.p_mode_key, pur.p_channels_max, pur.p_requires_installed_option, JSON.stringify(pur.p_fields)]);
  purPublished = true;
  studio = await seedStudio(`r411-${randomUUID().slice(0, 6)}`);
  other = await seedStudio(`r411o-${randomUUID().slice(0, 6)}`);
  ({ sessionId } = await seedSession(studio));
  const { rows: [{ id }] } = await userQuery(studio.userId, `select public.register_studio_machine($1, $2, $3, $4, $5) as id`, [studio.studioId, PUR, pur.p_machine_profile_version, "Room 411", pur.p_requires_installed_option ? [pur.p_requires_installed_option] : []]);
  machineId = id as string;
}, 60_000);
afterAll(async () => {
  try {
    if (purPublished) {
      await adminTx(async (q) => {
        await q(`set local session_replication_role = replica`);
        await q(`delete from public.machine_profile_field_contract where machine_profile_id=$1`, [PUR]);
        await q(`delete from public.machine_profile_mode_contract where machine_profile_id=$1`, [PUR]);
      });
    }
  } finally {
    await closePool();
  }
});

async function legacyArea(passes = 2): Promise<{ id: string; version: string; passIds: string[] }> {
  const id = randomUUID();
  const { rows: [{ n }] } = await adminQuery(`select coalesce(max(sort_order),0)::int n from public.session_blocks where session_id=$1`, [sessionId]);
  await adminQuery(`insert into public.session_blocks (id, studio_id, session_id, sort_order, primary_area, side, mode) values ($1,$2,$3,$4,'Chin','left','thermo')`, [id, studio.studioId, sessionId, n + 1]);
  const passIds: string[] = [];
  for (let i = 0; i < passes; i++) {
    const e = randomUUID();
    await adminQuery(`insert into public.electrolysis_entries (id, session_id, block_id, area, areas, mode, thermolysis_intensity_percent, thermolysis_duration_seconds) values ($1,$2,$3,'Chin',array['Chin']::text[],'thermo',40,3)`, [e, sessionId, id]);
    passIds.push(e);
  }
  const { rows: [{ v }] } = await adminQuery(`select (to_json(updated_at)#>>'{}') v from public.session_blocks where id=$1`, [id]);
  return { id, version: v as string, passIds };
}
async function stateOf(blockId: string) {
  const { rows: [b] } = await adminQuery(`select deleted_at, delete_reason, deleted_by, (to_json(updated_at)#>>'{}') v from public.session_blocks where id=$1`, [blockId]);
  const { rows: en } = await adminQuery(`select id, deleted_at, delete_reason, deleted_by from public.electrolysis_entries where block_id=$1 order by id`, [blockId]);
  return { block: { live: b.deleted_at === null, reason: b.delete_reason, by: b.deleted_by }, passes: en.map((e) => ({ id: e.id as string, live: e.deleted_at === null, reason: e.delete_reason, by: e.deleted_by })) };
}
const retire = (userId: string, a: { id: string; version: string | null; seen: string[]; caps?: string[] | null }, client = studio.clientId) => userQuery(userId, RETIRE, [sessionId, client, a.id, a.version, a.seen, a.caps === undefined ? [] : a.caps, REASON]).then((r) => r.rows[0].r as string);

describe("0411 retire_multiplex_legacy_area: the command's contract", () => {
  it("EXECUTE: authenticated only (anon and service_role cannot run it)", async () => {
    const { rows } = await adminQuery(
      `select r, has_function_privilege(r, '${SIG}', 'execute') ok from unnest(array['anon','authenticated','service_role']) r order by r`,
    );
    expect(rows.map((x) => [x.r, x.ok])).toEqual([["anon", false], ["authenticated", true], ["service_role", false]]);
    await expect(asRole("anon", (q) => q(`select public.retire_multiplex_legacy_area(null,null,null,null,null,null,null)`))).rejects.toThrow(/permission denied/);
    const { rows: [p] } = await adminQuery(`select prosecdef, proconfig from pg_proc where oid = '${SIG}'::regprocedure`);
    expect(p.prosecdef).toBe(true);
    expect(p.proconfig).toEqual(['search_path=""']);
    const { rows: [{ n }] } = await adminQuery(`select count(*)::int n from pg_proc where proname = 'retire_multiplex_legacy_area'`);
    expect(n, "exactly one signature (no stale overload without the capture check)").toBe(1);
  });

  it("seen version and seen passes: voids exactly those passes and retires the block alone, attributed to the caller, with the reason", async () => {
    const a = await legacyArea();
    expect(await retire(studio.userId, { id: a.id, version: a.version, seen: a.passIds })).toBe("retired");
    const s = await stateOf(a.id);
    expect(s.block).toEqual({ live: false, reason: REASON, by: studio.practitionerId });
    expect(s.passes.every((p) => !p.live && p.reason === REASON && p.by === studio.practitionerId)).toBe(true);
    // A retry after the answer was lost: already retired by this switch, nothing written.
    const before = JSON.stringify(await stateOf(a.id));
    expect(await retire(studio.userId, { id: a.id, version: a.version, seen: a.passIds })).toBe("already_retired");
    expect(JSON.stringify(await stateOf(a.id))).toBe(before);
  });

  it.each([
    ["a moved version", async (a: Awaited<ReturnType<typeof legacyArea>>) => ({ version: "2020-01-01T00:00:00+00:00", seen: a.passIds })],
    ["no version", async (a: Awaited<ReturnType<typeof legacyArea>>) => ({ version: null, seen: a.passIds })],
    ["a live pass outside the seen set", async (a: Awaited<ReturnType<typeof legacyArea>>) => ({ version: a.version, seen: a.passIds.slice(1) })],
    ["no seen set at all while passes are live", async (a: Awaited<ReturnType<typeof legacyArea>>) => ({ version: a.version, seen: [] as string[] })],
    ["a block that gained a machine identity", async (a: Awaited<ReturnType<typeof legacyArea>>) => {
      await adminQuery(`update public.session_blocks set machine_profile_id='dectro-apilus:xcell' where id=$1`, [a.id]);
      const { rows: [{ v }] } = await adminQuery(`select (to_json(updated_at)#>>'{}') v from public.session_blocks where id=$1`, [a.id]);
      return { version: v as string, seen: a.passIds };
    }],
  ])("refuses %s: 'changed', and NOTHING is written", async (_n, make) => {
    const a = await legacyArea();
    const args = await make(a);
    const before = JSON.stringify(await stateOf(a.id));
    expect(await retire(studio.userId, { id: a.id, ...args })).toBe("changed");
    expect(JSON.stringify(await stateOf(a.id))).toBe(before);
  });

  it.each([
    ["an empty seen capture set while the area holds a capture", (): string[] | null => []],
    ["no seen capture set at all (null) while the area holds a capture", (): string[] | null => null],
    ["a seen capture set naming a different capture", (): string[] | null => [randomUUID()]],
  ])("refuses %s: 'changed', NOTHING is written, and the capture is untouched", async (_n, seenCaps) => {
    const a = await legacyArea();
    const cap = await capture(a.id);
    const before = JSON.stringify(await stateOf(a.id));
    expect(await retire(studio.userId, { id: a.id, version: a.version, seen: a.passIds, caps: seenCaps() })).toBe("changed");
    expect(JSON.stringify(await stateOf(a.id))).toBe(before);
    expect(await capturesOn(a.id)).toEqual([cap]);
  });

  it("every capture seen: retired; the captures themselves are never written (immutable, hidden only with the area)", async () => {
    const a = await legacyArea();
    const cap = await capture(a.id);
    const { rows: [{ v }] } = await adminQuery(`select (to_json(updated_at)#>>'{}') v from public.session_blocks where id=$1`, [a.id]);
    expect(v, "a 0223 capture does not move the block's version: the version check alone cannot see it").toBe(a.version);
    const capRow = JSON.stringify((await adminQuery(`select * from public.treatment_setup_captures where id=$1`, [cap])).rows);
    expect(await retire(studio.userId, { id: a.id, version: a.version, seen: a.passIds, caps: [cap] })).toBe("retired");
    expect((await stateOf(a.id)).block.live).toBe(false);
    expect(JSON.stringify((await adminQuery(`select * from public.treatment_setup_captures where id=$1`, [cap])).rows)).toBe(capRow);
  });

  it("an area retired by something else (a plain remove) is 'changed', and its orphan pass is not re-stamped", async () => {
    const a = await legacyArea(1);
    await userQuery(studio.userId, `select public.soft_delete_session_block($1,$2,$3,$4)`, [sessionId, studio.clientId, a.id, "Removed by the practitioner"]);
    const before = JSON.stringify(await stateOf(a.id));
    expect(await retire(studio.userId, { id: a.id, version: a.version, seen: a.passIds })).toBe("changed");
    expect(JSON.stringify(await stateOf(a.id))).toBe(before);
  });

  it("tenant and role: another studio's practitioner, a wrong client, an inactive member and an unknown block are refused, nothing written", async () => {
    const a = await legacyArea(1);
    const before = JSON.stringify(await stateOf(a.id));
    await expect(retire(other.userId, { id: a.id, version: a.version, seen: a.passIds })).rejects.toThrow(/not writable by this practitioner/);
    await expect(retire(studio.userId, { id: a.id, version: a.version, seen: a.passIds }, other.clientId)).rejects.toThrow(/does not belong to that client/);
    const m = await seedMember(studio, `r411i-${randomUUID().slice(0, 6)}`);
    await adminQuery(`update public.practitioners set active=false where id=$1`, [m.practitionerId]);
    await expect(retire(m.userId, { id: a.id, version: a.version, seen: a.passIds })).rejects.toThrow(/not writable by this practitioner/);
    await expect(retire(studio.userId, { id: randomUUID(), version: a.version, seen: a.passIds })).rejects.toThrow(/does not belong to this session/);
    expect(JSON.stringify(await stateOf(a.id))).toBe(before);
    // A non-owner active practitioner of the studio may run it, like soft_delete_session_block.
    const n = await seedMember(studio, `r411m-${randomUUID().slice(0, 6)}`);
    expect(await retire(n.userId, { id: a.id, version: a.version, seen: a.passIds })).toBe("retired");
  });
});

// TWO REAL CONNECTIONS. The race the command closes: a writer committing between the retire's check and its write. With the row lock that interleaving cannot exist; each order is shown.
describe("0411: the row lock serialises the retire against another tab's add-pass, in both orders", () => {
  const connect = async (userId: string) => {
    const c = new Client({ connectionString: resolveLocalDbUrl() });
    await c.connect();
    await c.query("begin");
    await c.query("set local role authenticated");
    await c.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: userId, role: "authenticated" })]);
    await c.query("set local lock_timeout = '20s'");
    return c;
  };
  const waiting = async (pid: number) => {
    for (let i = 0; i < 100; i++) {
      const { rows } = await adminQuery(`select wait_event_type from pg_stat_activity where pid=$1`, [pid]);
      if (rows[0]?.wait_event_type === "Lock") return true;
      await new Promise((r) => setTimeout(r, 50));
    }
    return false;
  };

  it("add-pass holds the lock first: the retire WAITS, then sees the committed pass and refuses; the pass and the area stay live", async () => {
    const a = await legacyArea();
    const tab2 = await connect(studio.userId);
    const tab1 = await connect(studio.userId);
    try {
      const { rows: [{ entry_id: added }] } = await tab2.query(ADD_PASS, [sessionId, studio.clientId, a.id]);
      const { rows: [{ pid }] } = await tab1.query(`select pg_backend_pid() pid`);
      const pending = tab1.query(RETIRE, [sessionId, studio.clientId, a.id, a.version, a.passIds, [], REASON]);
      expect(await waiting(pid), "the retire waits on the block's row lock").toBe(true);
      await tab2.query("commit");
      expect((await pending).rows[0].r).toBe("changed");
      await tab1.query("commit");
      const s = await stateOf(a.id);
      expect(s.block.live).toBe(true);
      expect(s.passes.find((p) => p.id === added)).toMatchObject({ live: true });
      expect(s.passes.every((p) => p.live), "nothing was voided").toBe(true);
    } finally {
      await tab2.end().catch(() => undefined);
      await tab1.end().catch(() => undefined);
    }
  }, 30_000);

  it("the retire holds the lock first: add-pass WAITS, then finds the area retired and is refused; nothing is left hidden", async () => {
    const a = await legacyArea();
    const tab1 = await connect(studio.userId);
    const tab2 = await connect(studio.userId);
    try {
      expect((await tab1.query(RETIRE, [sessionId, studio.clientId, a.id, a.version, a.passIds, [], REASON])).rows[0].r).toBe("retired");
      const { rows: [{ pid }] } = await tab2.query(`select pg_backend_pid() pid`);
      const pending = tab2.query(ADD_PASS, [sessionId, studio.clientId, a.id]).then(() => "added", (e: Error) => e.message);
      expect(await waiting(pid), "the add-pass waits on the block's row lock").toBe(true);
      await tab1.query("commit");
      expect(await pending).toMatch(/does not belong to this session/);
      await tab2.query("rollback");
      const s = await stateOf(a.id);
      expect(s.block.live).toBe(false);
      expect(s.passes.map((p) => p.id).sort(), "no pass was added to the retired area").toEqual([...a.passIds].sort());
    } finally {
      await tab1.end().catch(() => undefined);
      await tab2.end().catch(() => undefined);
    }
  }, 30_000);

  it("a capture holds the block first (FOR SHARE): the retire WAITS, then sees the committed capture and refuses; the capture and the area stay visible", async () => {
    const a = await legacyArea();
    const tab2 = await connect(studio.userId);
    const tab1 = await connect(studio.userId);
    try {
      await tab2.query(CAPTURE, [a.id, machineId, captureReadings(), sessionId, studio.clientId]);
      const { rows: [{ pid }] } = await tab1.query(`select pg_backend_pid() pid`);
      const pending = tab1.query(RETIRE, [sessionId, studio.clientId, a.id, a.version, a.passIds, [], REASON]);
      expect(await waiting(pid), "the retire waits on the block's row lock").toBe(true);
      await tab2.query("commit");
      expect((await pending).rows[0].r).toBe("changed");
      await tab1.query("commit");
      const s = await stateOf(a.id);
      expect(s.block.live, "the area (and the capture on it) is not hidden").toBe(true);
      expect(s.passes.every((p) => p.live), "nothing was voided").toBe(true);
      expect(await capturesOn(a.id)).toHaveLength(1);
    } finally {
      await tab2.end().catch(() => undefined);
      await tab1.end().catch(() => undefined);
    }
  }, 30_000);

  it("the retire holds the lock first: the capture WAITS, then finds the area retired and is refused; nothing is left hidden", async () => {
    const a = await legacyArea();
    const tab1 = await connect(studio.userId);
    const tab2 = await connect(studio.userId);
    try {
      expect((await tab1.query(RETIRE, [sessionId, studio.clientId, a.id, a.version, a.passIds, [], REASON])).rows[0].r).toBe("retired");
      const { rows: [{ pid }] } = await tab2.query(`select pg_backend_pid() pid`);
      const pending = tab2.query(CAPTURE, [a.id, machineId, captureReadings(), sessionId, studio.clientId]).then(() => "captured", (e: Error) => e.message);
      expect(await waiting(pid), "the capture waits on the block's row lock").toBe(true);
      await tab1.query("commit");
      expect(await pending).toMatch(/Unknown treatment block/);
      await tab2.query("rollback");
      expect((await stateOf(a.id)).block.live).toBe(false);
      expect(await capturesOn(a.id), "no capture was recorded on the retired area").toEqual([]);
    } finally {
      await tab1.end().catch(() => undefined);
      await tab2.end().catch(() => undefined);
    }
  }, 30_000);
});
