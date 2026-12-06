import { Pool, type PoolClient } from "pg";
import { afterAll, describe, expect, it } from "vitest";

import {
  adminQuery,
  RECORD_GROUP_SQL,
  asRole,
  asUser,
  closePool,
  resolveLocalDbUrl,
  routeFor,
  seedSession,
  seedStudio,
  type SeededStudio,
} from "./helpers/harness";

const PROFILE = "fixture:db-submission";
const VERSION = 1;

const pool = new Pool({ connectionString: resolveLocalDbUrl(), max: 6 });

afterAll(async () => {
  await pool.end();
  await closePool();
});

async function publishContract(channelsMax: number | null = 4): Promise<void> {
  await adminQuery(
    `select public.sync_machine_profile_contract($1,$2,$3,$4,$5,$6::jsonb)`,
    [
      PROFILE,
      VERSION,
      "galvanic",
      channelsMax,
      null,
      JSON.stringify([
        { field_key: "current", native_unit: "µA", decimals: 0, quantity: "current", optional: true },
        { field_key: "duration", native_unit: "s", decimals: 1, quantity: "duration", optional: true },
      ]),
    ],
  );
}

async function registerMachine(
  studio: SeededStudio,
  displayName = "Room 1",
): Promise<string> {
  await publishContract();
  return asUser(studio.userId, async (q) => {
    const r = await q(
      `select public.register_studio_machine($1,$2,$3,$4,$5) as id`,
      [studio.studioId, PROFILE, VERSION, displayName, []],
    );
    return r.rows[0].id as string;
  });
}

const reading = (field: string, value: string) => ({
  field_key: field,
  value,
  observation_source: "practitioner-entered",
});

type Group = {
  group_key: string;
  channels: number[];
  readings: Array<ReturnType<typeof reading>>;
};

const group = (key: string, channels: number[], current: string): Group => ({
  group_key: key,
  channels,
  readings: [reading("current", current)],
});

const newGroup = (ref: string, channels: number[], current: string) => ({
  new_group_ref: ref,
  channels,
  readings: [reading("current", current)],
});

const knownAtFirstUse = new Map<string, Set<string>>();

async function resolveGroups(blockId: string, key: string, groups: Group[]) {
  const cacheKey = `${blockId}:${key}`;
  let known = knownAtFirstUse.get(cacheKey);
  if (!known) {
    const existing = await adminQuery(
      `select distinct btrim(group_key) as k
         from public.treatment_setup_captures
        where session_block_id = $1`,
      [blockId],
    );
    known = new Set(existing.rows.map((r) => r.k as string));
    knownAtFirstUse.set(cacheKey, known);
  }
  return groups.map((g) => {
    const { group_key: groupKey, ...rest } = g;
    return known.has(groupKey.trim())
      ? { group_key: groupKey, ...rest }
      : { new_group_ref: groupKey, ...rest };
  });
}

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
  groups: Group[],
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
        JSON.stringify(await resolveGroups(blockId, key, groups)),
        route.sessionId,
        route.clientId,
      ],
    );
    return r.rows[0].r as SaveResult;
  });
}

async function capturesOf(blockId: string) {
  const r = await adminQuery(
    `select group_key, revision, setup_submission_id, channels
       from public.treatment_setup_captures
      where session_block_id = $1
      order by group_key, revision`,
    [blockId],
  );
  return r.rows as Array<{
    group_key: string;
    revision: number;
    setup_submission_id: string | null;
    channels: number[];
  }>;
}

async function submissionsOf(blockId: string) {
  const r = await adminQuery(
    `select id, payload_digest, studio_machine_id, mode_key,
            machine_profile_version
       from public.treatment_setup_submissions
      where session_block_id = $1
      order by recorded_at`,
    [blockId],
  );
  return r.rows as Array<{
    id: string;
    payload_digest: string;
    studio_machine_id: string;
    mode_key: string;
    machine_profile_version: number;
  }>;
}

async function studioTotals(studioId: string) {
  const r = await adminQuery(
    `select
       (select count(*)::int from public.treatment_setup_submissions
         where studio_id = $1) as submissions,
       (select count(*)::int from public.treatment_setup_captures
         where studio_id = $1) as captures,
       (select count(*)::int from public.treatment_setup_readings
         where studio_id = $1) as readings`,
    [studioId],
  );
  return r.rows[0] as { submissions: number; captures: number; readings: number };
}

async function readingCount(blockId: string): Promise<number> {
  const r = await adminQuery(
    `select count(*)::int as n from public.treatment_setup_readings
      where session_block_id = $1`,
    [blockId],
  );
  return r.rows[0].n as number;
}

describe("0223 · one Save records every group as one submission", () => {
  it("records two groups under a single submission, each at its own revision", async () => {
    const studio = await seedStudio("sub-two");
    const { blockId } = await seedSession(studio);
    const machineId = await registerMachine(studio);

    const out = await save(studio.userId, blockId, machineId, "save-key-aaaa1", [
      group("g1", [1, 2], "120"),
      group("g2", [3], "80"),
    ]);

    expect(out.submission_id).toBeTruthy();
    expect(out.groups).toBe(2);
    expect(out.readings).toBe(2);
    expect(out.reused).toBe(false);

    const caps = await capturesOf(blockId);
    expect(caps).toHaveLength(2);
    expect(new Set(caps.map((c) => c.setup_submission_id)).size).toBe(1);
    expect(caps[0]!.setup_submission_id).toBe(out.submission_id);
    expect(caps.map((c) => c.revision)).toEqual([1, 1]);
    expect(caps.find((c) => c.group_key === "g1")!.channels).toEqual([1, 2]);
    expect(caps.find((c) => c.group_key === "g2")!.channels).toEqual([3]);
  });

  it("records the setup identity the save was made under", async () => {
    const studio = await seedStudio("sub-identity");
    const { blockId } = await seedSession(studio);
    const machineId = await registerMachine(studio);

    const out = await save(studio.userId, blockId, machineId, "save-key-aaaa2", [
      group("g1", [1], "120"),
    ]);
    const r = await adminQuery(
      `select studio_machine_id, machine_profile_id, machine_profile_version,
              mode_key, recorded_by_practitioner_id
         from public.treatment_setup_submissions where id = $1`,
      [out.submission_id],
    );
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0].studio_machine_id).toBe(machineId);
    expect(r.rows[0].machine_profile_id).toBe(PROFILE);
    expect(r.rows[0].machine_profile_version).toBe(VERSION);
    expect(r.rows[0].mode_key).toBe("galvanic");
    expect(r.rows[0].recorded_by_practitioner_id).toBe(studio.practitionerId);
  });

  it("leaves a SINGLE-GROUP capture recorded the old way with a NULL submission", async () => {
    const studio = await seedStudio("sub-null");
    const { blockId, sessionId } = await seedSession(studio);
    const machineId = await registerMachine(studio);

    await asUser(studio.userId, (q) =>
      q(
        RECORD_GROUP_SQL,
        [
          blockId,
          machineId,
          "galvanic",
          "g1",
          [1],
          JSON.stringify([reading("current", "120")]),
          sessionId,
          studio.clientId,
        ],
      ),
    );

    const caps = await capturesOf(blockId);
    expect(caps).toHaveLength(1);
    expect(caps[0]!.setup_submission_id).toBeNull();
  });
});

describe("0223 · a retry of the same save is absorbed, not appended", () => {
  it("returns the ORIGINAL submission and writes no second capture", async () => {
    const studio = await seedStudio("sub-retry");
    const { blockId } = await seedSession(studio);
    const machineId = await registerMachine(studio);
    const key = "save-key-retry01";
    const groups = [group("g1", [1], "120"), group("g2", [2], "80")];

    const first = await save(studio.userId, blockId, machineId, key, groups);
    const retry = await save(studio.userId, blockId, machineId, key, groups);

    expect(retry.submission_id).toBe(first.submission_id);
    expect(retry.reused).toBe(true);
    expect(retry.groups).toBe(2);
    expect(retry.readings).toBe(2);

    expect(await capturesOf(blockId)).toHaveLength(2);
    expect(await readingCount(blockId)).toBe(2);
  });

  it("CONTROL: a DIFFERENT key records a second capture", async () => {
    const studio = await seedStudio("sub-newkey");
    const { blockId } = await seedSession(studio);
    const machineId = await registerMachine(studio);

    const first = await save(studio.userId, blockId, machineId, "save-key-new001", [
      group("g1", [1], "120"),
    ]);
    const second = await save(studio.userId, blockId, machineId, "save-key-new002", [
      group("g1", [1], "130"),
    ]);

    expect(second.submission_id).not.toBe(first.submission_id);
    expect(second.reused).toBe(false);
    const caps = await capturesOf(blockId);
    expect(caps).toHaveLength(2);
    expect(caps.map((c) => c.revision)).toEqual([1, 2]);
  });

  it("refuses a key reused for a DIFFERENT save", async () => {
    const studio = await seedStudio("sub-keyclash");
    const { blockId } = await seedSession(studio);
    const a = await registerMachine(studio, "Room 1");
    const b = await registerMachine(studio, "Room 2");
    const key = "save-key-clash01";

    await save(studio.userId, blockId, a, key, [group("g1", [1], "120")]);
    await expect(
      save(studio.userId, blockId, b, key, [group("g1", [1], "120")]),
    ).rejects.toThrow(/different save/i);
  });

  it("refuses a retry key that is too short to be unique", async () => {
    const studio = await seedStudio("sub-shortkey");
    const { blockId } = await seedSession(studio);
    const machineId = await registerMachine(studio);
    await expect(
      save(studio.userId, blockId, machineId, "short", [group("g1", [1], "120")]),
    ).rejects.toThrow(/retry key/i);
  });

  it("scopes the key to its BLOCK, so two treatments never collide", async () => {
    const studio = await seedStudio("sub-keyscope");
    const one = await seedSession(studio);
    const two = await seedSession(studio);
    const machineId = await registerMachine(studio);
    const key = "save-key-scope01";

    const first = await save(studio.userId, one.blockId, machineId, key, [
      group("g1", [1], "120"),
    ]);
    const other = await save(studio.userId, two.blockId, machineId, key, [
      group("g1", [1], "120"),
    ]);
    expect(other.submission_id).not.toBe(first.submission_id);
    expect(other.reused).toBe(false);
  });
});

describe("0223 · a probe cannot be on two settings at once", () => {
  it("refuses a channel claimed by two groups, and writes NOTHING", async () => {
    const studio = await seedStudio("sub-overlap");
    const { blockId } = await seedSession(studio);
    const machineId = await registerMachine(studio);

    await expect(
      save(studio.userId, blockId, machineId, "save-key-overlap1", [
        group("g1", [1, 2], "120"),
        group("g2", [2, 3], "80"),
      ]),
    ).rejects.toThrow(/claimed by more than one settings group/i);

    expect(await capturesOf(blockId)).toHaveLength(0);
    expect(await readingCount(blockId)).toBe(0);
    const subs = await adminQuery(
      `select count(*)::int as n from public.treatment_setup_submissions
        where session_block_id = $1`,
      [blockId],
    );
    expect(subs.rows[0].n).toBe(0);
  });

  it("CONTROL: the same two groups on DISJOINT channels are recorded", async () => {
    const studio = await seedStudio("sub-disjoint");
    const { blockId } = await seedSession(studio);
    const machineId = await registerMachine(studio);

    const out = await save(studio.userId, blockId, machineId, "save-key-disjoint", [
      group("g1", [1, 2], "120"),
      group("g2", [3, 4], "80"),
    ]);
    expect(out.groups).toBe(2);
    expect(await capturesOf(blockId)).toHaveLength(2);
  });

  it("refuses the same group key twice in one save", async () => {
    const studio = await seedStudio("sub-dupgroup");
    const { blockId } = await seedSession(studio);
    const machineId = await registerMachine(studio);
    await expect(
      save(studio.userId, blockId, machineId, "save-key-dupgroup", [
        group("g1", [1], "120"),
        group("g1", [2], "80"),
      ]),
    ).rejects.toThrow(/more than once in this save/i);
    expect(await capturesOf(blockId)).toHaveLength(0);
  });

  it("rolls the WHOLE save back when a later group is invalid", async () => {
    const studio = await seedStudio("sub-rollback");
    const { blockId } = await seedSession(studio);
    const machineId = await registerMachine(studio);

    await expect(
      save(studio.userId, blockId, machineId, "save-key-rollback", [
        { ...group("g1", [1], "120") },
        {
          group_key: "g2",
          channels: [2],
          readings: [reading("not_a_field", "5")],
        },
      ]),
    ).rejects.toThrow(/has no field/i);

    expect(await capturesOf(blockId)).toHaveLength(0);
    expect(await readingCount(blockId)).toBe(0);
  });
});

async function beginAsUser(userId: string): Promise<PoolClient> {
  const c = await pool.connect();
  await c.query("begin");
  await c.query("set local role authenticated");
  await c.query("select set_config('request.jwt.claims', $1, true)", [
    JSON.stringify({ sub: userId, role: "authenticated" }),
  ]);
  await c.query("set local lock_timeout = '8s'");
  return c;
}

async function waitUntilBlocked(pid: number): Promise<boolean> {
  for (let i = 0; i < 200; i += 1) {
    const r = await adminQuery(
      `select count(*)::int as n from pg_stat_activity
        where pid = $1 and wait_event_type = 'Lock'`,
      [pid],
    );
    if ((r.rows[0].n as number) > 0) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return false;
}

describe("0223 · two concurrent saves of the same groups do not deadlock", () => {
  it("queues instead, whichever order the groups are given in", async () => {
    const studio = await seedStudio("sub-deadlock");
    const { blockId, sessionId } = await seedSession(studio);
    const machineId = await registerMachine(studio);

    const a = await beginAsUser(studio.userId);
    const b = await beginAsUser(studio.userId);
    try {
      await a.query(
        `select public.record_treatment_setup_submission($1,$2,$3,$4,$5::jsonb,$6::uuid,$7::uuid) as r`,
        [
          blockId,
          machineId,
          "galvanic",
          "save-key-concur-a",
          JSON.stringify([newGroup("g1", [1], "120"), newGroup("g2", [2], "80")]),
          sessionId,
          studio.clientId,
        ],
      );

      const bPid = (await b.query("select pg_backend_pid() as pid")).rows[0]
        .pid as number;
      const runB = b.query(
        `select public.record_treatment_setup_submission($1,$2,$3,$4,$5::jsonb,$6::uuid,$7::uuid) as r`,
        [
          blockId,
          machineId,
          "galvanic",
          "save-key-concur-b",
          JSON.stringify([group("g2", [3], "90"), group("g1", [4], "70")]),
          sessionId,
          studio.clientId,
        ],
      );

      const blocked = await waitUntilBlocked(bPid);
      expect(blocked, "save B never waited for save A's group lock").toBe(true);

      await a.query("commit");

      const [rb] = await Promise.allSettled([runB]);
      await b.query("commit").catch(() => undefined);

      if (rb.status === "rejected") {
        const message = String(rb.reason);
        expect(message, "save B DEADLOCKED").not.toMatch(/deadlock/i);
        expect(message, "save B timed out waiting").not.toMatch(
          /lock timeout|canceling statement/i,
        );
        throw new Error(`save B failed unexpectedly: ${message}`);
      }

      const caps = await capturesOf(blockId);
      expect(caps).toHaveLength(4);
      expect(caps.filter((c) => c.group_key === "g1").map((c) => c.revision)).toEqual([
        1, 2,
      ]);
      expect(caps.filter((c) => c.group_key === "g2").map((c) => c.revision)).toEqual([
        1, 2,
      ]);
    } finally {
      await a.query("rollback").catch(() => undefined);
      await b.query("rollback").catch(() => undefined);
      a.release();
      b.release();
    }
  });

  it("VACUITY CONTROL: this harness CAN observe a deadlock", async () => {
    const a = await pool.connect();
    const b = await pool.connect();
    try {
      await a.query("begin");
      await b.query("begin");
      await a.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [
        "negctl:lock:one",
      ]);
      await b.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [
        "negctl:lock:two",
      ]);
      const crossA = a.query(
        "select pg_advisory_xact_lock(hashtextextended($1, 0))",
        ["negctl:lock:two"],
      );
      const crossB = b.query(
        "select pg_advisory_xact_lock(hashtextextended($1, 0))",
        ["negctl:lock:one"],
      );
      const settled = await Promise.allSettled([crossA, crossB]);
      const messages = settled
        .filter((r) => r.status === "rejected")
        .map((r) => String((r as PromiseRejectedResult).reason));
      expect(
        messages.some((m) => /deadlock/i.test(m)),
        "the harness never observed a deadlock, so the test above proves nothing",
      ).toBe(true);
    } finally {
      await a.query("rollback").catch(() => undefined);
      await b.query("rollback").catch(() => undefined);
      a.release();
      b.release();
    }
  });
});

describe("0223 · two concurrent retries of ONE save resolve to one submission", () => {
  it("makes the second WAIT, then absorbs it instead of colliding", async () => {
    const studio = await seedStudio("sub-concur-retry");
    const { blockId, sessionId } = await seedSession(studio);
    const machineId = await registerMachine(studio);
    const key = "save-key-concurrent-retry";
    const groups = JSON.stringify([newGroup("g1", [1], "120"), newGroup("g2", [2], "80")]);

    const a = await beginAsUser(studio.userId);
    const b = await beginAsUser(studio.userId);
    try {
      const ra = await a.query(
        `select public.record_treatment_setup_submission($1,$2,$3,$4,$5::jsonb,$6::uuid,$7::uuid) as r`,
        [
          blockId,
          machineId,
          "galvanic",
          key,
          groups,
          sessionId,
          studio.clientId,
        ],
      );
      const first = ra.rows[0].r as SaveResult;
      expect(first.reused, "the FIRST call cannot be a reuse").toBe(false);

      const bPid = (await b.query("select pg_backend_pid() as pid")).rows[0]
        .pid as number;
      const runB = b.query(
        `select public.record_treatment_setup_submission($1,$2,$3,$4,$5::jsonb,$6::uuid,$7::uuid) as r`,
        [
          blockId,
          machineId,
          "galvanic",
          key,
          groups,
          sessionId,
          studio.clientId,
        ],
      );

      expect(
        await waitUntilBlocked(bPid),
        "the retry never waited, so the two calls were never concurrent",
      ).toBe(true);

      await a.query("commit");

      const [rb] = await Promise.allSettled([runB]);
      await b.query("commit").catch(() => undefined);

      if (rb.status === "rejected") {
        const message = String(rb.reason);
        expect(message, "the concurrent retry hit the unique constraint").not.toMatch(
          /duplicate key|idempotency_uniq|23505/i,
        );
        expect(message, "the concurrent retry DEADLOCKED").not.toMatch(/deadlock/i);
        expect(message, "the concurrent retry timed out waiting").not.toMatch(
          /lock timeout|canceling statement/i,
        );
        throw new Error(`the concurrent retry failed unexpectedly: ${message}`);
      }

      const second = rb.value.rows[0].r as SaveResult;
      expect(second.submission_id, "the retry minted a second submission").toBe(
        first.submission_id,
      );
      expect(second.reused, "an absorbed retry must say so").toBe(true);
      expect(second.groups).toBe(2);
      expect(second.readings).toBe(2);

      expect(await submissionsOf(blockId)).toHaveLength(1);
      const caps = await capturesOf(blockId);
      expect(caps, "the retry appended a capture").toHaveLength(2);
      expect(caps.every((c) => c.setup_submission_id === first.submission_id)).toBe(
        true,
      );
      expect(caps.map((c) => c.revision), "nothing reached revision 2").toEqual([1, 1]);
    } finally {
      await a.query("rollback").catch(() => undefined);
      await b.query("rollback").catch(() => undefined);
      a.release();
      b.release();
    }
  });
});

describe("0223 · a session retired MID-SAVE records nothing", () => {
  it("re-checks liveness after taking the lock, and refuses", async () => {
    const studio = await seedStudio("sub-retired");
    const { sessionId, blockId } = await seedSession(studio);
    const machineId = await registerMachine(studio);

    const retire = await pool.connect();
    const saver = await beginAsUser(studio.userId);
    try {
      await retire.query("begin");
      await retire.query(
        `update public.sessions set deleted_at = now() where id = $1`,
        [sessionId],
      );

      const pid = (await saver.query("select pg_backend_pid() as pid")).rows[0]
        .pid as number;
      const run = saver.query(
        `select public.record_treatment_setup_submission($1,$2,$3,$4,$5::jsonb,$6::uuid,$7::uuid) as r`,
        [
          blockId,
          machineId,
          "galvanic",
          "save-key-retired1",
          JSON.stringify([group("g1", [1], "120")]),
          sessionId,
          studio.clientId,
        ],
      );

      run.catch(() => undefined);

      const blocked = await waitUntilBlocked(pid);
      await retire.query("commit");
      const [settled] = await Promise.allSettled([run]);

      expect(blocked, "the save never waited for the sessions lock").toBe(true);
      expect(settled.status, "the save should have been refused").toBe(
        "rejected",
      );
      expect(
        String(settled.status === "rejected" ? settled.reason : ""),
      ).toMatch(/Unknown treatment block/i);
    } finally {
      await retire.query("rollback").catch(() => undefined);
      await saver.query("rollback").catch(() => undefined);
      retire.release();
      saver.release();
    }

    expect(await capturesOf(blockId)).toHaveLength(0);
    expect(await readingCount(blockId)).toBe(0);
  });
});

describe("0223 · the shared internals cannot be called directly", () => {
  for (const role of ["anon", "authenticated", "service_role"] as const) {
    it(`refuses EXECUTE on record_setup_group_in_scope to ${role}`, async () => {
      await expect(
        asRole(role, (q) =>
          q(
            `select public.record_setup_group_in_scope(
               $1::uuid,$2::uuid,$3::uuid,$4::uuid,$5,$6,$7::text[],$8,$9,
               $10::smallint[],$11::jsonb,null,$12::text[],false)`,
            [
              "00000000-0000-0000-0000-000000000001",
              "00000000-0000-0000-0000-000000000002",
              "00000000-0000-0000-0000-000000000003",
              "00000000-0000-0000-0000-000000000004",
              PROFILE,
              VERSION,
              [],
              "galvanic",
              "g1",
              [1],
              JSON.stringify([reading("current", "120")]),
              ["g1"],
            ],
          ),
        ),
      ).rejects.toThrow(/permission denied/i);
    });

    it(`refuses EXECUTE on assert_setup_scope to ${role}`, async () => {
      await expect(
        asRole(role, (q) =>
          q(`select public.assert_setup_scope($1::uuid,$2::uuid,$3::uuid,$4::uuid)`, [
            "00000000-0000-0000-0000-000000000001",
            "00000000-0000-0000-0000-000000000002",
            "00000000-0000-0000-0000-000000000003",
            "00000000-0000-0000-0000-000000000004",
          ]),
        ),
      ).rejects.toThrow(/permission denied/i);
    });
  }

  it("CONTROL: the SAVE command itself IS callable by authenticated", async () => {
    const studio = await seedStudio("sub-grant");
    const { blockId } = await seedSession(studio);
    const machineId = await registerMachine(studio);
    const out = await save(studio.userId, blockId, machineId, "save-key-grant01", [
      group("g1", [1], "120"),
    ]);
    expect(out.groups).toBe(1);
  });

  it("refuses direct DML on the submissions table", async () => {
    const studio = await seedStudio("sub-dml");
    const { blockId } = await seedSession(studio);
    const machineId = await registerMachine(studio);
    await expect(
      asUser(studio.userId, (q) =>
        q(
          `insert into public.treatment_setup_submissions
             (studio_id, session_block_id, studio_machine_id,
              machine_profile_id, machine_profile_version, mode_key,
              idempotency_key)
           values ($1,$2,$3,$4,$5,'galvanic','forged-key-0001')`,
          [studio.studioId, blockId, machineId, PROFILE, VERSION],
        ),
      ),
    ).rejects.toThrow(/permission denied/i);
  });

  it("a member can READ the submissions of their own studio, and no other", async () => {
    const mine = await seedStudio("sub-rls-mine");
    const theirs = await seedStudio("sub-rls-theirs");
    const { blockId } = await seedSession(mine);
    const machineId = await registerMachine(mine);
    const out = await save(mine.userId, blockId, machineId, "save-key-rls0001", [
      group("g1", [1], "120"),
    ]);

    const own = await asUser(mine.userId, (q) =>
      q(`select id from public.treatment_setup_submissions where id = $1`, [
        out.submission_id,
      ]),
    );
    expect(own.rows).toHaveLength(1);

    const other = await asUser(theirs.userId, (q) =>
      q(`select id from public.treatment_setup_submissions where id = $1`, [
        out.submission_id,
      ]),
    );
    expect(other.rows).toHaveLength(0);
  });
});

describe("0223 · guidance returns every group of the latest save", () => {
  it("shows both groups, each at its own revision, with its own instant", async () => {
    const studio = await seedStudio("sub-guidance");
    const { blockId } = await seedSession(studio);
    const machineId = await registerMachine(studio);

    await save(studio.userId, blockId, machineId, "save-key-guide001", [
      group("g1", [1, 2], "120"),
      group("g2", [3, 4], "80"),
    ]);

    const r = await asUser(studio.userId, (q) =>
      q(`select public.latest_setup_for_client($1,$2,$3) as r`, [
        studio.studioId,
        studio.clientId,
        "00000000-0000-4000-8000-000000000001",
      ]),
    );
    const rows = r.rows[0].r as Array<Record<string, unknown>>;
    expect(rows.length).toBe(2);
    expect(new Set(rows.map((x) => x.group_key))).toEqual(new Set(["g1", "g2"]));
    for (const row of rows) {
      expect(row.recorded_at).toBeTruthy();
    }
  });
});
describe("0223 · a retry key cannot absorb a DIFFERENT payload", () => {
  it("refuses the same key with a different VALUE", async () => {
    const studio = await seedStudio("sub-digest-value");
    const { blockId } = await seedSession(studio);
    const machineId = await registerMachine(studio);
    const key = "save-key-digest1";

    await save(studio.userId, blockId, machineId, key, [group("g1", [1], "120")]);
    await expect(
      save(studio.userId, blockId, machineId, key, [group("g1", [1], "150")]),
    ).rejects.toThrow(/different settings/i);
  });

  it("refuses the same key with a different CHANNEL", async () => {
    const studio = await seedStudio("sub-digest-chan");
    const { blockId } = await seedSession(studio);
    const machineId = await registerMachine(studio);
    const key = "save-key-digest2";

    await save(studio.userId, blockId, machineId, key, [group("g1", [1], "120")]);
    await expect(
      save(studio.userId, blockId, machineId, key, [group("g1", [2], "120")]),
    ).rejects.toThrow(/different settings/i);
  });

  it("refuses the same key with an ADDED group", async () => {
    const studio = await seedStudio("sub-digest-add");
    const { blockId } = await seedSession(studio);
    const machineId = await registerMachine(studio);
    const key = "save-key-digest3";

    await save(studio.userId, blockId, machineId, key, [group("g1", [1], "120")]);
    await expect(
      save(studio.userId, blockId, machineId, key, [
        group("g1", [1], "120"),
        group("g2", [2], "80"),
      ]),
    ).rejects.toThrow(/different settings/i);
  });

  it("refuses the same key with a different FIELD", async () => {
    const studio = await seedStudio("sub-digest-field");
    const { blockId } = await seedSession(studio);
    const machineId = await registerMachine(studio);
    const key = "save-key-digest4";

    await save(studio.userId, blockId, machineId, key, [group("g1", [1], "120")]);
    await expect(
      save(studio.userId, blockId, machineId, key, [
        {
          group_key: "g1",
          channels: [1],
          readings: [
            {
              field_key: "duration",
              value: "120",
              observation_source: "practitioner-entered",
            },
          ],
        },
      ]),
    ).rejects.toThrow(/different settings/i);
  });

  it("NOTHING IS WRITTEN by the refused retry - in any of the four tables", async () => {
    const studio = await seedStudio("sub-digest-clean");
    const { blockId } = await seedSession(studio);
    const machineId = await registerMachine(studio);
    const key = "save-key-digest5";

    await save(studio.userId, blockId, machineId, key, [group("g1", [1], "120")]);
    const before = await submissionsOf(blockId);
    const beforeTotals = await studioTotals(studio.studioId);
    expect(before, "the accepted save recorded one submission").toHaveLength(1);

    await expect(
      save(studio.userId, blockId, machineId, key, [group("g1", [1], "150")]),
    ).rejects.toThrow(/different settings/i);

    const after = await submissionsOf(blockId);
    expect(after, "the refused retry inserted a submission").toHaveLength(1);
    expect(after[0]!.id, "the submission row was replaced").toBe(before[0]!.id);
    expect(after[0]!.payload_digest, "the stored digest moved").toBe(
      before[0]!.payload_digest,
    );

    expect(await capturesOf(blockId)).toHaveLength(1);
    expect(await readingCount(blockId)).toBe(1);

    const vals = await adminQuery(
      `select value_numeric::text as v from public.treatment_setup_readings
        where session_block_id = $1`,
      [blockId],
    );
    expect(vals.rows.map((r) => r.v)).toEqual(["120"]);

    expect(await studioTotals(studio.studioId)).toEqual(beforeTotals);
  });

  it("CONTROL: the IDENTICAL payload is still absorbed", async () => {
    const studio = await seedStudio("sub-digest-same");
    const { blockId } = await seedSession(studio);
    const machineId = await registerMachine(studio);
    const key = "save-key-digest6";
    const groups = [group("g1", [1], "120"), group("g2", [2], "80")];

    const first = await save(studio.userId, blockId, machineId, key, groups);
    const retry = await save(studio.userId, blockId, machineId, key, groups);
    expect(retry.submission_id).toBe(first.submission_id);
    expect(retry.reused).toBe(true);
    expect(await capturesOf(blockId)).toHaveLength(2);
  });

  it("CONTROL: the same groups in a DIFFERENT ORDER are the same save", async () => {
    const studio = await seedStudio("sub-digest-order");
    const { blockId } = await seedSession(studio);
    const machineId = await registerMachine(studio);
    const key = "save-key-digest7";
    const a = group("g1", [1], "120");
    const b = group("g2", [2], "80");

    const first = await save(studio.userId, blockId, machineId, key, [a, b]);
    const retry = await save(studio.userId, blockId, machineId, key, [b, a]);
    expect(retry.submission_id).toBe(first.submission_id);
    expect(retry.reused).toBe(true);
  });

  it("stores the digest, and it is a 32-character md5", async () => {
    const studio = await seedStudio("sub-digest-col");
    const { blockId } = await seedSession(studio);
    const machineId = await registerMachine(studio);
    const out = await save(studio.userId, blockId, machineId, "save-key-digest8", [
      group("g1", [1], "120"),
    ]);
    const r = await adminQuery(
      `select payload_digest from public.treatment_setup_submissions where id = $1`,
      [out.submission_id],
    );
    expect(String(r.rows[0].payload_digest)).toMatch(/^[0-9a-f]{32}$/);
  });

  it("keeps the IDENTITY refusal distinguishable from the payload one", async () => {
    const studio = await seedStudio("sub-digest-two");
    const { blockId } = await seedSession(studio);
    const a = await registerMachine(studio, "Room 1");
    const b = await registerMachine(studio, "Room 2");
    const key = "save-key-digest9";

    await save(studio.userId, blockId, a, key, [group("g1", [1], "120")]);
    await expect(
      save(studio.userId, blockId, b, key, [group("g1", [1], "120")]),
    ).rejects.toThrow(/different save on this treatment/i);
    await expect(
      save(studio.userId, blockId, a, key, [group("g1", [1], "150")]),
    ).rejects.toThrow(/different settings/i);
  });
});

describe("0223 · a channel freed by nobody cannot be claimed by a revision", () => {
  it("refuses a revision that moves a group onto a channel another group still holds", async () => {
    const studio = await seedStudio("chan-cross");
    const { blockId } = await seedSession(studio);
    const machineId = await registerMachine(studio);

    const first = await save(studio.userId, blockId, machineId, "cross-key-0001", [
      group("g1", [1], "120"),
      group("g2", [2], "80"),
    ]);
    expect(first.groups).toBe(2);

    await expect(
      save(studio.userId, blockId, machineId, "cross-key-0002", [
        group("g2", [1], "90"),
      ]),
    ).rejects.toThrow(/still assigned to settings group/i);

    const caps = await capturesOf(blockId);
    expect(caps).toHaveLength(2);
    expect(caps.map((c) => c.revision)).toEqual([1, 1]);
  });

  it("ALLOWS the same move when the other group is revised in the same save", async () => {
    const studio = await seedStudio("chan-swap");
    const { blockId } = await seedSession(studio);
    const machineId = await registerMachine(studio);

    await save(studio.userId, blockId, machineId, "swap-key-0001", [
      group("g1", [1], "120"),
      group("g2", [2], "80"),
    ]);

    const swapped = await save(studio.userId, blockId, machineId, "swap-key-0002", [
      group("g1", [2], "121"),
      group("g2", [1], "81"),
    ]);
    expect(swapped.groups).toBe(2);
  });

  it("ALLOWS a revision that keeps the group on its own channel", async () => {
    const studio = await seedStudio("chan-same");
    const { blockId } = await seedSession(studio);
    const machineId = await registerMachine(studio);

    await save(studio.userId, blockId, machineId, "same-key-0001", [
      group("g1", [1], "120"),
      group("g2", [2], "80"),
    ]);
    const again = await save(studio.userId, blockId, machineId, "same-key-0002", [
      group("g2", [2], "85"),
    ]);
    expect(again.groups).toBe(1);
  });

  it("and an absorbed RETRY of the subset save is still absorbed", async () => {
    const studio = await seedStudio("chan-retry");
    const { blockId } = await seedSession(studio);
    const machineId = await registerMachine(studio);

    await save(studio.userId, blockId, machineId, "retry-key-0001", [
      group("g1", [1], "120"),
      group("g2", [2], "80"),
    ]);
    const rev = await save(studio.userId, blockId, machineId, "retry-key-0002", [
      group("g2", [2], "85"),
    ]);
    const again = await save(studio.userId, blockId, machineId, "retry-key-0002", [
      group("g2", [2], "85"),
    ]);
    expect(again.reused).toBe(true);
    expect(again.submission_id).toBe(rev.submission_id);
  });
});

describe("0223 · channel exclusivity holds through the single-group door", () => {
  it("refuses a group claiming a channel another group still holds", async () => {
    const studio = await seedStudio("chan-door");
    const { blockId, sessionId } = await seedSession(studio);
    const machineId = await registerMachine(studio);

    await save(studio.userId, blockId, machineId, "door-key-0001", [
      group("g1", [1], "120"),
    ]);

    const before = await capturesOf(blockId);

    await expect(
      asUser(studio.userId, (q) =>
        q(
          RECORD_GROUP_SQL,
          [
            blockId,
            machineId,
            "galvanic",
            "g2",
            [1],
            JSON.stringify([reading("current", "80")]),
            sessionId,
            studio.clientId,
          ],
        ),
      ),
    ).rejects.toThrow(/still assigned to settings group/i);

    expect(
      await capturesOf(blockId),
      "the refused single-group write still recorded a capture",
    ).toHaveLength(before.length);
  });

  it("CONTROL: the same door still accepts a FREE channel", async () => {
    const studio = await seedStudio("chan-door-ok");
    const { blockId, sessionId } = await seedSession(studio);
    const machineId = await registerMachine(studio);

    await save(studio.userId, blockId, machineId, "door-ok-0001", [
      group("g1", [1], "120"),
    ]);

    const written = await asUser(studio.userId, (q) =>
      q(
        RECORD_GROUP_SQL,
        [
          blockId,
          machineId,
          "galvanic",
          "g2",
          [2],
          JSON.stringify([reading("current", "80")]),
          sessionId,
          studio.clientId,
        ],
      ),
    );
    expect(written.rows[0].n).toBe(1);
  });

  it("CONTROL: a group may still revise onto its OWN channel", async () => {
    const studio = await seedStudio("chan-door-self");
    const { blockId, sessionId } = await seedSession(studio);
    const machineId = await registerMachine(studio);

    await save(studio.userId, blockId, machineId, "door-self-0001", [
      group("g1", [1], "120"),
    ]);

    const again = await asUser(studio.userId, (q) =>
      q(
        RECORD_GROUP_SQL,
        [
          blockId,
          machineId,
          "galvanic",
          "g1",
          [1],
          JSON.stringify([reading("current", "130")]),
          sessionId,
          studio.clientId,
        ],
      ),
    );
    expect(again.rows[0].n).toBe(1);
  });
});

describe("0223 · channel exclusivity is SERIALISED, not just checked", () => {
  it("a concurrent save onto the same free channel waits, then is refused", async () => {
    const studio = await seedStudio("chan-serial");
    const { blockId, sessionId } = await seedSession(studio);
    const machineId = await registerMachine(studio);

    const a = await beginAsUser(studio.userId);
    const b = await beginAsUser(studio.userId);
    try {
      await a.query(
        `select public.record_treatment_setup_submission($1,$2,$3,$4,$5::jsonb,$6::uuid,$7::uuid) as r`,
        [
          blockId,
          machineId,
          "galvanic",
          "serial-key-a",
          JSON.stringify([newGroup("g2", [3], "120")]),
          sessionId,
          studio.clientId,
        ],
      );

      const bPid = (await b.query("select pg_backend_pid() as pid")).rows[0]
        .pid as number;
      const runB = b.query(
        `select public.record_treatment_setup_submission($1,$2,$3,$4,$5::jsonb,$6::uuid,$7::uuid) as r`,
        [
          blockId,
          machineId,
          "galvanic",
          "serial-key-b",
          JSON.stringify([group("g3", [3], "90")]),
          sessionId,
          studio.clientId,
        ],
      ).then(
        () => ({ status: "fulfilled" as const }),
        (reason: unknown) => ({ status: "rejected" as const, reason }),
      );

      const blocked = await waitUntilBlocked(bPid);
      expect(
        blocked,
        "save B never waited: the identity-wide lock is not serialising different groups",
      ).toBe(true);

      await a.query("commit");

      expect(await runB).toMatchObject({
        status: "rejected",
        reason: {
          code: "23514",
          message: expect.stringMatching(/Channel 3 is still assigned to settings group "g1"/i),
        },
      });
      await b.query("rollback");
    } finally {
      try {
        await a.query("rollback");
      } catch {
        // already committed
      }
      a.release();
      b.release();
    }

    const caps = await capturesOf(blockId);
    expect(caps.filter((c) => c.channels.includes(3))).toHaveLength(1);
  });
});
