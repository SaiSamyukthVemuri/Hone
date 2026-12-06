import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";

import {
  adminQuery,
  asUser,
  closePool,
  seedMember,
  seedSession,
  seedStudio,
  type SeededStudio,
  type UserQuery,
} from "./helpers/harness";
import {
  latestRecordedSetup,
  readRememberedMachine,
  readingsForBlock,
  recordSetupGroup,
  registerStudioMachine,
  rememberMachine,
  retireStudioMachine,
  type MachineDb,
} from "@/lib/machines/machine-queries";
import { listStudioDevices } from "@/lib/machines/studio-devices";
import {
  createDatabaseStore,
  createVerifyingStore,
  PersistenceUnavailableError,
  ScopeMismatchError,
} from "@/lib/machines/selection-store";
import { resolveSelection, selectableDevices } from "@/lib/machines/selection";
import { machinesByIds } from "@/lib/machines/machine-queries";
import { nativeFieldGroups, priorSetupView } from "@/lib/machines/charting";
import { activeModes, type MachineProfile } from "@/lib/machines/profile-contract";

const SYNTH: MachineProfile = {
  profileId: "synthetic:e2e-demo",
  version: 1,
  family: "Permanence/GEMM-16",
  manufacturer: "Synthetic",
  model: "E2E Demo",
  availability: "active",
  verification: "device-confirmed",
  frequency: { kind: "not-applicable" },
  evidence: [
    {
      id: "s",
      kind: "studio-device-photo",
      consultedOn: "2026-10-12",
      establishes: "Nothing about any real machine.",
    },
  ],
  openQuestions: [],
  channels: {
    count: 4,
    nativeLabel: "Channel",
    associationRequired: false,
    supportsDistinctSettingGroups: true,
    verification: "device-confirmed",
    evidence: ["s"],
  },
  modes: [
    {
      key: "galvanic",
      nativeLabel: "Galvanic",
      family: "galvanic",
      availability: "active",
      verification: "device-confirmed",
      evidence: ["s"],
      stages: [],
      fields: [
        {
          key: "current",
          nativeLabel: "Current",
          quantity: "current",
          unit: "µA",
          decimals: 0,
          optional: false,
          expectedSource: "practitioner-entered",
          editable: true,
          verification: "device-confirmed",
          evidence: ["s"],
        },
        {
          key: "duration",
          nativeLabel: "Time",
          quantity: "duration",
          unit: "s",
          decimals: 1,
          optional: false,
          expectedSource: "practitioner-entered",
          editable: true,
          verification: "device-confirmed",
          evidence: ["s"],
        },
      ],
    },
  ],
};

const CAT = [SYNTH];

afterAll(async () => {
  await closePool();
});

function pgMachineDb(q: UserQuery): MachineDb {
  const run = async (sql: string, params: unknown[]) => {
    try {
      const r = await q(sql, params);
      return { data: r.rows, error: null };
    } catch (e) {
      const err = e as Error & { code?: unknown };
      return {
        data: null,
        error: {
          message: err.message,
          ...(typeof err.code === "string" ? { code: err.code } : {}),
        },
      };
    }
  };

  return {
    async rpc(fn, args) {
      const names = Object.keys(args);
      const placeholders = names.map((n, i) => `${n} => $${i + 1}`).join(", ");
      const out = await run(
        `select public.${fn}(${placeholders}) as result`,
        names.map((n) => {
          const v = args[n];
          if (n === "p_readings" || n === "p_fields") return JSON.stringify(v);
          return v;
        }),
      );
      if (out.error) return { data: null, error: out.error };
      return {
        data: (out.data as Array<{ result: unknown }>)[0]?.result ?? null,
        error: null,
      };
    },
    from(table) {
      return {
        select(columns) {
          return {
            eq(column, value) {
              const base = `select ${columns} from public.${table} where ${column} = $1`;
              return {
                is(nullCol) {
                  return {
                    order(orderCol, opts) {
                      return run(
                        `${base} and ${nullCol} is null order by ${orderCol} ${
                          opts.ascending ? "asc" : "desc"
                        }`,
                        [value],
                      );
                    },
                  };
                },
                order(orderCol, opts) {
                  return {
                    limit(n) {
                      return run(
                        `${base} order by ${orderCol} ${
                          opts.ascending ? "asc" : "desc"
                        } limit ${n}`,
                        [value],
                      );
                    },
                  };
                },
                eq(secondCol, secondValue) {
                  return {
                    limit(n) {
                      return run(
                        `${base} and ${secondCol} = $2 limit ${n}`,
                        [value, secondValue],
                      );
                    },
                    eq() {
                      throw new Error(
                        "a third eq (embedded join) is not modelled by this adapter",
                      );
                    },
                  };
                },
                gt(gtCol, gtValue) {
                  return {
                    order(orderCol, opts) {
                      return {
                        limit(n) {
                          return run(
                            `${base} and ${gtCol} > $2 order by ${orderCol} ${
                              opts.ascending ? "asc" : "desc"
                            } limit ${n}`,
                            [value, gtValue],
                          );
                        },
                      };
                    },
                  };
                },
                in(column, values) {
                  return {
                    limit(n) {
                      return run(
                        `${base} and ${column} = any($2) limit ${n}`,
                        [value, [...values]],
                      );
                    },
                  };
                },
              };
            },
          };
        },
      };
    },
  };
}

function asDb<T>(userId: string, fn: (db: MachineDb) => Promise<T>): Promise<T> {
  return asUser(userId, (q) => fn(pgMachineDb(q)));
}

async function registerSynthetic(
  studio: SeededStudio,
  name: string,
): Promise<string> {
  await publishSyntheticContract();
  return asDb(studio.userId, async (db) => {
    const made = await registerStudioMachine(db, {
      studioId: studio.studioId,
      profileId: SYNTH.profileId,
      profileVersion: SYNTH.version,
      displayName: name,
    });
    if (!made.ok) throw new Error(made.error);
    return made.value;
  });
}

async function publishSyntheticContract(): Promise<void> {
  for (const mode of activeModes(SYNTH)) {
    const fields = nativeFieldGroups(SYNTH, mode).flatMap((g) =>
      g.fields.map((f) => ({
        stage_key: f.stageKey ?? "",
        field_key: f.key,
        native_unit: f.unit || "none",
        decimals: f.decimals,
        quantity: SYNTH.modes
          .find((m) => m.key === mode.key)!
          .fields.concat(
            SYNTH.modes.find((m) => m.key === mode.key)!.stages.flatMap((st) => st.fields),
          )
          .find((ff) => ff.key === f.key)!.quantity,
        optional: SYNTH.modes
          .find((m) => m.key === mode.key)!
          .fields.concat(
            SYNTH.modes.find((m) => m.key === mode.key)!.stages.flatMap((st) => st.fields),
          )
          .find((ff) => ff.key === f.key)!.optional,
      })),
    );
    if (fields.length === 0) continue;
    await adminQuery(
      `select public.sync_machine_profile_contract($1, $2, $3, $4, $5, $6::jsonb)`,
      [
        SYNTH.profileId,
        SYNTH.version,
        mode.key,
        SYNTH.channels?.count ?? null,
        mode.requiresInstalledOption ?? null,
        JSON.stringify(fields),
      ],
    );
  }
}

const READINGS = [
  {
    stageKey: null,
    fieldKey: "current",
    value: { kind: "value" as const, value: 120 },
    nativeUnit: "µA",
    decimals: 0,
    observationSource: "practitioner-entered" as const,
  },
  {
    stageKey: null,
    fieldKey: "duration",
    value: { kind: "value" as const, value: 300.5 },
    nativeUnit: "s",
    decimals: 1,
    observationSource: "practitioner-entered" as const,
  },
];

const ANOTHER_VISIT = randomUUID();

describe("MPX-03 · the inventory reader reads real rows", () => {
  it("registers a machine and reads it back as a selectable device", async () => {
    const studio = await seedStudio("e2e-inv");
    const id = await registerSynthetic(studio, "Room 1");

    const inv = await asDb(studio.userId, (db) =>
      listStudioDevices(db, studio.studioId),
    );
    expect(inv.source).toBe("ok");
    expect(inv.devices).toHaveLength(1);
    expect(inv.devices[0]!.deviceId).toBe(id);
    expect(inv.devices[0]!.displayName).toBe("Room 1");
    expect(inv.devices[0]!.profileId).toBe(SYNTH.profileId);
    expect(inv.devices[0]!.profileVersion).toBe(1);

    const offerable = selectableDevices(
      { studioId: studio.studioId, practitionerId: studio.practitionerId },
      inv.devices,
      CAT,
    );
    expect(offerable).toHaveLength(1);
  });

  it("a studio with nothing registered reports empty, not unreadable", async () => {
    const studio = await seedStudio("e2e-inv-empty");
    const inv = await asDb(studio.userId, (db) =>
      listStudioDevices(db, studio.studioId),
    );
    expect(inv.devices).toEqual([]);
    expect(inv.source).toBe("empty-for-studio");
  });

  it("a retired machine leaves the inventory", async () => {
    const studio = await seedStudio("e2e-inv-retire");
    const id = await registerSynthetic(studio, "Room 1");
    await asDb(studio.userId, (db) => retireStudioMachine(db, id));
    const inv = await asDb(studio.userId, (db) =>
      listStudioDevices(db, studio.studioId),
    );
    expect(inv.devices).toEqual([]);
    expect(inv.source).toBe("empty-for-studio");
  });

  it("another studio's machines are invisible", async () => {
    const mine = await seedStudio("e2e-inv-a");
    const other = await seedStudio("e2e-inv-b");
    await registerSynthetic(other, "Their room");
    const inv = await asDb(mine.userId, (db) =>
      listStudioDevices(db, mine.studioId),
    );
    expect(inv.devices).toEqual([]);
  });

  it("a NON-OWNER cannot register one through the data layer", async () => {
    const studio = await seedStudio("e2e-inv-nonowner");
    const member = await seedMember(studio, "plain");
    const out = await asDb(member.userId, (db) =>
      registerStudioMachine(db, {
        studioId: studio.studioId,
        profileId: SYNTH.profileId,
        profileVersion: 1,
        displayName: "Smuggled",
      }),
    );
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error).toMatch(/only the studio owner/i);
  });
});

describe("MPX-03 · the remembered selection SAVES and RELOADS through the store", () => {
  it("saves, then reloads on a fresh connection, then resolves to ready", async () => {
    const studio = await seedStudio("e2e-remember");
    const id = await registerSynthetic(studio, "Room 1");
    const scope = {
      studioId: studio.studioId,
      practitionerId: studio.practitionerId,
    };

    await asDb(studio.userId, (db) =>
      createVerifyingStore(
        async () => scope,
        createDatabaseStore(db, (s) => s.practitionerId),
      ).write(scope, { deviceId: id, modeKey: "galvanic" }),
    );

    const reloaded = await asDb(studio.userId, (db) =>
      createVerifyingStore(
        async () => scope,
        createDatabaseStore(db, (s) => s.practitionerId),
      ).read(scope),
    );
    expect(reloaded).toEqual({ deviceId: id, modeKey: "galvanic" });

    const resolved = await asDb(studio.userId, async (db) => {
      const inv = await listStudioDevices(db, scope.studioId);
      return resolveSelection(
        scope,
        inv.devices,
        createVerifyingStore(
          async () => scope,
          createDatabaseStore(db, (s) => s.practitionerId),
        ),
        CAT,
      );
    });
    expect(resolved.state).toBe("ready");
    if (resolved.state === "ready") {
      expect(resolved.device.deviceId).toBe(id);
      expect(resolved.mode?.key).toBe("galvanic");
    }
  });

  it("the raw column agrees with what the store reported", async () => {
    const studio = await seedStudio("e2e-remember-raw");
    const id = await registerSynthetic(studio, "Room 1");
    await asDb(studio.userId, (db) =>
      rememberMachine(db, {
        studioId: studio.studioId,
        machineId: id,
        modeKey: "galvanic",
      }),
    );
    const row = await adminQuery(
      `select default_machine_id, default_machine_mode
         from public.practitioners where id = $1`,
      [studio.practitionerId],
    );
    expect(row.rows[0].default_machine_id).toBe(id);
    expect(row.rows[0].default_machine_mode).toBe("galvanic");
  });

  it("ISOLATES two practitioners in one studio", async () => {
    const studio = await seedStudio("e2e-iso");
    const member = await seedMember(studio, "second");
    const a = await registerSynthetic(studio, "Room A");
    const b = await registerSynthetic(studio, "Room B");

    await asDb(studio.userId, (db) =>
      rememberMachine(db, { studioId: studio.studioId, machineId: a, modeKey: null }),
    );
    await asDb(member.userId, (db) =>
      rememberMachine(db, { studioId: studio.studioId, machineId: b, modeKey: null }),
    );

    const mineBack = await asDb(studio.userId, (db) =>
      readRememberedMachine(db, studio.practitionerId),
    );
    const theirsBack = await asDb(member.userId, (db) =>
      readRememberedMachine(db, member.practitionerId),
    );
    expect(mineBack.ok && mineBack.value.machineId).toBe(a);
    expect(theirsBack.ok && theirsBack.value.machineId).toBe(b);
  });

  it("a non-member's write is refused, not silently dropped", async () => {
    const mine = await seedStudio("e2e-nonmember-a");
    const theirs = await seedStudio("e2e-nonmember-b");
    const scopeInTheirs = {
      studioId: theirs.studioId,
      practitionerId: theirs.practitionerId,
    };
    await expect(
      asDb(mine.userId, (db) =>
        createDatabaseStore(db, (s) => s.practitionerId).write(scopeInTheirs, {
          deviceId: randomUUID(),
          modeKey: null,
        }),
      ),
    ).rejects.toBeInstanceOf(ScopeMismatchError);
  });

  it("a machine from another studio is refused by the database", async () => {
    const mine = await seedStudio("e2e-xs-a");
    const theirs = await seedStudio("e2e-xs-b");
    const theirMachine = await registerSynthetic(theirs, "Their room");
    const out = await asDb(mine.userId, (db) =>
      rememberMachine(db, {
        studioId: mine.studioId,
        machineId: theirMachine,
        modeKey: null,
      }),
    );
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error).toMatch(/belongs to another studio/i);
  });

  it("clearing removes both halves", async () => {
    const studio = await seedStudio("e2e-clear");
    const id = await registerSynthetic(studio, "Room 1");
    const scope = {
      studioId: studio.studioId,
      practitionerId: studio.practitionerId,
    };
    await asDb(studio.userId, (db) =>
      createDatabaseStore(db, (s) => s.practitionerId).write(scope, {
        deviceId: id,
        modeKey: "galvanic",
      }),
    );
    await asDb(studio.userId, (db) =>
      createDatabaseStore(db, (s) => s.practitionerId).write(scope, null),
    );
    const back = await asDb(studio.userId, (db) =>
      createDatabaseStore(db, (s) => s.practitionerId).read(scope),
    );
    expect(back).toBeNull();
  });
});

describe("MPX-03 · readings SAVE and are RETRIEVED for the chart", () => {
  it("saves a group and reads it back for the same block", async () => {
    const studio = await seedStudio("e2e-read");
    const { blockId, sessionId } = await seedSession(studio);
    const id = await registerSynthetic(studio, "Room 1");

    const wrote = await asDb(studio.userId, (db) =>
      recordSetupGroup(db, {
        sessionId: sessionId,
        clientId: studio.clientId,
        blockId,
        machineId: id,
        modeKey: "galvanic",
        groupKey: null,
        newGroupRef: "g1",
        channels: [1, 2],
        readings: READINGS,
      }),
    );
    expect(wrote.ok && wrote.value).toBe(2);

    const back = await asDb(studio.userId, (db) => readingsForBlock(db, blockId, sessionId));
    expect(back.ok).toBe(true);
    if (!back.ok) return;
    const byField = new Map(back.value.map((r) => [r.fieldKey, r]));
    expect(byField.get("current")!.nativeUnit).toBe("µA");
    expect(byField.get("current")!.value).toEqual({ kind: "value", value: 120 });
    expect(byField.get("duration")!.value).toEqual({ kind: "value", value: 300.5 });
    expect(byField.get("duration")!.decimals).toBe(1);
    expect(byField.get("current")!.profileVersion).toBe(1);
  });

  it("a recorded ZERO round-trips as a value, not an absence", async () => {
    const studio = await seedStudio("e2e-zero");
    const { blockId, sessionId } = await seedSession(studio);
    const id = await registerSynthetic(studio, "Room 1");
    await asDb(studio.userId, (db) =>
      recordSetupGroup(db, {
        sessionId: sessionId,
        clientId: studio.clientId,
        blockId,
        machineId: id,
        modeKey: "galvanic",
        groupKey: null,
        newGroupRef: "g1",
        channels: [],
        readings: [
          {
            stageKey: null,
            fieldKey: "current",
            value: { kind: "value", value: 0 },
            nativeUnit: "µA",
            decimals: 0,
            observationSource: "practitioner-entered",
          },
          {
            stageKey: null,
            fieldKey: "duration",
            value: { kind: "value" as const, value: 300 },
            nativeUnit: "s",
            decimals: 1,
            observationSource: "practitioner-entered" as const,
          },
        ],
      }),
    );
    const back = await asDb(studio.userId, (db) => readingsForBlock(db, blockId, sessionId));
    expect(back.ok && back.value[0]!.value).toEqual({ kind: "value", value: 0 });
  });

  it("an absence round-trips with its reason", async () => {
    const studio = await seedStudio("e2e-absent");
    const { blockId, sessionId } = await seedSession(studio);
    const id = await registerSynthetic(studio, "Room 1");
    await asDb(studio.userId, (db) =>
      recordSetupGroup(db, {
        sessionId: sessionId,
        clientId: studio.clientId,
        blockId,
        machineId: id,
        modeKey: "galvanic",
        groupKey: null,
        newGroupRef: "g1",
        channels: [],
        readings: [
          {
            stageKey: null,
            fieldKey: "duration",
            value: { kind: "absent", reason: "not-legible" },
            nativeUnit: "s",
            decimals: 0,
            observationSource: "practitioner-entered",
          },
          {
            stageKey: null,
            fieldKey: "current",
            value: { kind: "value" as const, value: 120 },
            nativeUnit: "µA",
            decimals: 0,
            observationSource: "practitioner-entered" as const,
          },
        ],
      }),
    );
    const back = await asDb(studio.userId, (db) => readingsForBlock(db, blockId, sessionId));
    const absent = (back.ok ? back.value : []).find((r) => r.fieldKey === "duration");
    expect(absent?.value).toEqual({
      kind: "absent",
      reason: "not-legible",
    });
  });

  it("two probe groups both persist", async () => {
    const studio = await seedStudio("e2e-groups");
    const { blockId, sessionId } = await seedSession(studio);
    const id = await registerSynthetic(studio, "Room 1");
    for (const [group, channels, current] of [
      ["g1", [1, 2], 120],
      ["g2", [3], 90],
    ] as const) {
      await asDb(studio.userId, (db) =>
        recordSetupGroup(db, {
          sessionId: sessionId,
          clientId: studio.clientId,
          blockId,
          machineId: id,
          modeKey: "galvanic",
          groupKey: null,
          newGroupRef: group,
          channels: [...channels],
          readings: [
            {
              stageKey: null,
              fieldKey: "current",
              value: { kind: "value", value: current },
              nativeUnit: "µA",
              decimals: 0,
              observationSource: "practitioner-entered",
            },
            {
              stageKey: null,
              fieldKey: "duration",
              value: { kind: "value" as const, value: 300 },
              nativeUnit: "s",
              decimals: 1,
              observationSource: "practitioner-entered" as const,
            },
          ],
        }),
      );
    }
    const back = await asDb(studio.userId, (db) => readingsForBlock(db, blockId, sessionId));
    expect(back.ok && back.value).toHaveLength(4);
    if (back.ok) {
      expect([...new Set(back.value.map((r) => r.groupKey))].sort()).toEqual([
      "g1",
      "g2",
    ]);
    }
  });

  it("another studio cannot read them", async () => {
    const mine = await seedStudio("e2e-read-a");
    const other = await seedStudio("e2e-read-b");
    const { blockId, sessionId } = await seedSession(mine);
    const id = await registerSynthetic(mine, "Room 1");
    await asDb(mine.userId, (db) =>
      recordSetupGroup(db, {
        sessionId: sessionId,
        clientId: mine.clientId,
        blockId,
        machineId: id,
        modeKey: "galvanic",
        groupKey: null,
        newGroupRef: "g1",
        channels: [],
        readings: READINGS,
      }),
    );
    const seen = await asDb(other.userId, (db) => readingsForBlock(db, blockId, sessionId));
    expect(seen.ok, "a foreign studio must be refused, not answered").toBe(false);
    if (!seen.ok) {
      expect(seen.error).toMatch(/could not read settings/i);
    }
  });
});

describe("MPX-03 · the prior setup belongs to THIS CLIENT, against a real DB", () => {
  it("does not return a studio-mate's newer setup", async () => {
    const studio = await seedStudio("e2e-two-clients");
    const machineId = await registerSynthetic(studio, "Room 1");

    const ana = await seedSession(studio);
    await asDb(studio.userId, (db) =>
      recordSetupGroup(db, {
        sessionId: ana.sessionId,
        clientId: studio.clientId,
        blockId: ana.blockId,
        machineId,
        modeKey: "galvanic",
        groupKey: null,
        newGroupRef: "g1",
        channels: [],
        readings: [
          {
            stageKey: null,
            fieldKey: "current",
            value: { kind: "value", value: 70 },
            nativeUnit: "µA",
            decimals: 0,
            observationSource: "practitioner-entered",
          },
          {
            stageKey: null,
            fieldKey: "duration",
            value: { kind: "value" as const, value: 300 },
            nativeUnit: "s",
            decimals: 1,
            observationSource: "practitioner-entered" as const,
          },
        ],
      }),
    );

    const beaClientId = randomUUID();
    await adminQuery(
      `insert into public.clients (id, studio_id, name) values ($1, $2, $3)`,
      [beaClientId, studio.studioId, "Client Bea"],
    );
    const beaSessionId = randomUUID();
    const beaBlockId = randomUUID();
    await adminQuery(
      `insert into public.sessions (id, studio_id, client_id, practitioner_id, modality)
       values ($1, $2, $3, $4, 'electrolysis')`,
      [beaSessionId, studio.studioId, beaClientId, studio.practitionerId],
    );
    await adminQuery(
      `insert into public.session_blocks (id, studio_id, session_id)
       values ($1, $2, $3)`,
      [beaBlockId, studio.studioId, beaSessionId],
    );
    await asDb(studio.userId, (db) =>
      recordSetupGroup(db, {
        sessionId: beaSessionId,
        clientId: beaClientId,
        blockId: beaBlockId,
        machineId,
        modeKey: "galvanic",
        groupKey: null,
        newGroupRef: "g1",
        channels: [],
        readings: [
          {
            stageKey: null,
            fieldKey: "current",
            value: { kind: "value", value: 410 },
            nativeUnit: "µA",
            decimals: 0,
            observationSource: "practitioner-entered",
          },
          {
            stageKey: null,
            fieldKey: "duration",
            value: { kind: "value" as const, value: 300 },
            nativeUnit: "s",
            decimals: 1,
            observationSource: "practitioner-entered" as const,
          },
        ],
      }),
    );

    const forAna = await asDb(studio.userId, (db) =>
      latestRecordedSetup(db, studio.studioId, studio.clientId, ANOTHER_VISIT),
    );
    expect(forAna.ok).toBe(true);
    if (!forAna.ok) return;
    expect(forAna.value.map((r) => r.fieldKey).sort()).toEqual([
      "current",
      "duration",
    ]);
    expect(
      forAna.value.find((r) => r.fieldKey === "current")!.value,
      "Ana's panel showed another client's reading",
      // A NUMBER, not the text the SQL emits: toReading parses value_numeric
      // once and carries the machine's precision separately in `decimals`.
      // The ::text cast in latest_setup_for_client exists so the exact decimal
      // survives JSON on the way here, not to change that contract - the new
      // RPC path returning the SAME shape as the old PostgREST select is
      // exactly what makes this swap safe.
    ).toMatchObject({ kind: "value", value: 70 });
    expect(forAna.value[0]!.blockId).toBe(ana.blockId);

    const forBea = await asDb(studio.userId, (db) =>
      latestRecordedSetup(db, studio.studioId, beaClientId, ANOTHER_VISIT),
    );
    expect(forBea.ok).toBe(true);
    if (!forBea.ok) return;
    expect(forBea.value[0]!.value).toMatchObject({ kind: "value", value: 410 });
    expect(forBea.value[0]!.blockId).toBe(beaBlockId);
  });

  it("does NOT offer a SOFT-DELETED block as next-visit guidance", async () => {
    const studio = await seedStudio("e2e-softdel");
    const machineId = await registerSynthetic(studio, "Room 1");

    const kept = await seedSession(studio);
    await asDb(studio.userId, (db) =>
      recordSetupGroup(db, {
        sessionId: kept.sessionId,
        clientId: studio.clientId,
        blockId: kept.blockId,
        machineId,
        modeKey: "galvanic",
        groupKey: null,
        newGroupRef: "g1",
        channels: [],
        readings: [
          {
            stageKey: null,
            fieldKey: "current",
            value: { kind: "value", value: 60 },
            nativeUnit: "µA",
            decimals: 0,
            observationSource: "practitioner-entered",
          },
          {
            stageKey: null,
            fieldKey: "duration",
            value: { kind: "value" as const, value: 300 },
            nativeUnit: "s",
            decimals: 1,
            observationSource: "practitioner-entered" as const,
          },
        ],
      }),
    );

    const removed = await seedSession(studio);
    await asDb(studio.userId, (db) =>
      recordSetupGroup(db, {
        sessionId: removed.sessionId,
        clientId: studio.clientId,
        blockId: removed.blockId,
        machineId,
        modeKey: "galvanic",
        groupKey: null,
        newGroupRef: "g1",
        channels: [],
        readings: [
          {
            stageKey: null,
            fieldKey: "current",
            value: { kind: "value", value: 999 },
            nativeUnit: "µA",
            decimals: 0,
            observationSource: "practitioner-entered",
          },
          {
            stageKey: null,
            fieldKey: "duration",
            value: { kind: "value" as const, value: 300 },
            nativeUnit: "s",
            decimals: 1,
            observationSource: "practitioner-entered" as const,
          },
        ],
      }),
    );

    await adminQuery(
      `update public.session_blocks set deleted_at = now() where id = $1`,
      [removed.blockId],
    );

    const prior = await asDb(studio.userId, (db) =>
      latestRecordedSetup(db, studio.studioId, studio.clientId, ANOTHER_VISIT),
    );
    expect(prior.ok).toBe(true);
    if (!prior.ok) return;

    expect(
      prior.value[0]?.blockId,
      "a retired block was offered as next-visit guidance",
    ).toBe(kept.blockId);
    expect(
      prior.value.find((r) => r.fieldKey === "current")!.value,
    ).toMatchObject({ kind: "value", value: 60 });

    const survived = await adminQuery(
      `select count(*)::int as n from public.treatment_setup_readings
        where session_block_id = $1`,
      [removed.blockId],
    );
    expect(survived.rows[0].n).toBe(2);
  });

  it("returns nothing for a client in ANOTHER studio, even to a member of both", async () => {
    const mine = await seedStudio("e2e-scope-mine");
    const other = await seedStudio("e2e-scope-other");
    const machineId = await registerSynthetic(mine, "Room 1");
    const block = await seedSession(mine);
    await asDb(mine.userId, (db) =>
      recordSetupGroup(db, {
        sessionId: block.sessionId,
        clientId: mine.clientId,
        blockId: block.blockId,
        machineId,
        modeKey: "galvanic",
        groupKey: null,
        newGroupRef: "g1",
        channels: [],
        readings: READINGS,
      }),
    );

    const out = await asDb(mine.userId, (db) =>
      latestRecordedSetup(db, mine.studioId, other.clientId, ANOTHER_VISIT),
    );
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.value).toEqual([]);
  });

  it("returns nothing to a NON-MEMBER asking about a studio's client", async () => {
    const target = await seedStudio("e2e-scope-target");
    const stranger = await seedStudio("e2e-scope-stranger");
    const machineId = await registerSynthetic(target, "Room 1");
    const block = await seedSession(target);
    await asDb(target.userId, (db) =>
      recordSetupGroup(db, {
        sessionId: block.sessionId,
        clientId: target.clientId,
        blockId: block.blockId,
        machineId,
        modeKey: "galvanic",
        groupKey: null,
        newGroupRef: "g1",
        channels: [],
        readings: READINGS,
      }),
    );

    const leaked = await asDb(stranger.userId, (db) =>
      latestRecordedSetup(db, target.studioId, target.clientId, ANOTHER_VISIT),
    );
    expect(leaked.ok).toBe(true);
    if (!leaked.ok) return;
    expect(leaked.value, "a non-member read another studio's setup").toEqual([]);
  });
});

describe("MPX-03 · NEXT-VISIT retrieval returns one coherent prior setup", () => {
  it("returns the most recent block's whole group, not a mixture of visits", async () => {
    const studio = await seedStudio("e2e-next");
    const id = await registerSynthetic(studio, "Room 1");

    const first = await seedSession(studio);
    await asDb(studio.userId, (db) =>
      recordSetupGroup(db, {
        sessionId: first.sessionId,
        clientId: studio.clientId,
        blockId: first.blockId,
        machineId: id,
        modeKey: "galvanic",
        groupKey: null,
        newGroupRef: "g1",
        channels: [],
        readings: [
          {
            stageKey: null,
            fieldKey: "current",
            value: { kind: "value", value: 80 },
            nativeUnit: "µA",
            decimals: 0,
            observationSource: "practitioner-entered",
          },
          {
            stageKey: null,
            fieldKey: "duration",
            value: { kind: "value" as const, value: 300 },
            nativeUnit: "s",
            decimals: 1,
            observationSource: "practitioner-entered" as const,
          },
        ],
      }),
    );

    const second = await seedSession(studio);
    await asDb(studio.userId, (db) =>
      recordSetupGroup(db, {
        sessionId: second.sessionId,
        clientId: studio.clientId,
        blockId: second.blockId,
        machineId: id,
        modeKey: "galvanic",
        groupKey: null,
        newGroupRef: "g1",
        channels: [],
        readings: READINGS,
      }),
    );

    const prior = await asDb(studio.userId, (db) =>
      latestRecordedSetup(db, studio.studioId, studio.clientId, ANOTHER_VISIT),
    );
    expect(prior.ok).toBe(true);
    if (!prior.ok) return;

    expect(new Set(prior.value.map((r) => r.blockId)).size).toBe(1);
    expect(prior.value[0]!.blockId).toBe(second.blockId);
    expect(prior.value.map((r) => r.fieldKey).sort()).toEqual([
      "current",
      "duration",
    ]);

    const firstStill = await adminQuery(
      `select value_numeric::text as v from public.treatment_setup_readings
        where session_block_id = $1 and field_key = 'current'`,
      [first.blockId],
    );
    expect(firstStill.rows[0].v).toBe("80");
  });

  it("renders into the next-visit view the panel shows, with units and provenance", async () => {
    const studio = await seedStudio("e2e-next-view");
    const id = await registerSynthetic(studio, "Room 1");
    const { blockId, sessionId } = await seedSession(studio);
    await asDb(studio.userId, (db) =>
      recordSetupGroup(db, {
        sessionId: sessionId,
        clientId: studio.clientId,
        blockId,
        machineId: id,
        modeKey: "galvanic",
        groupKey: null,
        newGroupRef: "g1",
        channels: [2],
        readings: READINGS,
      }),
    );

    const prior = await asDb(studio.userId, (db) =>
      latestRecordedSetup(db, studio.studioId, studio.clientId, ANOTHER_VISIT),
    );
    if (!prior.ok) throw new Error("expected a prior setup");

    const view = priorSetupView(
      {
        profileId: prior.value[0]!.profileId,
        profileVersion: prior.value[0]!.profileVersion,
        modeKey: prior.value[0]!.modeKey,
        recordedAt: prior.value[0]!.recordedAt,
        sessionId: prior.value[0]!.blockId,
        groups: [
          {
            groupId: prior.value[0]!.groupKey,
            channels: prior.value[0]!.channels,
            readings: Object.fromEntries(
              prior.value.map((r) => [r.fieldKey, r.value]),
            ),
          },
        ],
      },
      CAT,
    );
    expect("unavailable" in view).toBe(false);
    if ("unavailable" in view) return;

    expect(view.machine).toBe("Synthetic E2E Demo");
    expect(view.modeLabel).toBe("Galvanic");
    expect(view.renderedAgainstHistoricalVersion).toBe(false);
    expect(view.groups[0]!.channels).toEqual([2]);
    const rows = new Map(view.groups[0]!.rows.map((r) => [r.key, r]));
    expect(rows.get("current")!.unit).toBe("µA");
    expect(rows.get("current")!.display).toBe("120");
    expect(rows.get("duration")!.display).toBe("300.5");
  });

  it("and the chart shows that model's native fields for entry", async () => {
    const groups = nativeFieldGroups(SYNTH, SYNTH.modes[0]!);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.fields.map((f) => [f.label, f.unit])).toEqual([
      ["Current", "µA"],
      ["Time", "s"],
    ]);
  });

  it("a studio with no history gets an empty prior setup, not an error", async () => {
    const studio = await seedStudio("e2e-next-none");
    const prior = await asDb(studio.userId, (db) =>
      latestRecordedSetup(db, studio.studioId, studio.clientId, ANOTHER_VISIT),
    );
    expect(prior.ok && prior.value).toEqual([]);
  });
});

describe("MPX-03 · the adapter itself is not lying", () => {
  it("surfaces a database refusal as an error, never as empty data", async () => {
    const studio = await seedStudio("e2e-adapter");
    const { blockId, sessionId } = await seedSession(studio);
    const out = await asDb(studio.userId, (db) =>
      recordSetupGroup(db, {
        sessionId: sessionId,
        clientId: studio.clientId,
        blockId,
        machineId: "00000000-0000-0000-0000-000000000000",
        modeKey: "galvanic",
        groupKey: null,
        newGroupRef: "g1",
        channels: [],
        readings: READINGS,
      }),
    );
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error).toMatch(/unknown machine/i);
  });

  it("a persistence failure reaches the store as PersistenceUnavailableError", async () => {
    const studio = await seedStudio("e2e-adapter-store");
    await expect(
      asDb(studio.userId, (db) =>
        createDatabaseStore(db, () => "not-a-uuid").read({
          studioId: studio.studioId,
          practitionerId: "not-a-uuid",
        }),
      ),
    ).rejects.toBeInstanceOf(PersistenceUnavailableError);
  });
});

describe("naming a RETIRED unit", () => {
  it("is still named after retirement, while being absent from the picker", async () => {
    const studio = await seedStudio("retired-name");
    const machineId = await registerSynthetic(studio, "Room 1 retired");

    const before = await asDb(studio.userId, (db) =>
      listStudioDevices(db, studio.studioId),
    );
    expect(
      before.devices.map((d) => d.deviceId),
      "the unit must be offered before it is retired",
    ).toContain(machineId);

    await asUser(studio.userId, (q) =>
      q(`select public.retire_studio_machine($1)`, [machineId]),
    );

    const after = await asDb(studio.userId, (db) =>
      listStudioDevices(db, studio.studioId),
    );
    expect(
      after.devices.map((d) => d.deviceId),
      "a retired unit must never reach the picker",
    ).not.toContain(machineId);

    const named = await asDb(studio.userId, (db) =>
      machinesByIds(db, studio.studioId, [machineId]),
    );
    expect(named.ok).toBe(true);
    if (!named.ok) return;
    expect(named.value).toHaveLength(1);
    expect(named.value[0]!.displayName).toBe("Room 1 retired");
    expect(
      named.value[0]!.retiredAt,
      "and it reports that it IS retired, so the wording can say so",
    ).not.toBeNull();
  });

  it("names only units of the CALLER's studio, retired or not", async () => {
    const mine = await seedStudio("retired-name-mine");
    const theirs = await seedStudio("retired-name-theirs");
    const hers = await registerSynthetic(theirs, "Their room");
    await asUser(theirs.userId, (q) =>
      q(`select public.retire_studio_machine($1)`, [hers]),
    );

    const named = await asDb(mine.userId, (db) =>
      machinesByIds(db, mine.studioId, [hers]),
    );
    expect(named.ok).toBe(true);
    if (!named.ok) return;
    expect(named.value, "another studio's unit is not nameable here").toEqual([]);
  });

  it("an empty id list performs no query and returns nothing", async () => {
    const studio = await seedStudio("retired-name-none");
    const named = await asDb(studio.userId, (db) =>
      machinesByIds(db, studio.studioId, []),
    );
    expect(named.ok).toBe(true);
    if (!named.ok) return;
    expect(named.value).toEqual([]);
  });
});

describe("0223 · guidance never offers the session on screen back as history", () => {
  it("returns the EARLIER visit's setup, not the one being charted", async () => {
    const studio = await seedStudio("prior-excl");
    const machineId = await asDb(studio.userId, (db) =>
      registerStudioMachine(db, {
        studioId: studio.studioId,
        profileId: SYNTH.profileId,
        profileVersion: SYNTH.version,
        displayName: "Room 1",
        installedOptions: [],
      }),
    ).then((r) => (r.ok ? r.value : ""));
    expect(machineId).not.toBe("");

    const first = await seedSession(studio);
    await asDb(studio.userId, (db) =>
      recordSetupGroup(db, {
        sessionId: first.sessionId,
        clientId: studio.clientId,
        blockId: first.blockId,
        machineId,
        modeKey: "galvanic",
        groupKey: null,
        newGroupRef: "g1",
        channels: [],
        readings: [
          {
            stageKey: null,
            fieldKey: "current",
            value: { kind: "value", value: 111 },
            nativeUnit: "µA",
            decimals: 0,
            observationSource: "practitioner-entered",
          },
          {
            stageKey: null,
            fieldKey: "duration",
            value: { kind: "value" as const, value: 300 },
            nativeUnit: "s",
            decimals: 1,
            observationSource: "practitioner-entered" as const,
          },
        ],
      }),
    );

    const todaySessionId = randomUUID();
    const todayBlockId = randomUUID();
    await adminQuery(
      `insert into public.sessions (id, studio_id, client_id, practitioner_id, modality)
       values ($1, $2, $3, $4, 'electrolysis')`,
      [todaySessionId, studio.studioId, studio.clientId, studio.practitionerId],
    );
    await adminQuery(
      `insert into public.session_blocks (id, studio_id, session_id)
       values ($1, $2, $3)`,
      [todayBlockId, studio.studioId, todaySessionId],
    );
    await asDb(studio.userId, (db) =>
      recordSetupGroup(db, {
        sessionId: todaySessionId,
        clientId: studio.clientId,
        blockId: todayBlockId,
        machineId,
        modeKey: "galvanic",
        groupKey: null,
        newGroupRef: "g1",
        channels: [],
        readings: [
          {
            stageKey: null,
            fieldKey: "current",
            value: { kind: "value", value: 222 },
            nativeUnit: "µA",
            decimals: 0,
            observationSource: "practitioner-entered",
          },
          {
            stageKey: null,
            fieldKey: "duration",
            value: { kind: "value" as const, value: 300 },
            nativeUnit: "s",
            decimals: 1,
            observationSource: "practitioner-entered" as const,
          },
        ],
      }),
    );

    const asSeenToday = await asDb(studio.userId, (db) =>
      latestRecordedSetup(db, studio.studioId, studio.clientId, todaySessionId),
    );
    expect(asSeenToday.ok).toBe(true);
    if (!asSeenToday.ok) return;
    expect(
      asSeenToday.value[0]?.value,
      "today's own capture was offered back as Previous treatment",
    ).toMatchObject({ kind: "value", value: 111 });
    expect(asSeenToday.value[0]?.blockId).toBe(first.blockId);

    const asSeenFromVisitOne = await asDb(studio.userId, (db) =>
      latestRecordedSetup(db, studio.studioId, studio.clientId, first.sessionId),
    );
    expect(asSeenFromVisitOne.ok).toBe(true);
    if (!asSeenFromVisitOne.ok) return;
    expect(asSeenFromVisitOne.value[0]?.value).toMatchObject({
      kind: "value",
      value: 222,
    });
  });

  it("returns NOTHING when the only capture is the one being charted", async () => {
    const studio = await seedStudio("prior-excl-only");
    const machineId = await asDb(studio.userId, (db) =>
      registerStudioMachine(db, {
        studioId: studio.studioId,
        profileId: SYNTH.profileId,
        profileVersion: SYNTH.version,
        displayName: "Room 1",
        installedOptions: [],
      }),
    ).then((r) => (r.ok ? r.value : ""));

    const only = await seedSession(studio);
    await asDb(studio.userId, (db) =>
      recordSetupGroup(db, {
        sessionId: only.sessionId,
        clientId: studio.clientId,
        blockId: only.blockId,
        machineId,
        modeKey: "galvanic",
        groupKey: null,
        newGroupRef: "g1",
        channels: [],
        readings: [
          {
            stageKey: null,
            fieldKey: "current",
            value: { kind: "value", value: 333 },
            nativeUnit: "µA",
            decimals: 0,
            observationSource: "practitioner-entered",
          },
          {
            stageKey: null,
            fieldKey: "duration",
            value: { kind: "value" as const, value: 300 },
            nativeUnit: "s",
            decimals: 1,
            observationSource: "practitioner-entered" as const,
          },
        ],
      }),
    );

    const guidance = await asDb(studio.userId, (db) =>
      latestRecordedSetup(db, studio.studioId, studio.clientId, only.sessionId),
    );
    expect(guidance.ok).toBe(true);
    if (!guidance.ok) return;
    expect(
      guidance.value,
      "a first visit was shown its own capture as Previous treatment",
    ).toEqual([]);

    const fromElsewhere = await asDb(studio.userId, (db) =>
      latestRecordedSetup(db, studio.studioId, studio.clientId, ANOTHER_VISIT),
    );
    expect(fromElsewhere.ok).toBe(true);
    if (!fromElsewhere.ok) return;
    expect(fromElsewhere.value[0]?.value).toMatchObject({
      kind: "value",
      value: 333,
    });
  });
});
