import { Pool } from "pg";
import { afterAll, describe, expect, it } from "vitest";

import {
  adminQuery,
  asRole,
  asUser,
  closePool,
  resolveLocalDbUrl,
  routeFor,
  seedSession,
  seedStudio,
  type SeededStudio,
} from "./helpers/harness";

const PROFILE = "fixture:db-group-identity";
const VERSION = 1;

const pool = new Pool({ connectionString: resolveLocalDbUrl(), max: 6 });

afterAll(async () => {
  await pool.end();
  await closePool();
});

async function publishContract(): Promise<void> {
  await adminQuery(
    `select public.sync_machine_profile_contract($1,$2,$3,$4,$5,$6::jsonb)`,
    [
      PROFILE,
      VERSION,
      "galvanic",
      4,
      null,
      JSON.stringify([
        {
          field_key: "current",
          native_unit: "µA",
          decimals: 0,
          quantity: "current",
          optional: true,
        },
      ]),
    ],
  );
}

async function registerMachine(studio: SeededStudio): Promise<string> {
  await publishContract();
  return asUser(studio.userId, async (q) => {
    const r = await q(
      `select public.register_studio_machine($1,$2,$3,$4,$5) as id`,
      [studio.studioId, PROFILE, VERSION, "Room 1", []],
    );
    return r.rows[0].id as string;
  });
}

const reading = (value: string) => ({
  field_key: "current",
  value,
  observation_source: "practitioner-entered",
});

const asNew = (ref: string, channels: number[], current: string) => ({
  new_group_ref: ref,
  channels,
  readings: [reading(current)],
});

const asRevision = (key: string, channels: number[], current: string) => ({
  group_key: key,
  channels,
  readings: [reading(current)],
});

type SaveResult = {
  submission_id: string;
  groups: number;
  readings: number;
  reused: boolean;
};

async function save(
  userId: string,
  blockId: string,
  machineId: string,
  key: string,
  groups: unknown[],
): Promise<SaveResult> {
  const route = await routeFor(blockId);
  return asUser(userId, async (q) => {
    const r = await q(
      `select public.record_treatment_setup_submission($1,$2,$3,$4,$5::jsonb,$6::uuid,$7::uuid) as r`,
      [
        blockId,
        machineId,
        "galvanic",
        key,
        JSON.stringify(groups),
        route.sessionId,
        route.clientId,
      ],
    );
    return r.rows[0].r as SaveResult;
  });
}

async function capturesOf(blockId: string) {
  const r = await adminQuery(
    `select c.group_key, c.revision, r.value_numeric::text as value
       from public.treatment_setup_captures c
       join public.treatment_setup_readings r on r.capture_id = c.id
      where c.session_block_id = $1
      order by c.group_key, c.revision`,
    [blockId],
  );
  return r.rows as Array<{ group_key: string; revision: number; value: string }>;
}

describe("0223 · a new group is ISSUED an identity", () => {
  it("a first save gets a key it did not choose, and the reading is stored", async () => {
    const studio = await seedStudio("gid-first");
    const { blockId } = await seedSession(studio);
    const machineId = await registerMachine(studio);

    const out = await save(studio.userId, blockId, machineId, "gid-key-0001", [
      asNew("local-1", [1], "120"),
    ]);

    expect(out.groups).toBe(1);
    expect(out.readings).toBe(1);
    const rows = await capturesOf(blockId);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.group_key).not.toBe("local-1");
    expect(rows[0]!.group_key).toMatch(/^g\d+$/);
    expect(rows[0]!.revision).toBe(1);
    expect(rows[0]!.value).toBe("120");
  });

  it("TWO TABS adding a group get DISTINCT keys, and both groups persist", async () => {
    const studio = await seedStudio("gid-tabs");
    const { blockId } = await seedSession(studio);
    const machineId = await registerMachine(studio);

    await save(studio.userId, blockId, machineId, "gid-tabs-0001", [
      asNew("local-1", [1], "120"),
    ]);
    const seeded = await capturesOf(blockId);
    const firstKey = seeded[0]!.group_key;

    await save(studio.userId, blockId, machineId, "gid-tabs-0002", [
      asNew("g2", [2], "80"),
    ]);
    await save(studio.userId, blockId, machineId, "gid-tabs-0003", [
      asNew("g2", [3], "60"),
    ]);

    const rows = await capturesOf(blockId);
    const keys = rows.map((r) => r.group_key);
    expect(new Set(keys).size, `keys were ${keys.join(", ")}`).toBe(3);
    expect(rows.every((r) => r.revision === 1)).toBe(true);
    expect([...rows.map((r) => r.value)].sort()).toEqual(["120", "60", "80"]);
    expect(keys).toContain(firstKey);
  });

  it("SAM'S RULE: a deliberately IDENTICAL group becomes a NEW group", async () => {
    const studio = await seedStudio("gid-identical");
    const { blockId } = await seedSession(studio);
    const machineId = await registerMachine(studio);

    await save(studio.userId, blockId, machineId, "gid-same-0001", [
      asNew("local-1", [1], "120"),
    ]);
    await save(studio.userId, blockId, machineId, "gid-same-0002", [
      asNew("local-1", [2], "120"),
    ]);

    const rows = await capturesOf(blockId);
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((r) => r.group_key)).size).toBe(2);
    expect(rows.every((r) => r.revision === 1)).toBe(true);
    expect(rows.map((r) => r.value)).toEqual(["120", "120"]);
  });
});

describe("0223 · a caller may NAME a key only to revise", () => {
  it("naming a key that does not exist is REFUSED", async () => {
    const studio = await seedStudio("gid-unknown");
    const { blockId } = await seedSession(studio);
    const machineId = await registerMachine(studio);

    await expect(
      save(studio.userId, blockId, machineId, "gid-unknown-0001", [
        asRevision("g1", [1], "120"),
      ]),
    ).rejects.toThrow(/is not on this treatment/i);

    expect(await capturesOf(blockId)).toEqual([]);
  });

  it("naming an EXISTING key revises it, at the next revision", async () => {
    const studio = await seedStudio("gid-revise");
    const { blockId } = await seedSession(studio);
    const machineId = await registerMachine(studio);

    await save(studio.userId, blockId, machineId, "gid-revise-0001", [
      asNew("local-1", [1], "120"),
    ]);
    const issued = (await capturesOf(blockId))[0]!.group_key;

    const out = await save(studio.userId, blockId, machineId, "gid-revise-0002", [
      asRevision(issued, [1], "130"),
    ]);
    expect(out.groups).toBe(1);

    const rows = await capturesOf(blockId);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.revision)).toEqual([1, 2]);
    expect(rows.map((r) => r.group_key)).toEqual([issued, issued]);
    expect(rows.map((r) => r.value)).toEqual(["120", "130"]);
  });

  it("naming BOTH, or NEITHER, is refused", async () => {
    const studio = await seedStudio("gid-both");
    const { blockId } = await seedSession(studio);
    const machineId = await registerMachine(studio);

    await expect(
      save(studio.userId, blockId, machineId, "gid-both-0001", [
        { group_key: "g1", new_group_ref: "local-1", channels: [1], readings: [reading("120")] },
      ]),
    ).rejects.toThrow(/either name the existing group|and not both/i);

    await expect(
      save(studio.userId, blockId, machineId, "gid-neither-0001", [
        { channels: [1], readings: [reading("120")] },
      ]),
    ).rejects.toThrow(/either name the existing group|and not both/i);

    expect(await capturesOf(blockId)).toEqual([]);
  });

  it("a JSON NULL group_key counts as PRESENT, so it is refused too", async () => {
    const studio = await seedStudio("gid-jsonnull");
    const { blockId } = await seedSession(studio);
    const machineId = await registerMachine(studio);

    await expect(
      save(studio.userId, blockId, machineId, "gid-null-0001", [
        { group_key: null, new_group_ref: "local-1", channels: [1], readings: [reading("120")] },
      ]),
    ).rejects.toThrow(/either name the existing group|and not both/i);
  });

  it("two new groups sharing ONE placeholder is refused", async () => {
    const studio = await seedStudio("gid-dupref");
    const { blockId } = await seedSession(studio);
    const machineId = await registerMachine(studio);

    await expect(
      save(studio.userId, blockId, machineId, "gid-dupref-0001", [
        asNew("local-1", [1], "120"),
        asNew("local-1", [2], "80"),
      ]),
    ).rejects.toThrow(/given more than once/i);

    expect(await capturesOf(blockId)).toEqual([]);
  });
});

describe("0223 · the retry key still absorbs a repeat, under the placeholder", () => {
  it("a retry with the SAME placeholders returns the ORIGINAL submission", async () => {
    const studio = await seedStudio("gid-retry");
    const { blockId } = await seedSession(studio);
    const machineId = await registerMachine(studio);
    const groups = [asNew("local-1", [1], "120")];

    const first = await save(studio.userId, blockId, machineId, "gid-retry-0001", groups);
    const retry = await save(studio.userId, blockId, machineId, "gid-retry-0001", groups);

    expect(retry.reused).toBe(true);
    expect(retry.submission_id).toBe(first.submission_id);
    expect(retry.groups).toBe(first.groups);
    expect(retry.readings).toBe(first.readings);
    expect(await capturesOf(blockId)).toHaveLength(1);
  });

  it("the same key with a DIFFERENT placeholder is a different save, and refused", async () => {
    const studio = await seedStudio("gid-rebind");
    const { blockId } = await seedSession(studio);
    const machineId = await registerMachine(studio);

    await save(studio.userId, blockId, machineId, "gid-rebind-0001", [
      asNew("local-1", [1], "120"),
    ]);

    await expect(
      save(studio.userId, blockId, machineId, "gid-rebind-0001", [
        asNew("local-2", [1], "120"),
      ]),
      // THE COMMAND'S OWN SENTENCE. The first spelling of this expectation
      // was narrower than the message and reported a failure against
      // behaviour that was correct - "already used for a save with different
      // settings", which is exactly the proof that the PLACEHOLDER is inside
      // the digest.
    ).rejects.toThrow(/different settings|different save|already belongs/i);
  });

  it("a retry mints NOTHING, so the next issued key is unaffected", async () => {
    const studio = await seedStudio("gid-retry-mint");
    const { blockId } = await seedSession(studio);
    const machineId = await registerMachine(studio);
    const groups = [asNew("local-1", [1], "120")];

    await save(studio.userId, blockId, machineId, "gid-rm-0001", groups);
    await save(studio.userId, blockId, machineId, "gid-rm-0001", groups);
    await save(studio.userId, blockId, machineId, "gid-rm-0001", groups);

    const next = await save(studio.userId, blockId, machineId, "gid-rm-0002", [
      asNew("local-2", [2], "80"),
    ]);
    expect(next.groups).toBe(1);

    const rows = await capturesOf(blockId);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.group_key)).toEqual(["g1", "g2"]);
  });
});

describe("0223 · the mint serialises, and is not a caller's to call", () => {
  it("two CONCURRENT saves of a new group get disjoint keys", async () => {
    const studio = await seedStudio("gid-concurrent");
    const { blockId } = await seedSession(studio);
    const machineId = await registerMachine(studio);
    const route = await routeFor(blockId);

    const a = await pool.connect();
    const b = await pool.connect();
    try {
      for (const c of [a, b]) {
        await c.query("begin");
        await c.query(`select set_config('request.jwt.claim.sub', $1, true)`, [
          studio.userId,
        ]);
        await c.query(`set local role authenticated`);
        await c.query(`set local lock_timeout = '10s'`);
      }

      const call = (key: string, ref: string) =>
        `select public.record_treatment_setup_submission(
           '${blockId}'::uuid, '${machineId}'::uuid, 'galvanic', '${key}',
           '${JSON.stringify([asNew(ref, [], "120")])}'::jsonb,
           '${route.sessionId}'::uuid, '${route.clientId}'::uuid) as r`;

      await a.query(call("gid-conc-0001", "local-a"));
      const bRunning = b.query(call("gid-conc-0002", "local-b"));
      await a.query("commit");
      await bRunning;
      await b.query("commit");
    } finally {
      a.release();
      b.release();
    }

    const rows = await capturesOf(blockId);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.group_key)).toEqual(["g1", "g2"]);
    expect(rows.every((r) => r.revision === 1)).toBe(true);
  });

  it("no runtime role may call the mint directly", async () => {
    for (const role of ["anon", "authenticated", "service_role"] as const) {
      await expect(
        asRole(role, async (q) =>
          q(`select public.mint_setup_group_keys($1, 1)`, [
            "00000000-0000-0000-0000-000000000000",
          ]),
        ),
      ).rejects.toThrow(/permission denied/i);
    }
  });

  it("and the reader is granted to authenticated, not to anon", async () => {
    await expect(
      asRole("anon", async (q) =>
        q(`select public.setup_readings_for_block($1,$2)`, [
          "00000000-0000-0000-0000-000000000000",
          "00000000-0000-0000-0000-000000000000",
        ]),
      ),
    ).rejects.toThrow(/permission denied/i);
  });
});

describe("0223 · the single-statement reader", () => {
  it("returns a block's readings, and nothing from another session", async () => {
    const studio = await seedStudio("gid-reader");
    const mine = await seedSession(studio);
    const other = await seedSession(studio);
    const machineId = await registerMachine(studio);

    await save(studio.userId, mine.blockId, machineId, "gid-read-0001", [
      asNew("local-1", [1], "120"),
    ]);

    const own = await asUser(studio.userId, async (q) =>
      q(`select public.setup_readings_for_block($1,$2) as r`, [
        mine.blockId,
        mine.sessionId,
      ]),
    );
    expect(own.rows[0].r).toHaveLength(1);
    expect(own.rows[0].r[0].value_numeric).toBe("120");
    expect(own.rows[0].r[0].observation_source).toBe("practitioner-entered");

    await expect(
      asUser(studio.userId, async (q) =>
        q(`select public.setup_readings_for_block($1,$2) as r`, [
          mine.blockId,
          other.sessionId,
        ]),
      ),
    ).rejects.toThrow(/unknown treatment block for this session/i);
  });

  it("a FOREIGN studio is refused, in the same words as a block that does not exist", async () => {
    const mine = await seedStudio("gid-reader-mine");
    const theirs = await seedStudio("gid-reader-theirs");
    const block = await seedSession(mine);
    const machineId = await registerMachine(mine);
    await save(mine.userId, block.blockId, machineId, "gid-foreign-0001", [
      asNew("local-1", [1], "120"),
    ]);

    const foreign = asUser(theirs.userId, async (q) =>
      q(`select public.setup_readings_for_block($1,$2) as r`, [
        block.blockId,
        block.sessionId,
      ]),
    );
    await expect(foreign).rejects.toThrow(
      /unknown treatment block for this session/i,
    );

    const invented = asUser(theirs.userId, async (q) =>
      q(`select public.setup_readings_for_block($1,$2) as r`, [
        "00000000-0000-0000-0000-000000000000",
        "00000000-0000-0000-0000-000000000001",
      ]),
    );
    await expect(invented).rejects.toThrow(
      /unknown treatment block for this session/i,
    );
  });

  it("CONTROL: a block with no readings is an empty list, not an error", async () => {
    const studio = await seedStudio("gid-reader-empty");
    const { blockId, sessionId } = await seedSession(studio);

    const out = await asUser(studio.userId, async (q) =>
      q(`select public.setup_readings_for_block($1,$2) as r`, [blockId, sessionId]),
    );
    expect(out.rows[0].r).toEqual([]);
  });
});
