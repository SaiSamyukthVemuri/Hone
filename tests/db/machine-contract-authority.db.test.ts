import { afterAll, describe, expect, it } from "vitest";

import { randomUUID } from "node:crypto";

import { Client } from "pg";

import {
  adminQuery,
  RECORD_GROUP_SQL,
  asUser,
  closePool,
  resolveLocalDbUrl,
  seedMember,
  routeFor,
  seedSession,
  seedStudio,
  type SeededStudio,
} from "./helpers/harness";
import { expectBlockedOn } from "./helpers/waitlist-concurrency";

const PROFILE = `synthetic:authority-proof-${randomUUID().slice(0, 8)}`;

async function publish(
  version: number,
  opts: {
    channelsMax?: number | null;
    requiresOption?: string | null;
    fields?: Array<{
      field_key: string;
      native_unit: string;
      decimals: number;
      quantity: string;
      stage_key?: string;
      optional?: boolean;
    }>;
  } = {},
): Promise<number> {
  const r = await adminQuery(
    `select public.sync_machine_profile_contract($1,$2,$3,$4,$5,$6::jsonb) as n`,
    [
      PROFILE,
      version,
      "galvanic",
      opts.channelsMax === undefined ? 4 : opts.channelsMax,
      opts.requiresOption ?? null,
      JSON.stringify(
        opts.fields ?? [
          { field_key: "current", native_unit: "µA", decimals: 0, quantity: "current", optional: true },
          { field_key: "duration", native_unit: "s", decimals: 1, quantity: "duration", optional: true },
          { field_key: "reps", native_unit: "count", decimals: 0, quantity: "count", optional: true },
        ],
      ),
    ],
  );
  return Number(r.rows[0].n);
}

let unit = 0;
async function register(
  studio: SeededStudio,
  version = 1,
  options: string[] = [],
): Promise<string> {
  return asUser(studio.userId, async (q) => {
    const r = await q(
      `select public.register_studio_machine($1,$2,$3,$4,$5) as id`,
      [studio.studioId, PROFILE, version, `Unit ${++unit}`, options],
    );
    return r.rows[0].id as string;
  });
}

type Reading = Record<string, unknown>;
const recordAs = (
  userId: string,
  blockId: string,
  machineId: string,
  group: string,
  readings: Reading[],
  channels: number[] = [],
) =>
  routeFor(blockId).then((route) =>
    asUser(userId, (q) =>
      q(RECORD_GROUP_SQL, [
      blockId,
      machineId,
      "galvanic",
      group,
      channels,
      JSON.stringify(readings),
        route.sessionId,
        route.clientId,
      ]),
    ),
  );

const ok = (field: string, value: string): Reading => ({
  field_key: field,
  value,
  observation_source: "practitioner-entered",
});

async function party(userId: string): Promise<{ c: Client; pid: number }> {
  const c = new Client({ connectionString: resolveLocalDbUrl() });
  await c.connect();
  await c.query("begin");
  await c.query("set local role authenticated");
  await c.query("select set_config('request.jwt.claims', $1, true)", [
    JSON.stringify({ sub: userId, role: "authenticated" }),
  ]);
  const pid = Number((await c.query("select pg_backend_pid() as pid")).rows[0].pid);
  return { c, pid };
}

const recordOn = (
  c: Client,
  blockId: string,
  machineId: string,
  value: string,
  sessionId: string,
  clientId: string,
) =>
  c.query(
    `select public.record_treatment_setup_group($1,$2,'galvanic',null,'{}'::smallint[],$3::jsonb,$4::uuid,$5::uuid,'g') as n`,
    [blockId, machineId, JSON.stringify([ok("current", value)]), sessionId, clientId],
  );

type Settled =
  | { ok: true; rows: Array<Record<string, unknown>> }
  | { ok: false; code: string; message: string };

const bounded = (p: Promise<Settled>, why: string, ms = 6000): Promise<Settled> =>
  Promise.race([
    p,
    new Promise<Settled>((resolve) =>
      setTimeout(() => resolve({ ok: false, code: "TEST_TIMEOUT", message: why }), ms),
    ),
  ]);

const settle = (p: Promise<{ rows: unknown[] }>): Promise<Settled> =>
  p.then(
    (r) => ({ ok: true as const, rows: r.rows as Array<Record<string, unknown>> }),
    (e: { code?: string; message?: string }) => ({
      ok: false as const,
      code: e.code ?? "?",
      message: e.message ?? String(e),
    }),
  );

const captureCount = async (blockId: string): Promise<number> => {
  const r = await adminQuery(
    `select count(*)::int as c from public.treatment_setup_captures
      where session_block_id = $1`,
    [blockId],
  );
  return r.rows[0].c as number;
};

async function scene(label: string, version: number) {
  const studio = await seedStudio(label);
  const { sessionId, blockId } = await seedSession(studio);
  await publish(version);
  const machineId = await register(studio, version);
  return { studio, sessionId, blockId, machineId };
}

afterAll(async () => {
  await closePool();
});

const ANOTHER_VISIT = randomUUID();

describe("0223 · publication is DEPLOYMENT authority, never a tenant's", () => {
  it("POSITIVE CONTROL: deployment authority can publish, and a unit then registers", async () => {
    const studio = await seedStudio("auth-pos");
    expect(await publish(1)).toBe(3);
    const id = await register(studio, 1);
    expect(id).toBeTruthy();
  });

  it("a studio OWNER cannot publish a contract", async () => {
    const studio = await seedStudio("auth-owner");
    await expect(
      asUser(studio.userId, (q) =>
        q(`select public.sync_machine_profile_contract($1,$2,$3,$4,$5,$6::jsonb)`, [
          PROFILE,
          9001,
          "galvanic",
          4,
          null,
          JSON.stringify([
            { field_key: "current", native_unit: "mA", decimals: 3, quantity: "current", optional: true },
          ]),
        ]),
      ),
    ).rejects.toThrow(/permission denied/i);
  });

  it("a PRACTITIONER cannot publish a contract either", async () => {
    const studio = await seedStudio("auth-prac");
    const member = await seedMember(studio, "prac");
    await expect(
      asUser(member.userId, (q) =>
        q(`select public.sync_machine_profile_contract($1,$2,$3,$4,$5,$6::jsonb)`, [
          PROFILE,
          9002,
          "galvanic",
          4,
          null,
          JSON.stringify([
            { field_key: "current", native_unit: "mA", decimals: 3, quantity: "current", optional: true },
          ]),
        ]),
      ),
    ).rejects.toThrow(/permission denied/i);
  });

  it("ANOTHER studio's owner cannot alter a contract this studio records against", async () => {
    const a = await seedStudio("auth-a");
    const b = await seedStudio("auth-b");
    await publish(2);
    await register(a, 2);

    await expect(
      asUser(b.userId, (q) =>
        q(`select public.sync_machine_profile_contract($1,$2,$3,$4,$5,$6::jsonb)`, [
          PROFILE,
          2,
          "galvanic",
          99,
          null,
          JSON.stringify([
            { field_key: "current", native_unit: "mA", decimals: 3, quantity: "current", optional: true },
          ]),
        ]),
      ),
    ).rejects.toThrow(/permission denied/i);

    const r = await adminQuery(
      `select native_unit, decimals from public.machine_profile_field_contract
        where machine_profile_id = $1 and machine_profile_version = 2
          and field_key = 'current'`,
      [PROFILE],
    );
    expect(r.rows[0].native_unit).toBe("µA");
    expect(r.rows[0].decimals).toBe(0);
  });

  it("neither role published anything, even as a side effect", async () => {
    const r = await adminQuery(
      `select count(*)::int as n from public.machine_profile_mode_contract
        where machine_profile_version in (9001, 9002)`,
    );
    expect(r.rows[0].n).toBe(0);
  });
});

describe("0223 · a published version is IMMUTABLE", () => {
  it("identical re-publication is an idempotent no-op", async () => {
    await publish(10);
    expect(await publish(10)).toBe(0);
  });

  it("the SAME fields with OPTIONALITY flipped are refused", async () => {
    await publish(150);
    await expect(
      publish(150, {
        fields: [
          { field_key: "current", native_unit: "µA", decimals: 0, quantity: "current" },
          { field_key: "duration", native_unit: "s", decimals: 1, quantity: "duration", optional: true },
          { field_key: "reps", native_unit: "count", decimals: 0, quantity: "count", optional: true },
        ],
      }),
    ).rejects.toThrow(/already published with different fields/i);
  });

  it("CONTROL: an identical republish is still the idempotent no-op", async () => {
    await publish(151);
    await expect(publish(151)).resolves.toBeGreaterThanOrEqual(0);
  });

  it("different FIELDS for a published version are refused", async () => {
    await publish(11);
    await expect(
      publish(11, {
        fields: [
          { field_key: "current", native_unit: "mA", decimals: 3, quantity: "current", optional: true },
        ],
      }),
    ).rejects.toThrow(/already published with different fields/i);
  });

  it("different MODE FACTS for a published version are refused", async () => {
    await publish(12, { channelsMax: 4 });
    await expect(publish(12, { channelsMax: 8 })).rejects.toThrow(
      /already published with different mode facts/i,
    );
  });

  it("a SHRINKING re-publication is refused, not silently accepted as identical", async () => {
    await publish(13);
    await expect(
      publish(13, {
        fields: [
          { field_key: "current", native_unit: "µA", decimals: 0, quantity: "current", optional: true },
        ],
      }),
    ).rejects.toThrow(/already published with different fields/i);
  });

  it("a NEW version is how a contract is corrected", async () => {
    await publish(14);
    expect(
      await publish(15, {
        fields: [
          { field_key: "current", native_unit: "mA", decimals: 3, quantity: "current", optional: true },
        ],
      }),
    ).toBe(1);
    const r = await adminQuery(
      `select native_unit from public.machine_profile_field_contract
        where machine_profile_id=$1 and machine_profile_version=14 and field_key='current'`,
      [PROFILE],
    );
    expect(r.rows[0].native_unit).toBe("µA");
  });
});

describe("0223 · the command refuses FORGED readings, not just bad UI input", () => {
  let studio: SeededStudio;
  let blockId: string;
  let machineId: string;

  const setup = async () => {
    if (studio) return;
    studio = await seedStudio("forge");
    blockId = (await seedSession(studio)).blockId;
    await publish(20);
    machineId = await register(studio, 20);
  };

  it("POSITIVE CONTROL: a valid capture succeeds", async () => {
    await setup();
    const r = await recordAs(studio.userId, blockId, machineId, "pos", [
      ok("current", "120"),
      ok("duration", "300.5"),
      ok("reps", "3"),
    ]);
    expect(Number(r.rows[0].n)).toBe(3);
  });

  it.each([
    ["an invented field", [{ field_key: "nope", value: "1", observation_source: "practitioner-entered" }], /has no field "nope"/i],
    ["a negative current", [ok("current", "-5")], /is a current and cannot be negative/i],
    ["a fractional count", [ok("reps", "2.5")], /is a count and must be a whole number/i],
    ["a NaN value", [ok("current", "NaN")], /not a number/i],
    ["precision beyond the machine", [ok("current", "1.25")], /decimal places; this machine displays/i],
    ["an unrecognised observation source", [{ field_key: "current", value: "5", observation_source: "telepathy" }], /not a recognised way of observing/i],
    ["both a value AND an absence", [{ field_key: "current", value: "5", absence_reason: "not-recorded", observation_source: "practitioner-entered" }], /^Field "current" needs exactly one number, text or reasoned absence\.$/],
    ["neither a value nor an absence", [{ field_key: "current", observation_source: "practitioner-entered" }], /^Field "current" needs exactly one number, text or reasoned absence\.$/],
  ])("refuses %s", async (_label, readings, pattern) => {
    await setup();
    const attempt = recordAs(studio.userId, blockId, machineId, "forge", readings as Reading[]);
    await expect(attempt).rejects.toThrow(pattern as RegExp);
    if (_label === "both a value AND an absence" || _label === "neither a value nor an absence") {
      await expect(attempt).rejects.toMatchObject({ code: "23514" });
    }
  });

  it("refuses a channel the model does not have", async () => {
    await setup();
    await expect(
      recordAs(studio.userId, blockId, machineId, "ch", [ok("current", "5")], [9]),
    ).rejects.toThrow(/not a channel of this machine \(it has 4\)/i);
  });

  it("refuses a channel named twice", async () => {
    await setup();
    await expect(
      recordAs(studio.userId, blockId, machineId, "ch2", [ok("current", "5")], [1, 1]),
    ).rejects.toThrow(/named more than once/i);
  });

  it("refuses a channel at all when the model offers none", async () => {
    const s = await seedStudio("forge-nochan");
    const b = (await seedSession(s)).blockId;
    await publish(21, { channelsMax: null });
    const m = await register(s, 21);
    await expect(
      recordAs(s.userId, b, m, "g", [ok("current", "5")], [1]),
    ).rejects.toThrow(/does not offer per-channel settings/i);
  });

  it("refuses a mode whose required option is not fitted to THIS unit", async () => {
    const s = await seedStudio("forge-opt");
    const b = (await seedSession(s)).blockId;
    await publish(22, { requiresOption: "needs-widget" });
    const without = await register(s, 22, []);
    await expect(recordAs(s.userId, b, without, "g", [ok("current", "5")])).rejects.toThrow(
      /does not have the needs-widget option fitted/i,
    );
    const with_ = await register(s, 22, ["needs-widget"]);
    const r = await recordAs(s.userId, b, with_, "g2", [ok("current", "5")]);
    expect(Number(r.rows[0].n)).toBe(1);
  });

  it("FAILS CLOSED for a profile version with no published contract", async () => {
    const s = await seedStudio("forge-nocontract");
    const b = (await seedSession(s)).blockId;
    await publish(23);
    const m = await register(s, 23);
    await adminQuery(
      `update public.studio_machines set machine_profile_version = 999 where id = $1`,
      [m],
    );
    await expect(recordAs(s.userId, b, m, "g", [ok("current", "5")])).rejects.toThrow(
      /No field contract is published/i,
    );
  });

  it("DERIVES unit and precision, discarding what the caller claims", async () => {
    const s = await seedStudio("forge-derive");
    const b = (await seedSession(s)).blockId;
    await publish(24);
    const m = await register(s, 24);
    await recordAs(s.userId, b, m, "g", [
      {
        field_key: "current",
        value: "80",
        native_unit: "MILLIAMPS",
        decimals: 6,
        observation_source: "practitioner-entered",
      },
    ]);
    const r = await adminQuery(
      `select native_unit, decimals from public.treatment_setup_readings
        where session_block_id = $1 and field_key = 'current'`,
      [b],
    );
    expect(r.rows[0].native_unit).toBe("µA");
    expect(r.rows[0].decimals).toBe(0);
  });
});

describe("0223 · RETIREMENT of a parent session, not just a block", () => {
  it("REFUSES a capture against a block whose SESSION is retired", async () => {
    const studio = await seedStudio("retire-write");
    const { sessionId, blockId } = await seedSession(studio);
    await publish(60);
    const machineId = await register(studio, 60);

    const before = await recordAs(studio.userId, blockId, machineId, "g", [
      ok("current", "100"),
    ]);
    expect(Number(before.rows[0].n)).toBe(1);

    await adminQuery(`update public.sessions set deleted_at = now() where id = $1`, [
      sessionId,
    ]);
    const stillLive = await adminQuery(
      `select deleted_at is null as live from public.session_blocks where id = $1`,
      [blockId],
    );
    expect(
      stillLive.rows[0].live,
      "the block must still look live, or this test proves nothing",
    ).toBe(true);

    await expect(
      recordAs(studio.userId, blockId, machineId, "g", [ok("current", "150")]),
    ).rejects.toThrow(/Unknown treatment block/i);
  });

  it("does NOT offer a retired SESSION's capture as guidance", async () => {
    const studio = await seedStudio("retire-guide");
    await publish(61);
    const machineId = await register(studio, 61);

    const kept = await seedSession(studio);
    await recordAs(studio.userId, kept.blockId, machineId, "g", [ok("current", "60")]);

    const removed = await seedSession(studio);
    await recordAs(studio.userId, removed.blockId, machineId, "g", [
      ok("current", "999"),
    ]);
    await adminQuery(`update public.sessions set deleted_at = now() where id = $1`, [
      removed.sessionId,
    ]);

    const guide = await asUser(studio.userId, (q) =>
      q(`select public.latest_setup_for_client($1,$2,$3) as r`, [
        studio.studioId,
        studio.clientId,
        ANOTHER_VISIT,
      ]),
    );
    const rows = (guide.rows[0].r ?? []) as Array<{ value_numeric: string }>;
    expect(
      rows.map((r) => r.value_numeric),
      "a retired session's capture was offered as guidance",
    ).toEqual(["60"]);

    const kept2 = await adminQuery(
      `select count(*)::int as n from public.treatment_setup_readings
        where session_block_id = $1`,
      [removed.blockId],
    );
    expect(kept2.rows[0].n).toBe(1);
  });

  it("does NOT include a retired SESSION's captures in history", async () => {
    const studio = await seedStudio("retire-hist");
    const { sessionId, blockId } = await seedSession(studio);
    await publish(62);
    const machineId = await register(studio, 62);
    await recordAs(studio.userId, blockId, machineId, "g", [ok("current", "100")]);

    const before = await asUser(studio.userId, (q) =>
      q(`select public.setup_capture_history_for_block($1) as r`, [blockId]),
    );
    expect((before.rows[0].r ?? []).length).toBe(1);

    await adminQuery(`update public.sessions set deleted_at = now() where id = $1`, [
      sessionId,
    ]);
    const after = await asUser(studio.userId, (q) =>
      q(`select public.setup_capture_history_for_block($1) as r`, [blockId]),
    );
    expect(after.rows[0].r).toEqual([]);
  });
});

describe("0223 · an EMPTY capture cannot erase prior guidance", () => {
  it("refuses an empty readings array instead of allocating a blank capture", async () => {
    const studio = await seedStudio("empty-cap");
    const { blockId } = await seedSession(studio);
    await publish(70);
    const machineId = await register(studio, 70);
    await recordAs(studio.userId, blockId, machineId, "g", [ok("current", "120")]);

    await expect(
      recordAs(studio.userId, blockId, machineId, "g", []),
    ).rejects.toThrow(/At least one reading is required/i);

    const blanks = await adminQuery(
      `select count(*)::int as n from public.treatment_setup_captures c
        where c.session_block_id = $1
          and not exists (select 1 from public.treatment_setup_readings r
                           where r.capture_id = c.id)`,
      [blockId],
    );
    expect(blanks.rows[0].n).toBe(0);

    const guide = await asUser(studio.userId, (q) =>
      q(`select public.latest_setup_for_client($1,$2,$3) as r`, [
        studio.studioId,
        studio.clientId,
        ANOTHER_VISIT,
      ]),
    );
    const rows = (guide.rows[0].r ?? []) as Array<{ value_numeric: string }>;
    expect(rows.map((r) => r.value_numeric)).toEqual(["120"]);
  });
});

describe("0223 · registration refuses an unpublished version ITSELF", () => {
  it("the RPC refuses, not only the server action", async () => {
    const studio = await seedStudio("reg-nocontract");
    await expect(
      asUser(studio.userId, (q) =>
        q(`select public.register_studio_machine($1,$2,$3,$4,$5)`, [
          studio.studioId,
          PROFILE,
          8888, // never published
          "Unpublishable",
          [],
        ]),
      ),
    ).rejects.toThrow(/No field contract is published/i);

    const rows = await adminQuery(
      `select count(*)::int as n from public.studio_machines
        where studio_id = $1 and machine_profile_version = 8888`,
      [studio.studioId],
    );
    expect(rows.rows[0].n).toBe(0);
  });

  it("POSITIVE CONTROL: it registers once the contract is published", async () => {
    const studio = await seedStudio("reg-withcontract");
    await publish(80);
    const id = await register(studio, 80);
    expect(id).toBeTruthy();
  });
});

describe("0223 · republish compares field IDENTITIES, not counts", () => {
  it("a DUPLICATE element cannot hide an omitted field", async () => {
    await publish(90, {
      fields: [
        { field_key: "current", native_unit: "µA", decimals: 0, quantity: "current", optional: true },
        { field_key: "duration", native_unit: "s", decimals: 1, quantity: "duration", optional: true },
      ],
    });
    await expect(
      publish(90, {
        fields: [
          { field_key: "current", native_unit: "µA", decimals: 0, quantity: "current", optional: true },
          { field_key: "current", native_unit: "µA", decimals: 0, quantity: "current", optional: true },
        ],
      }),
    ).rejects.toThrow(/listed more than once/i);

    const rows = await adminQuery(
      `select field_key from public.machine_profile_field_contract
        where machine_profile_id = $1 and machine_profile_version = 90
        order by field_key`,
      [PROFILE],
    );
    expect(rows.rows.map((r: { field_key: string }) => r.field_key)).toEqual([
      "current",
      "duration",
    ]);
  });

  it("a duplicate is refused even on a FIRST publication", async () => {
    await expect(
      publish(91, {
        fields: [
          { field_key: "current", native_unit: "µA", decimals: 0, quantity: "current", optional: true },
          { field_key: "current", native_unit: "mA", decimals: 3, quantity: "current", optional: true },
        ],
      }),
    ).rejects.toThrow(/listed more than once/i);
    const rows = await adminQuery(
      `select count(*)::int as n from public.machine_profile_mode_contract
        where machine_profile_version = 91`,
    );
    expect(rows.rows[0].n).toBe(0);
  });

  it("an ADDED field is still refused, and the set check is symmetric", async () => {
    await publish(92, {
      fields: [
        { field_key: "current", native_unit: "µA", decimals: 0, quantity: "current", optional: true },
      ],
    });
    await expect(
      publish(92, {
        fields: [
          { field_key: "current", native_unit: "µA", decimals: 0, quantity: "current", optional: true },
          { field_key: "duration", native_unit: "s", decimals: 1, quantity: "duration", optional: true },
        ],
      }),
    ).rejects.toThrow(/already published with different fields/i);
  });
});

describe("0223 · concurrent captures stay DISTINCT and COHERENT", () => {
  it("four simultaneous REVISIONS get consecutive numbers and never interleave", async () => {
    const studio = await seedStudio("race");
    const { blockId } = await seedSession(studio);
    await publish(30);
    const machineId = await register(studio, 30);

    await recordAs(studio.userId, blockId, machineId, "seed", [
      ok("current", "5"),
      ok("duration", "1.0"),
    ]);
    const issued = await adminQuery(
      `select btrim(group_key) as k from public.treatment_setup_captures
        where session_block_id = $1`,
      [blockId],
    );
    expect(
      issued.rows,
      "the group was not created, so there is nothing to revise",
    ).toHaveLength(1);
    const groupKey = issued.rows[0].k as string;

    await Promise.all(
      ["10", "20", "30", "40"].map((v) =>
        recordAs(studio.userId, blockId, machineId, groupKey, [
          ok("current", v),
          ok("duration", "1.0"),
        ]),
      ),
    );

    const caps = await adminQuery(
      `select c.revision,
              (select count(*)::int from public.treatment_setup_readings r
                where r.capture_id = c.id) as fields,
              (select count(distinct r.revision)::int from public.treatment_setup_readings r
                where r.capture_id = c.id) as revisions
         from public.treatment_setup_captures c
        where c.session_block_id = $1 and btrim(c.group_key) = $2
        order by c.revision`,
      [blockId, groupKey],
    );

    expect(caps.rows.map((r: { revision: number }) => r.revision)).toEqual([
      1, 2, 3, 4, 5,
    ]);
    for (const row of caps.rows as Array<{ fields: number; revisions: number }>) {
      expect(row.fields).toBe(2);
      expect(row.revisions).toBe(1);
    }

    const vals = await adminQuery(
      `select r.capture_id, r.value_numeric::text as v
         from public.treatment_setup_readings r
         join public.treatment_setup_captures c on c.id = r.capture_id
        where c.session_block_id = $1 and r.field_key = 'current'
        order by v`,
      [blockId],
    );
    expect(vals.rows.map((r: { v: string }) => r.v)).toEqual([
      "10",
      "20",
      "30",
      "40",
      "5",
    ]);
  });
});

describe("0223 · a reading cannot be an ORPHAN or disagree with its capture", () => {
  let studio: SeededStudio;
  let blockId: string;
  let captureId: string;
  let machineId: string;

  const setup = async () => {
    if (studio) return;
    studio = await seedStudio("orphan");
    blockId = (await seedSession(studio)).blockId;
    await publish(100);
    machineId = await register(studio, 100);
    await recordAs(studio.userId, blockId, machineId, "g", [ok("current", "100")]);
    const r = await adminQuery(
      `select id from public.treatment_setup_captures where session_block_id = $1`,
      [blockId],
    );
    captureId = r.rows[0].id;
  };

  it("refuses a reading with NO capture", async () => {
    await setup();
    await expect(
      adminQuery(
        `insert into public.treatment_setup_readings
           (studio_id, session_block_id, machine_profile_id, machine_profile_version,
            mode_key, group_key, field_key, value_numeric, native_unit, decimals,
            observation_source, revision)
         values ($1, $2, 'x', 1, 'galvanic', 'g', 'current', 999, 'µA', 0,
                 'practitioner-entered', 1)`,
        [studio.studioId, blockId],
      ),
    ).rejects.toThrow(/null value in column "capture_id"|not-null/i);
  });

  it("refuses a reading whose BLOCK disagrees with its capture", async () => {
    await setup();
    const other = await seedSession(studio);
    await expect(
      adminQuery(
        `insert into public.treatment_setup_readings
           (capture_id, studio_id, session_block_id, machine_profile_id,
            machine_profile_version, mode_key, group_key, field_key,
            value_numeric, native_unit, decimals, observation_source, revision,
            studio_machine_id)
         values ($1, $2, $3, 'x', 1, 'galvanic', 'g', 'duration', 1, 's', 1,
                 'practitioner-entered', 1, $4)`,
        [captureId, studio.studioId, other.blockId, machineId],
      ),
    ).rejects.toThrow(/treatment_setup_readings_capture_fk|foreign key/i);
  });

  it("refuses a reading whose REVISION disagrees with its capture", async () => {
    await setup();
    await expect(
      adminQuery(
        `insert into public.treatment_setup_readings
           (capture_id, studio_id, session_block_id, machine_profile_id,
            machine_profile_version, mode_key, group_key, field_key,
            value_numeric, native_unit, decimals, observation_source, revision,
            studio_machine_id)
         values ($1, $2, $3, 'x', 1, 'galvanic', 'g', 'duration',
                 1, 's', 1, 'practitioner-entered', 7, $4)`,
        [captureId, studio.studioId, blockId, machineId],
      ),
    ).rejects.toThrow(/treatment_setup_readings_capture_fk|foreign key/i);
  });

  it("refuses a reading whose STUDIO disagrees with its capture", async () => {
    await setup();
    const elsewhere = await seedStudio("orphan-other");
    await expect(
      adminQuery(
        `insert into public.treatment_setup_readings
           (capture_id, studio_id, session_block_id, machine_profile_id,
            machine_profile_version, mode_key, group_key, field_key,
            value_numeric, native_unit, decimals, observation_source, revision,
            studio_machine_id)
         values ($1, $2, $3, 'x', 1, 'galvanic', 'g', 'duration',
                 1, 's', 1, 'practitioner-entered', 1, $4)`,
        [captureId, elsewhere.studioId, blockId, machineId],
      ),
    ).rejects.toThrow(/treatment_setup_readings_capture_fk|foreign key/i);
  });

  it("POSITIVE CONTROL: a reading that AGREES with its capture is accepted", async () => {
    await setup();
    await adminQuery(
      `insert into public.treatment_setup_readings
         (capture_id, studio_id, session_block_id, machine_profile_id,
          machine_profile_version, mode_key, group_key, channels, field_key,
          value_numeric, native_unit, decimals, observation_source, revision,
          studio_machine_id)
       select c.id, c.studio_id, c.session_block_id, c.machine_profile_id,
              c.machine_profile_version, c.mode_key, c.group_key, c.channels,
              'duration', 1, 's', 1, 'practitioner-entered', c.revision,
              c.studio_machine_id
         from public.treatment_setup_captures c where c.id = $1`,
      [captureId],
    );
    const rows = await adminQuery(
      `select count(*)::int as n from public.treatment_setup_readings
        where capture_id = $1`,
      [captureId],
    );
    expect(rows.rows[0].n).toBe(2);
  });

  it("refuses a reading whose MACHINE IDENTITY disagrees with its capture", async () => {
    await setup();
    await expect(
      adminQuery(
        `insert into public.treatment_setup_readings
           (capture_id, studio_id, session_block_id, machine_profile_id,
            machine_profile_version, mode_key, group_key, channels, field_key,
            value_numeric, native_unit, decimals, observation_source, revision,
            studio_machine_id)
         select c.id, c.studio_id, c.session_block_id,
                'a-different-machine',  -- the only change
                c.machine_profile_version, c.mode_key, c.group_key, c.channels,
                'reps', 1, 'count', 0, 'practitioner-entered', c.revision,
                c.studio_machine_id
           from public.treatment_setup_captures c where c.id = $1`,
        [captureId],
      ),
    ).rejects.toThrow(/treatment_setup_readings_capture_fk|foreign key/i);
  });

  it("refuses a reading whose MODE disagrees with its capture", async () => {
    await setup();
    await expect(
      adminQuery(
        `insert into public.treatment_setup_readings
           (capture_id, studio_id, session_block_id, machine_profile_id,
            machine_profile_version, mode_key, group_key, channels, field_key,
            value_numeric, native_unit, decimals, observation_source, revision,
            studio_machine_id)
         select c.id, c.studio_id, c.session_block_id, c.machine_profile_id,
                c.machine_profile_version,
                'a-different-mode',     -- the only change
                c.group_key, c.channels,
                'reps', 1, 'count', 0, 'practitioner-entered', c.revision,
                c.studio_machine_id
           from public.treatment_setup_captures c where c.id = $1`,
        [captureId],
      ),
    ).rejects.toThrow(/treatment_setup_readings_capture_fk|foreign key/i);
  });

  it("no orphan exists anywhere after this suite", async () => {
    const rows = await adminQuery(
      `select count(*)::int as n from public.treatment_setup_readings
        where capture_id is null`,
    );
    expect(rows.rows[0].n).toBe(0);
  });
});

describe("0223 · retrieval returns ONE coherent capture, never a composite", () => {
  it("a later capture on a DIFFERENT machine and version does not mix with an earlier one", async () => {
    const studio = await seedStudio("coherent");
    const { blockId } = await seedSession(studio);
    await publish(40);
    const first = await register(studio, 40);
    await recordAs(studio.userId, blockId, first, "g", [
      ok("current", "111"),
      ok("duration", "9.9"),
    ]);

    await publish(41, {
      fields: [
        { field_key: "current", native_unit: "µA", decimals: 0, quantity: "current", optional: true },
      ],
    });
    const second = await register(studio, 41);
    await recordAs(studio.userId, blockId, second, "g", [ok("current", "77")]);

    const guide = await asUser(studio.userId, (q) =>
      q(`select public.latest_setup_for_client($1,$2,$3) as r`, [
        studio.studioId,
        studio.clientId,
        ANOTHER_VISIT,
      ]),
    );
    const rows = (guide.rows[0].r ?? []) as Array<{
      capture_id: string;
      machine_profile_version: number;
      field_key: string;
      value_numeric: string;
    }>;

    expect(new Set(rows.map((r) => r.capture_id)).size).toBe(1);
    expect(new Set(rows.map((r) => r.machine_profile_version))).toEqual(new Set([41]));
    expect(rows.map((r) => `${r.field_key}=${r.value_numeric}`)).toEqual([
      "current=77",
    ]);

    expect(rows.some((r) => r.field_key === "duration")).toBe(false);

    const kept = await adminQuery(
      `select count(*)::int as n from public.treatment_setup_readings
        where session_block_id = $1 and field_key = 'duration'`,
      [blockId],
    );
    expect(kept.rows[0].n).toBe(1);
  });

  it("exposes the chronological history of a block, oldest first", async () => {
    const studio = await seedStudio("history");
    const { blockId } = await seedSession(studio);
    await publish(50);
    const machineId = await register(studio, 50);
    await recordAs(studio.userId, blockId, machineId, "first", [ok("current", "100")]);
    const issued = await adminQuery(
      `select btrim(group_key) as k from public.treatment_setup_captures
        where session_block_id = $1`,
      [blockId],
    );
    expect(issued.rows, "the first capture did not land").toHaveLength(1);
    await recordAs(
      studio.userId,
      blockId,
      machineId,
      issued.rows[0].k as string,
      [ok("current", "150")],
    );

    const out = await asUser(studio.userId, (q) =>
      q(`select public.setup_capture_history_for_block($1) as r`, [blockId]),
    );
    const hist = (out.rows[0].r ?? []) as Array<{
      revision: number;
      field_count: number;
    }>;
    expect(hist.map((h) => h.revision)).toEqual([1, 2]);
    expect(hist.every((h) => h.field_count === 1)).toBe(true);
  });

  it("a NON-MEMBER gets neither guidance nor history", async () => {
    const target = await seedStudio("hist-target");
    const stranger = await seedStudio("hist-stranger");
    const { blockId } = await seedSession(target);
    await publish(51);
    const machineId = await register(target, 51);
    await recordAs(target.userId, blockId, machineId, "g", [ok("current", "100")]);

    const guide = await asUser(stranger.userId, (q) =>
      q(`select public.latest_setup_for_client($1,$2,$3) as r`, [
        target.studioId,
        target.clientId,
        ANOTHER_VISIT,
      ]),
    );
    expect(guide.rows[0].r).toEqual([]);

    const hist = await asUser(stranger.userId, (q) =>
      q(`select public.setup_capture_history_for_block($1) as r`, [blockId]),
    );
    expect(hist.rows[0].r).toEqual([]);
  });
});

describe("0223 - recording and RETIREMENT serialise, in both race orders", () => {
  it("RECORD first: the retirement PARKS on the capture's lock, and the capture stands", async () => {
    const { studio, sessionId, blockId, machineId } = await scene("race-rec-first", 110);
    const rec = await party(studio.userId);
    const ret = await party(studio.userId);
    try {
      const n = await recordOn(rec.c, blockId, machineId, "120", sessionId, studio.clientId);
      expect(Number(n.rows[0].n)).toBe(1);

      const retiring = settle(
        ret.c.query(`select public.soft_delete_session($1,$2,$3) as id`, [
          sessionId,
          studio.clientId,
          "race proof: retire while a capture is in flight",
        ]),
      );
      const wait = await expectBlockedOn(
        ret.pid,
        "the retirement must park on the recording transaction's session lock",
      );
      expect(wait).toMatch(/^Lock\//);

      await rec.c.query("commit");
      const retired = await retiring;
      expect(retired.ok, `the retirement must succeed once released`).toBe(true);
      expect(retired.ok && retired.rows[0]!.id).toBe(sessionId);
      await ret.c.query("commit");

      expect(await captureCount(blockId)).toBe(1);
      const after = await adminQuery(
        `select deleted_at is not null as gone from public.sessions where id = $1`,
        [sessionId],
      );
      expect(after.rows[0].gone).toBe(true);
    } finally {
      await rec.c.end();
      await ret.c.end();
    }
  });

  it("RETIRE first: the capture PARKS, then REFUSES once the retirement commits", async () => {
    const { studio, sessionId, blockId, machineId } = await scene("race-ret-first", 111);
    const ret = await party(studio.userId);
    const rec = await party(studio.userId);
    try {
      await ret.c.query(`select public.soft_delete_session($1,$2,$3)`, [
        sessionId,
        studio.clientId,
        "race proof: retire before a capture arrives",
      ]);

      const recording = settle(recordOn(rec.c, blockId, machineId, "130", sessionId, studio.clientId));
      const wait = await expectBlockedOn(
        rec.pid,
        "the capture must park acquiring the session lock the retirement holds",
      );
      expect(wait).toMatch(/^Lock\//);

      await ret.c.query("commit");

      const out = await recording;
      expect(out.ok).toBe(false);
      expect(!out.ok && out.message).toMatch(/Unknown treatment block/i);
      expect(!out.ok && out.code, "a refusal, never a deadlock abort").not.toBe("40P01");
      expect(await captureCount(blockId)).toBe(0);
      await rec.c.query("rollback");
    } finally {
      await ret.c.end();
      await rec.c.end();
    }
  });

  it("POSITIVE CONTROL: a retirement that ROLLS BACK does not refuse the capture", async () => {
    const { studio, sessionId, blockId, machineId } = await scene("race-rollback", 112);
    const ret = await party(studio.userId);
    const rec = await party(studio.userId);
    try {
      await ret.c.query(`select public.soft_delete_session($1,$2,$3)`, [
        sessionId,
        studio.clientId,
        "race proof: this retirement is abandoned",
      ]);
      const recording = settle(recordOn(rec.c, blockId, machineId, "140", sessionId, studio.clientId));
      await expectBlockedOn(rec.pid, "the capture must park on the held session lock");

      await ret.c.query("rollback");

      const n = await recording;
      expect(n.ok, `the capture must succeed: ${!n.ok && n.message}`).toBe(true);
      expect(n.ok && Number(n.rows[0]!.n)).toBe(1);
      await rec.c.query("commit");
      expect(await captureCount(blockId)).toBe(1);
    } finally {
      await ret.c.end();
      await rec.c.end();
    }
  });

  it("RETIRE THE BLOCK first: the same refusal, through the child's own liveness", async () => {
    const { studio, sessionId, blockId, machineId } = await scene("race-block-first", 113);
    const ret = await party(studio.userId);
    const rec = await party(studio.userId);
    try {
      await ret.c.query(`select public.soft_delete_session_block($1,$2,$3,$4)`, [
        sessionId,
        studio.clientId,
        blockId,
        "race proof: retire the area before a capture arrives",
      ]);
      const recording = settle(recordOn(rec.c, blockId, machineId, "150", sessionId, studio.clientId));
      const wait = await expectBlockedOn(
        rec.pid,
        "the capture must park acquiring the block lock the retirement holds",
      );
      expect(wait).toMatch(/^Lock\//);

      await ret.c.query("commit");
      const out = await recording;
      expect(out.ok).toBe(false);
      expect(!out.ok && out.message).toMatch(/Unknown treatment block/i);
      expect(!out.ok && out.code, "a refusal, never a deadlock abort").not.toBe("40P01");
      expect(await captureCount(blockId)).toBe(0);
      await rec.c.query("rollback");
    } finally {
      await ret.c.end();
      await rec.c.end();
    }
  });

  it("neither retirement command deadlocks a capture: the refusals are 40P01-free", async () => {
    for (const [label, retire, version] of [
      ["session", "soft_delete_session", 114],
      ["block", "soft_delete_session_block", 115],
    ] as const) {
      const { studio, sessionId, blockId, machineId } = await scene(
        `race-code-${label}`,
        version,
      );
      const ret = await party(studio.userId);
      const rec = await party(studio.userId);
      try {
        await ret.c.query(
          retire === "soft_delete_session"
            ? `select public.soft_delete_session($1,$2,$3)`
            : `select public.soft_delete_session_block($1,$2,$4,$3)`,
          retire === "soft_delete_session"
            ? [sessionId, studio.clientId, `code proof: ${label}`]
            : [sessionId, studio.clientId, `code proof: ${label}`, blockId],
        );
        const recording = settle(recordOn(rec.c, blockId, machineId, "160", sessionId, studio.clientId));
        await expectBlockedOn(rec.pid, `${label}: the capture must park on a lock`);
        await ret.c.query("commit");

        const out = await recording;
        expect(out.ok, `${label}: the capture must be refused`).toBe(false);
        expect(
          !out.ok && out.code,
          `${label}: a deadlock abort is not a refusal - ${!out.ok && out.message}`,
        ).not.toBe("40P01");
        expect(!out.ok && out.message).toMatch(/Unknown treatment block/i);
        await rec.c.query("rollback");
      } finally {
        await ret.c.end();
        await rec.c.end();
      }
    }
  });

  it("THE LOCK ORDER IS LOAD-BEARING: child-first deadlocks where parent-first does not", async () => {
    const CHILD_FIRST_VERSION = 116;
    const PARENT_FIRST_VERSION = 117;

    {
      const { studio, sessionId, blockId, machineId } = await scene(
        "race-order-child",
        CHILD_FIRST_VERSION,
      );
      const x = await party(studio.userId);
      const y = await party(studio.userId);
      try {
        await x.c.query(`select public.soft_delete_session_block($1,$2,$3,$4)`, [
          sessionId,
          studio.clientId,
          blockId,
          "order proof: child first",
        ]);
        const recording = settle(recordOn(y.c, blockId, machineId, "170", sessionId, studio.clientId));
        await expectBlockedOn(y.pid, "the capture must park on the child lock");
        const retiringParent = settle(
          x.c.query(`select public.soft_delete_session($1,$2,$3)`, [
            sessionId,
            studio.clientId,
            "order proof: child first, parent second",
          ]),
        );

        const settled = await Promise.all([
          bounded(
            recording,
            "the capture never settled: child-first formed no cycle, so it is still waiting for the child lock",
          ),
          bounded(
            retiringParent,
            "the parent retirement never settled: it is waiting for the parent lock the capture holds",
          ),
        ]);
        const codes = settled.map((r) => (r.ok ? "ok" : r.code));
        expect(
          codes.filter((c) => c === "40P01"),
          `child-first must deadlock, or this test proves nothing about the order. Saw ${JSON.stringify(codes)}`,
        ).toHaveLength(1);
      } finally {
        await x.c.query("rollback").catch(() => undefined);
        await y.c.query("rollback").catch(() => undefined);
        await x.c.end();
        await y.c.end();
      }
    }

    {
      const { studio, sessionId, blockId, machineId } = await scene(
        "race-order-parent",
        PARENT_FIRST_VERSION,
      );
      const x = await party(studio.userId);
      const y = await party(studio.userId);
      try {
        await x.c.query(`select public.soft_delete_session($1,$2,$3)`, [
          sessionId,
          studio.clientId,
          "order proof: parent first",
        ]);
        const recording = settle(recordOn(y.c, blockId, machineId, "180", sessionId, studio.clientId));
        await expectBlockedOn(y.pid, "the capture must park on the parent lock");
        const retiredBlock = await bounded(
          settle(
            x.c.query(`select public.soft_delete_session_block($1,$2,$3,$4) as id`, [
              sessionId,
              studio.clientId,
              blockId,
              "order proof: parent first, child second",
            ]),
          ),
          "the child retirement never completed: the capture is holding the child lock while waiting for the parent, which is exactly what locking parent-first prevents",
        );
        expect(
          retiredBlock.ok,
          retiredBlock.ok ? "" : retiredBlock.message,
        ).toBe(true);
        expect(retiredBlock.ok && retiredBlock.rows[0]!.id).toBe(blockId);
        await x.c.query("commit");

        const out = await bounded(
          recording,
          "the capture never settled after the retirement committed",
        );
        expect(out.ok).toBe(false);
        expect(
          !out.ok && out.code,
          `parent-first must NOT deadlock - ${!out.ok && out.message}`,
        ).not.toBe("40P01");
        expect(!out.ok && out.message).toMatch(/Unknown treatment block/i);
        await y.c.query("rollback");
      } finally {
        await x.c.end();
        await y.c.end();
      }
    }
  });
});

describe("0223 - the MACHINE serialises with its own retirement", () => {
  it("RETIRE the machine, then record: the capture PARKS, then REFUSES", async () => {
    const { studio, sessionId, blockId, machineId } = await scene(
      "race-machine-ret",
      118,
    );
    const ret = await party(studio.userId);
    const rec = await party(studio.userId);
    try {
      await ret.c.query(`select public.retire_studio_machine($1)`, [machineId]);

      const recording = settle(recordOn(rec.c, blockId, machineId, "190", sessionId, studio.clientId));
      const wait = await expectBlockedOn(
        rec.pid,
        "the capture must park acquiring the machine lock the retirement holds",
      );
      expect(wait).toMatch(/^Lock\//);

      await ret.c.query("commit");

      const out = await recording;
      expect(out.ok, "a capture against a retired unit must be refused").toBe(false);
      expect(!out.ok && out.message).toMatch(/out of service/i);
      expect(!out.ok && out.code, "a refusal, never a deadlock abort").not.toBe("40P01");
      expect(await captureCount(blockId)).toBe(0);
      await rec.c.query("rollback");
    } finally {
      await ret.c.end();
      await rec.c.end();
    }
  });

  it("POSITIVE CONTROL: a retirement that ROLLS BACK does not refuse the capture", async () => {
    const { studio, sessionId, blockId, machineId } = await scene(
      "race-machine-roll",
      119,
    );
    const ret = await party(studio.userId);
    const rec = await party(studio.userId);
    try {
      await ret.c.query(`select public.retire_studio_machine($1)`, [machineId]);
      const recording = settle(recordOn(rec.c, blockId, machineId, "200", sessionId, studio.clientId));
      await expectBlockedOn(rec.pid, "the capture must park on the machine lock");
      await ret.c.query("rollback");
      const out = await recording;
      expect(out.ok, `the capture must succeed: ${!out.ok && out.message}`).toBe(true);
      await rec.c.query("commit");
      expect(await captureCount(blockId)).toBe(1);
    } finally {
      await ret.c.end();
      await rec.c.end();
    }
  });

  it("RETIRE, then REMEMBER: the retirement's cleanup is not undone", async () => {
    const { studio, machineId } = await scene("race-default-ret", 120);

    await asUser(studio.userId, (q) =>
      q(`select public.set_own_default_machine($1,$2,null)`, [
        studio.studioId,
        machineId,
      ]),
    );
    const before = await adminQuery(
      `select default_machine_id from public.practitioners where id = $1`,
      [studio.practitionerId],
    );
    expect(before.rows[0].default_machine_id, "the default must be set first").toBe(
      machineId,
    );

    const ret = await party(studio.userId);
    const set = await party(studio.userId);
    try {
      await ret.c.query(`select public.retire_studio_machine($1)`, [machineId]);

      const remembering = settle(
        set.c.query(`select public.set_own_default_machine($1,$2,null) as id`, [
          studio.studioId,
          machineId,
        ]),
      );
      const wait = await expectBlockedOn(
        set.pid,
        "remembering must park acquiring the machine lock the retirement holds",
      );
      expect(wait).toMatch(/^Lock\//);

      await ret.c.query("commit");

      const out = await remembering;
      expect(out.ok, "remembering a retired machine must be refused").toBe(false);
      expect(!out.ok && out.message).toMatch(/out of service/i);
      expect(!out.ok && out.code).not.toBe("40P01");
      await set.c.query("rollback");

      const after = await adminQuery(
        `select default_machine_id from public.practitioners where id = $1`,
        [studio.practitionerId],
      );
      expect(
        after.rows[0].default_machine_id,
        "the retirement cleared this default; nothing may write it back",
      ).toBeNull();
    } finally {
      await ret.c.end();
      await set.c.end();
    }
  });

  it("REMEMBER, then retire: the retirement PARKS, then clears what was just set", async () => {
    const { studio, machineId } = await scene("race-default-order", 121);
    const set = await party(studio.userId);
    const ret = await party(studio.userId);
    try {
      const stored = await set.c.query(
        `select public.set_own_default_machine($1,$2,null) as id`,
        [studio.studioId, machineId],
      );
      expect(stored.rows[0].id).toBe(studio.practitionerId);

      const retiring = settle(
        ret.c.query(`select public.retire_studio_machine($1) as ok`, [machineId]),
      );
      const wait = await expectBlockedOn(
        ret.pid,
        "the retirement must park on the machine lock the remember holds",
      );
      expect(wait).toMatch(/^Lock\//);

      await set.c.query("commit");

      const out = await bounded(retiring, "the retirement never settled");
      expect(out.ok, `the retirement must succeed: ${!out.ok && out.message}`).toBe(true);
      if (!out.ok) expect(out.code).not.toBe("40P01");
      await ret.c.query("commit");

      const after = await adminQuery(
        `select p.default_machine_id, m.retired_at is not null as retired
           from public.practitioners p
           join public.studio_machines m on m.id = $2
          where p.id = $1`,
        [studio.practitionerId, machineId],
      );
      expect(after.rows[0].default_machine_id).toBeNull();
      expect(after.rows[0].retired).toBe(true);
    } finally {
      await set.c.end();
      await ret.c.end();
    }
  });
});

describe("0223 - a reading's PHYSICAL MACHINE must agree with its capture", () => {
  let studio: SeededStudio;
  let blockId: string;
  let captureId: string;
  let machineA: string;
  let machineB: string;

  const setup = async () => {
    if (studio) return;
    studio = await seedStudio("machine-agree");
    blockId = (await seedSession(studio)).blockId;
    await publish(122);
    machineA = await register(studio, 122);
    machineB = await register(studio, 122);
    await recordAs(studio.userId, blockId, machineA, "g", [ok("current", "100")]);
    const r = await adminQuery(
      `select id from public.treatment_setup_captures where session_block_id = $1`,
      [blockId],
    );
    captureId = r.rows[0].id;
  };

  it("refuses a reading naming a DIFFERENT physical unit from its capture", async () => {
    await setup();
    await expect(
      adminQuery(
        `insert into public.treatment_setup_readings
           (capture_id, studio_id, session_block_id, machine_profile_id,
            machine_profile_version, mode_key, group_key, channels, field_key,
            value_numeric, native_unit, decimals, observation_source, revision,
            studio_machine_id)
         select c.id, c.studio_id, c.session_block_id, c.machine_profile_id,
                c.machine_profile_version, c.mode_key, c.group_key, c.channels,
                'duration', 1, 's', 1, 'practitioner-entered', c.revision,
                $2
           from public.treatment_setup_captures c where c.id = $1`,
        [captureId, machineB],
      ),
    ).rejects.toThrow(/capture_machine_fk|foreign key/i);
  });

  it("POSITIVE CONTROL: the SAME unit as its capture is accepted", async () => {
    await setup();
    await adminQuery(
      `insert into public.treatment_setup_readings
         (capture_id, studio_id, session_block_id, machine_profile_id,
          machine_profile_version, mode_key, group_key, channels, field_key,
          value_numeric, native_unit, decimals, observation_source, revision,
          studio_machine_id)
       select c.id, c.studio_id, c.session_block_id, c.machine_profile_id,
              c.machine_profile_version, c.mode_key, c.group_key, c.channels,
              'reps', 3, 'count', 0, 'practitioner-entered', c.revision,
              c.studio_machine_id
         from public.treatment_setup_captures c where c.id = $1`,
      [captureId],
    );
    const n = await adminQuery(
      `select count(*)::int as n from public.treatment_setup_readings
        where capture_id = $1 and field_key = 'reps'`,
      [captureId],
    );
    expect(n.rows[0].n).toBe(1);
  });

  it("refuses a reading with NO physical unit at all", async () => {
    await setup();
    await expect(
      adminQuery(
        `insert into public.treatment_setup_readings
           (capture_id, studio_id, session_block_id, machine_profile_id,
            machine_profile_version, mode_key, group_key, channels, field_key,
            value_numeric, native_unit, decimals, observation_source, revision,
            studio_machine_id)
         select c.id, c.studio_id, c.session_block_id, c.machine_profile_id,
                c.machine_profile_version, c.mode_key, c.group_key, c.channels,
                'duration', 1, 's', 1, 'practitioner-entered', c.revision,
                null
           from public.treatment_setup_captures c where c.id = $1`,
        [captureId],
      ),
    ).rejects.toThrow(/null value in column "studio_machine_id"|not-null/i);
  });

  it("A CITED UNIT CANNOT BE ERASED: the delete is refused, not silently broken", async () => {
    const own = await seedStudio("machine-delete");
    const b = (await seedSession(own)).blockId;
    await publish(123);
    const m = await register(own, 123);
    await recordAs(own.userId, b, m, "g", [ok("current", "77")]);

    const before = await adminQuery(
      `select count(*)::int as n from public.treatment_setup_readings
        where session_block_id = $1 and studio_machine_id = $2`,
      [b, m],
    );
    expect(before.rows[0].n, "the reading must name the unit first").toBe(1);

    await expect(
      adminQuery(`delete from public.studio_machines where id = $1`, [m]),
    ).rejects.toThrow(/violates foreign key|still referenced/i);

    const after = await adminQuery(
      `select r.studio_machine_id as m, r.value_numeric as v
         from public.treatment_setup_readings r where r.session_block_id = $1`,
      [b],
    );
    expect(after.rows).toHaveLength(1);
    expect(after.rows[0].m).toBe(m);
    expect(Number(after.rows[0].v)).toBe(77);
  });

  it("RETIREMENT is the supported path, and it still works", async () => {
    await setup();
    const r = await asUser(studio.userId, (q) =>
      q(`select public.retire_studio_machine($1) as ok`, [machineA]),
    );
    expect(r.rows[0].ok).toBe(true);
    const still = await adminQuery(
      `select count(*)::int as n from public.treatment_setup_readings
        where studio_machine_id = $1`,
      [machineA],
    );
    expect(still.rows[0].n, "retiring never touches the record").toBeGreaterThan(0);
  });

  it("POSITIVE CONTROL: an UNCITED unit can still be deleted", async () => {
    const own = await seedStudio("machine-mistake");
    await publish(124);
    const m = await register(own, 124);
    await adminQuery(`delete from public.studio_machines where id = $1`, [m]);
    const gone = await adminQuery(
      `select count(*)::int as n from public.studio_machines where id = $1`,
      [m],
    );
    expect(gone.rows[0].n).toBe(0);
  });
});

describe("0223 - retirement is idempotent under real concurrency", () => {
  it("the SECOND of two overlapping retirements returns false and changes nothing", async () => {
    const { studio, machineId } = await scene("retire-idem", 125);
    const first = await party(studio.userId);
    const second = await party(studio.userId);
    try {
      const won = await first.c.query(
        `select public.retire_studio_machine($1) as ok`,
        [machineId],
      );
      expect(won.rows[0].ok, "the first request must retire it").toBe(true);

      const racing = settle(
        second.c.query(`select public.retire_studio_machine($1) as ok`, [machineId]),
      );
      const wait = await expectBlockedOn(
        second.pid,
        "the second retirement must park on the first's row lock",
      );
      expect(wait).toMatch(/^Lock\//);

      await first.c.query("commit");
      const stamped = await adminQuery(
        `select retired_at from public.studio_machines where id = $1`,
        [machineId],
      );
      const instant = stamped.rows[0].retired_at;
      expect(instant, "the first request's instant must be recorded").not.toBeNull();

      const out = await bounded(racing, "the second retirement never settled");
      expect(out.ok, `it must complete, not error: ${!out.ok && out.message}`).toBe(true);
      expect(
        out.ok && out.rows[0]!.ok,
        "the second request did no work, so it must report false",
      ).toBe(false);
      await second.c.query("commit");

      const after = await adminQuery(
        `select retired_at from public.studio_machines where id = $1`,
        [machineId],
      );
      expect(
        after.rows[0].retired_at,
        "the recorded retirement instant must belong to the request that did it",
      ).toEqual(instant);
    } finally {
      await first.c.end();
      await second.c.end();
    }
  });

  it("POSITIVE CONTROL: a single retirement returns true, and a later one false", async () => {
    const { studio, machineId } = await scene("retire-seq", 126);
    const a = await asUser(studio.userId, (q) =>
      q(`select public.retire_studio_machine($1) as ok`, [machineId]),
    );
    expect(a.rows[0].ok).toBe(true);
    const b = await asUser(studio.userId, (q) =>
      q(`select public.retire_studio_machine($1) as ok`, [machineId]),
    );
    expect(b.rows[0].ok).toBe(false);
  });

  it("a second retirement does NOT re-run the default cleanup", async () => {
    const { studio, machineId } = await scene("retire-cleanup", 127);
    const replacement = await register(studio, 127);

    await asUser(studio.userId, (q) =>
      q(`select public.set_own_default_machine($1,$2,null)`, [
        studio.studioId,
        machineId,
      ]),
    );
    await asUser(studio.userId, (q) =>
      q(`select public.retire_studio_machine($1) as ok`, [machineId]),
    );
    await asUser(studio.userId, (q) =>
      q(`select public.set_own_default_machine($1,$2,null)`, [
        studio.studioId,
        replacement,
      ]),
    );
    const again = await asUser(studio.userId, (q) =>
      q(`select public.retire_studio_machine($1) as ok`, [machineId]),
    );
    expect(again.rows[0].ok).toBe(false);

    const after = await adminQuery(
      `select default_machine_id from public.practitioners where id = $1`,
      [studio.practitionerId],
    );
    expect(after.rows[0].default_machine_id).toBe(replacement);
  });
});

describe("0223 - two setting groups in one block stay distinct", () => {
  const recordGroup = (
    userId: string,
    blockId: string,
    machineId: string,
    group: string,
    channels: number[],
    value: string,
  ) =>
    routeFor(blockId).then((route) =>
      asUser(userId, (q) =>
        q(
          RECORD_GROUP_SQL,
          [
          blockId,
          machineId,
          "galvanic",
          group,
          channels,
          JSON.stringify([ok("current", value)]),
            route.sessionId,
            route.clientId,
          ],
        ),
      ),
    );

  it("records two groups with DIFFERENT channels and values, and reads both back", async () => {
    const { studio, blockId, machineId } = await scene("groups-two", 130);

    await recordGroup(studio.userId, blockId, machineId, "g1", [1, 2], "120");
    await recordGroup(studio.userId, blockId, machineId, "g2", [3, 4], "80");

    const rows = await adminQuery(
      `select c.group_key, c.channels, c.revision, r.value_numeric as v
         from public.treatment_setup_captures c
         join public.treatment_setup_readings r on r.capture_id = c.id
        where c.session_block_id = $1 and r.field_key = 'current'
        order by c.group_key`,
      [blockId],
    );
    expect(rows.rows).toHaveLength(2);

    const [g1, g2] = rows.rows as Array<{
      group_key: string;
      channels: number[];
      revision: number;
      v: string;
    }>;
    expect(g1!.group_key).toBe("g1");
    expect(g1!.channels, "g1 kept its own probes").toEqual([1, 2]);
    expect(Number(g1!.v), "and its own value").toBe(120);
    expect(g2!.group_key).toBe("g2");
    expect(g2!.channels, "g2 kept its own probes").toEqual([3, 4]);
    expect(Number(g2!.v), "and its own value").toBe(80);

    expect(g1!.revision).toBe(1);
    expect(g2!.revision).toBe(1);
  });

  it("appends a revision WITHIN one group without touching the other", async () => {
    const { studio, blockId, machineId } = await scene("groups-rev", 131);
    await recordGroup(studio.userId, blockId, machineId, "g1", [1], "120");
    await recordGroup(studio.userId, blockId, machineId, "g2", [2], "80");
    await recordGroup(studio.userId, blockId, machineId, "g1", [1], "135");

    const rows = await adminQuery(
      `select group_key, revision, channels
         from public.treatment_setup_captures
        where session_block_id = $1
        order by group_key, revision`,
      [blockId],
    );
    expect(
      rows.rows.map((r: { group_key: string; revision: number }) => [
        r.group_key,
        r.revision,
      ]),
    ).toEqual([
      ["g1", 1],
      ["g1", 2],
      ["g2", 1],
    ]);
  });

  it("the HISTORY read returns each group's exact recorded channels", async () => {
    const { studio, blockId, machineId } = await scene("groups-history", 132);
    await recordGroup(studio.userId, blockId, machineId, "g1", [1, 2], "120");
    await recordGroup(studio.userId, blockId, machineId, "g2", [4], "80");

    const hist = await asUser(studio.userId, (q) =>
      q(`select public.setup_capture_history_for_block($1) as r`, [blockId]),
    );
    const captures = hist.rows[0].r as Array<{
      group_key: string;
      channels: number[];
    }>;
    const byGroup = new Map(captures.map((c) => [c.group_key, c.channels]));
    expect(byGroup.get("g1")).toEqual([1, 2]);
    expect(byGroup.get("g2")).toEqual([4]);
  });

  it("an UNASSOCIATED group records no channels, and is not widened to all", async () => {
    const { studio, blockId, machineId } = await scene("groups-none", 133);
    await recordGroup(studio.userId, blockId, machineId, "g1", [], "120");

    const rows = await adminQuery(
      `select channels from public.treatment_setup_captures
        where session_block_id = $1`,
      [blockId],
    );
    expect(rows.rows[0].channels).toEqual([]);
  });
});

describe("0223 - invalid channel and group combinations are refused BY THE DATABASE", () => {
  const tryGroup = (
    userId: string,
    blockId: string,
    machineId: string,
    group: string,
    channels: number[],
  ) =>
    routeFor(blockId).then((route) =>
      asUser(userId, (q) =>
        q(
          RECORD_GROUP_SQL,
          [
          blockId,
          machineId,
          "galvanic",
          group,
          channels,
          JSON.stringify([ok("current", "120")]),
            route.sessionId,
            route.clientId,
          ],
        ),
      ),
    );

  it("refuses a channel above the published maximum", async () => {
    const { studio, blockId, machineId } = await scene("groups-bad-high", 134);
    await expect(
      tryGroup(studio.userId, blockId, machineId, "g1", [9]),
    ).rejects.toThrow(/channel/i);
  });

  it("refuses a channel named twice in one group", async () => {
    const { studio, blockId, machineId } = await scene("groups-bad-dup", 135);
    await expect(
      tryGroup(studio.userId, blockId, machineId, "g1", [2, 2]),
    ).rejects.toThrow(/channel/i);
  });

  it("refuses an EMPTY group key, which no stable identity can be", async () => {
    const { studio, blockId, machineId } = await scene("groups-bad-key", 136);
    await expect(
      tryGroup(studio.userId, blockId, machineId, "   ", [1]),
    ).rejects.toThrow(/name the existing settings group|and not both/i);
  });

  it("refuses ANOTHER TENANT's member recording into this block", async () => {
    const { blockId, machineId } = await scene("groups-tenant", 137);
    const stranger = await seedStudio("groups-stranger");
    await expect(
      tryGroup(stranger.userId, blockId, machineId, "g1", [1]),
    ).rejects.toThrow(/Unknown treatment block|not an active member/i);
  });

  it("POSITIVE CONTROL: the same call with valid channels succeeds", async () => {
    const { studio, blockId, machineId } = await scene("groups-good", 138);
    const out = await tryGroup(studio.userId, blockId, machineId, "g1", [1, 4]);
    expect(Number(out.rows[0].n)).toBe(1);
  });
});

describe("0223 - the latest setup includes every group, coherently", () => {
  const recordGroup = (
    userId: string,
    blockId: string,
    machineId: string,
    group: string,
    channels: number[],
    value: string,
  ) =>
    routeFor(blockId).then((route) =>
      asUser(userId, (q) =>
        q(
          RECORD_GROUP_SQL,
          [
          blockId,
          machineId,
          "galvanic",
          group,
          channels,
          JSON.stringify([ok("current", value)]),
            route.sessionId,
            route.clientId,
          ],
        ),
      ),
    );

  type Row = {
    group_key: string;
    channels: number[];
    revision: number;
    value_numeric: string;
    field_key: string;
  };

  const guidance = async (studio: SeededStudio): Promise<Row[]> => {
    const r = await asUser(studio.userId, (q) =>
      q(`select public.latest_setup_for_client($1,$2,$3) as g`, [
        studio.studioId,
        studio.clientId,
        ANOTHER_VISIT,
      ]),
    );
    return (r.rows[0].g as Row[]) ?? [];
  };

  it("returns BOTH groups, each with its own channels and value", () => {
    return (async () => {
      const { studio, blockId, machineId } = await scene("latest-two", 140);
      await recordGroup(studio.userId, blockId, machineId, "g1", [1, 2], "120");
      await recordGroup(studio.userId, blockId, machineId, "g2", [3, 4], "80");

      const rows = await guidance(studio);
      const byGroup = new Map(rows.map((r) => [r.group_key, r]));
      expect(
        [...byGroup.keys()].sort(),
        "a group recorded in this setup must not be hidden from guidance",
      ).toEqual(["g1", "g2"]);
      expect(byGroup.get("g1")!.channels).toEqual([1, 2]);
      expect(byGroup.get("g2")!.channels).toEqual([3, 4]);
      expect(Number(byGroup.get("g1")!.value_numeric)).toBe(120);
      expect(Number(byGroup.get("g2")!.value_numeric)).toBe(80);
    })();
  });

  it("returns each group's LATEST revision, never a superseded one", async () => {
    const { studio, blockId, machineId } = await scene("latest-rev", 141);
    await recordGroup(studio.userId, blockId, machineId, "g1", [1], "120");
    await recordGroup(studio.userId, blockId, machineId, "g2", [2], "80");
    await recordGroup(studio.userId, blockId, machineId, "g1", [1], "135");

    const rows = await guidance(studio);
    const byGroup = new Map(rows.map((r) => [r.group_key, r]));
    expect(byGroup.get("g1")!.revision, "g1's newer capture").toBe(2);
    expect(Number(byGroup.get("g1")!.value_numeric)).toBe(135);
    expect(byGroup.get("g2")!.revision, "g2 was not re-recorded").toBe(1);
    expect(Number(byGroup.get("g2")!.value_numeric)).toBe(80);
    expect(
      rows.map((r) => Number(r.value_numeric)).sort((a, b) => a - b),
      "120 was superseded by 135 and must not be offered back",
    ).toEqual([80, 135]);
  });

  it("does NOT mix an EARLIER setup's groups into the latest one", async () => {
    const studio = await seedStudio("latest-earlier");
    await publish(142);
    const machineId = await register(studio, 142);
    const first = await seedSession(studio);
    const second = await seedSession(studio);

    await recordGroup(studio.userId, first.blockId, machineId, "g1", [1], "100");
    await recordGroup(studio.userId, second.blockId, machineId, "g1", [2], "200");

    const rows = await guidance(studio);
    expect(rows, "one block's setup only").toHaveLength(1);
    expect(Number(rows[0]!.value_numeric), "the newer block's").toBe(200);
    expect(rows[0]!.channels).toEqual([2]);
  });

  it("does NOT mix groups recorded on a DIFFERENT machine", async () => {
    const studio = await seedStudio("latest-two-machines");
    const { blockId } = await seedSession(studio);
    await publish(143);
    const a = await register(studio, 143);
    const b = await register(studio, 143);

    await recordGroup(studio.userId, blockId, a, "g1", [1], "100");
    await recordGroup(studio.userId, blockId, b, "g2", [2], "200");

    const rows = await guidance(studio);
    expect(rows, "only the newest machine's setup").toHaveLength(1);
    expect(rows[0]!.group_key).toBe("g2");
    expect(Number(rows[0]!.value_numeric)).toBe(200);
  });

  it("a single-group setup is unchanged, which is the ordinary case", async () => {
    const { studio, blockId, machineId } = await scene("latest-one", 144);
    await recordGroup(studio.userId, blockId, machineId, "g1", [], "120");
    const rows = await guidance(studio);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.group_key).toBe("g1");
    expect(rows[0]!.channels).toEqual([]);
  });

  it("a retired SESSION is still excluded from guidance", async () => {
    const { studio, sessionId, blockId, machineId } = await scene("latest-retired", 145);
    await recordGroup(studio.userId, blockId, machineId, "g1", [1], "120");
    await recordGroup(studio.userId, blockId, machineId, "g2", [2], "80");
    expect(await guidance(studio), "present before retirement").toHaveLength(2);

    await adminQuery(`update public.sessions set deleted_at = now() where id = $1`, [
      sessionId,
    ]);
    expect(
      await guidance(studio),
      "a retired session's setup is not guidance, however many groups it had",
    ).toEqual([]);
  });
});
