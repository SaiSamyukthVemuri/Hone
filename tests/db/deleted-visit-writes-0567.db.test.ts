import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminQuery, closePool, seedLegacyRecordStatus, seedSession, seedStudio, userQuery, type SeededStudio } from "./helpers/harness";

// 0567: assert_session_writable refuses a soft-deleted visit, so a stale tab cannot write to a visit someone deleted.
// Legacy finalized/void records keep price and plan editable (0119 decision 13): the helper gains no record_status check.

const REFUSED = "23514";
const NOT_WRITABLE = "Session not found or not writable by this practitioner.";
let A: SeededStudio;

beforeAll(async () => {
  A = await seedStudio("del-visit-0567");
});
afterAll(async () => {
  await closePool();
});

async function refusal(userId: string, sql: string, params: unknown[]): Promise<{ code?: string; message?: string } | null> {
  try {
    await userQuery(userId, sql, params);
    return null;
  } catch (e) {
    return { code: (e as { code?: string }).code, message: (e as Error).message };
  }
}

async function deletedVisit() {
  const s = await seedSession(A);
  await userQuery(A.userId, `select public.soft_delete_session($1,$2,$3)`, [s.sessionId, A.clientId, "synthetic removed in another tab"]);
  return s;
}

const session = async (id: string) =>
  (await adminQuery(`select price_paid_cents, next_session_note, treatment_plan_id, deleted_at, deleted_by, delete_reason from public.sessions where id = $1`, [id])).rows[0];
const liveEntries = async (sessionId: string) =>
  Number((await adminQuery(`select count(*)::int n from public.electrolysis_entries where session_id = $1 and deleted_at is null`, [sessionId])).rows[0].n);
const liveBlocks = async (sessionId: string) =>
  Number((await adminQuery(`select count(*)::int n from public.session_blocks where session_id = $1 and deleted_at is null`, [sessionId])).rows[0].n);

const PASS_SQL = `select * from public.add_electrolysis_pass(
  $1,$2,$3,$4::jsonb,$5,$6::text[],$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,
  $16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26)`;
const passArgs = (sessionId: string, blockId: string) => [
  sessionId, A.clientId, blockId, JSON.stringify({ block_name: "Main" }), "jaw", ["jaw"], null,
  null, "thermo", null, null, 1, null, null, JSON.stringify([]), null, null, null,
  null, null, null, null, null, null, null, null,
];
const CREATE_SQL = `select * from public.create_block_with_entry(
  $1,$2,$3::jsonb,$4::jsonb,$5::jsonb,$6,$7,$8::text[],$9,$10,$11,$12,$13,$14,$15::jsonb,
  $16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26)`;
const createArgs = (sessionId: string) => [
  sessionId, A.clientId, JSON.stringify({ block_name: "Main", mode: "thermo" }), JSON.stringify({}), JSON.stringify([]), true, "chin", ["chin"],
  null, null, "thermo", 1, null, null, JSON.stringify([]), null, null, null, null, null,
  null, null, null, null, null, null,
];

describe("0567: a deleted visit takes no write", () => {
  it("a live visit still takes a note and a pass (positive controls)", async () => {
    const { sessionId, blockId } = await seedSession(A);
    await userQuery(A.userId, `select public.set_next_session_note($1,$2,$3)`, [sessionId, A.clientId, "live visit note"]);
    expect((await session(sessionId)).next_session_note).toBe("live visit note");
    await userQuery(A.userId, PASS_SQL, passArgs(sessionId, blockId));
    expect(await liveEntries(sessionId)).toBe(1);
  });

  it("refuses a new pass on a deleted visit and writes nothing", async () => {
    const { sessionId, blockId } = await deletedVisit();
    const before = await liveEntries(sessionId);
    expect(await refusal(A.userId, PASS_SQL, passArgs(sessionId, blockId))).toEqual({ code: REFUSED, message: NOT_WRITABLE });
    expect(await liveEntries(sessionId)).toBe(before);
  });

  it("refuses a new area on a deleted visit and writes nothing", async () => {
    const { sessionId } = await deletedVisit();
    const before = await liveBlocks(sessionId);
    expect(await refusal(A.userId, CREATE_SQL, createArgs(sessionId))).toEqual({ code: REFUSED, message: NOT_WRITABLE });
    expect(await liveBlocks(sessionId)).toBe(before);
  });

  it("refuses a session field (the next-visit note) on a deleted visit", async () => {
    const { sessionId } = await deletedVisit();
    expect(await refusal(A.userId, `select public.set_next_session_note($1,$2,$3)`, [sessionId, A.clientId, "stale tab note"])).toEqual({ code: REFUSED, message: NOT_WRITABLE });
    expect((await session(sessionId)).next_session_note).toBeNull();
  });

  it("refuses a price on a deleted visit", async () => {
    const { sessionId } = await deletedVisit();
    expect(await refusal(A.userId, `select public.set_session_price($1,$2,$3)`, [sessionId, A.clientId, 9900])).toEqual({ code: REFUSED, message: NOT_WRITABLE });
    expect((await session(sessionId)).price_paid_cents).toBeNull();
  });

  it("refuses an area delete on a deleted visit and the area stays live", async () => {
    const { sessionId, blockId } = await deletedVisit();
    expect(await refusal(A.userId, `select public.soft_delete_session_block($1,$2,$3,$4)`, [sessionId, A.clientId, blockId, "synthetic stale area delete"])).toEqual({ code: REFUSED, message: NOT_WRITABLE });
    expect(await liveBlocks(sessionId)).toBe(1);
  });

  it("a delete retried after a lost reply still answers 'already removed' and changes nothing", async () => {
    const { sessionId } = await deletedVisit();
    const first = await session(sessionId);
    expect(await refusal(A.userId, `select public.soft_delete_session($1,$2,$3)`, [sessionId, A.clientId, "synthetic second press"])).toEqual({ code: REFUSED, message: "This session has already been removed." });
    const after = await session(sessionId);
    expect(after.deleted_at).toEqual(first.deleted_at);
    expect(after.delete_reason).toBe("synthetic removed in another tab");
  });

  it("a retried delete naming the wrong client gets the closed message, never 'already removed'", async () => {
    const { sessionId } = await deletedVisit();
    expect(await refusal(A.userId, `select public.soft_delete_session($1,$2,$3)`, [sessionId, "00000000-0000-0000-0000-000000000000", "synthetic wrong client"])).toEqual({ code: REFUSED, message: NOT_WRITABLE });
  });

  it("another studio's deleted visit gets the closed message, never 'already removed'", async () => {
    const B = await seedStudio("del-visit-0567-b");
    const { sessionId } = await seedSession(B);
    await userQuery(B.userId, `select public.soft_delete_session($1,$2,$3)`, [sessionId, B.clientId, "synthetic removed in studio B"]);
    expect(await refusal(A.userId, `select public.soft_delete_session($1,$2,$3)`, [sessionId, B.clientId, "synthetic probe from A"])).toEqual({ code: REFUSED, message: NOT_WRITABLE });
  });
});

describe("0567: legacy finalized and void records keep price and plan editable (decision 13)", () => {
  for (const status of ["finalized", "void"] as const) {
    it(`a legacy ${status} record takes a price and a plan`, async () => {
      const { sessionId } = await seedSession(A);
      await seedLegacyRecordStatus(sessionId, status);
      await userQuery(A.userId, `select public.set_session_price($1,$2,$3)`, [sessionId, A.clientId, 4200]);
      const plan = await adminQuery(`insert into public.treatment_plans (studio_id, client_id, status, name) values ($1,$2,'active','Synthetic plan') returning id`, [A.studioId, A.clientId]);
      await userQuery(A.userId, `select public.set_session_treatment_plan($1,$2,$3)`, [sessionId, A.clientId, plan.rows[0].id]);
      const row = await session(sessionId);
      expect(row.price_paid_cents).toBe(4200);
      expect(row.treatment_plan_id).toBe(plan.rows[0].id);
    });
    it(`a legacy ${status} record still refuses a clinical field (the 0119 trigger, unchanged)`, async () => {
      const { sessionId } = await seedSession(A);
      await seedLegacyRecordStatus(sessionId, status);
      const r = await refusal(A.userId, `select public.set_next_session_note($1,$2,$3)`, [sessionId, A.clientId, "edit a locked note"]);
      expect(r?.code).toBe(REFUSED);
      expect(r?.message).toMatch(/archived and read-only/);
    });
  }
});
