import { beforeEach, describe, expect, it, vi } from "vitest";
type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({
  clients: [] as Row[],
  batches: [] as Row[],
  memories: [] as Row[],
  memoryFailures: 0,
  batchCompleteFails: false,
  batchCompleteZeroRows: false,
  loseResponse: false,
}));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({
    practitioner: { id: "p1", active: true, role: "owner", user_id: "u1" },
    studio: { id: "s1" },
  }),
}));
vi.mock("@/lib/import/operator-assist", async (orig) => ({ ...(await orig<object>()), isImportOperator: async () => true }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from(table: string) {
      expect(table).toBe("clients");
      return { select: () => ({ eq: async () => ({ data: [...db.clients], error: null }) }) };
    },
    rpc: async (name: string, args: { p_batch: string; p_digest: string; p_clients: Row[]; p_memories: Row[]; p_warnings: number }) => {
      expect(name).toBe("commit_quick_import_once");
      const prior = db.batches.find(row => row.id === args.p_batch);
      if (prior) return prior.digest === args.p_digest ? { data: prior.receipt } : { error: { code: "HN409" } };
      if (!args.p_clients.length) return { data: { empty: true } };
      if (db.memoryFailures > 0) {
        db.memoryFailures--;
        return { error: { code: "XX000" } };
      }
      if (db.batchCompleteFails || db.batchCompleteZeroRows) return { error: { code: "P0001" } };
      const receipt = { positions: args.p_clients.map(row => row.position), memories: args.p_memories.length, warnings: args.p_warnings };
      db.batches.push({ id: args.p_batch, completed_at: new Date().toISOString(), digest: args.p_digest, receipt });
      db.clients.push(...args.p_clients);
      db.memories.push(...args.p_memories);
      if (db.loseResponse) { db.loseResponse = false; return { error: { code: "57014" } }; }
      return { data: receipt };
    },
  }),
}));
const CSV = "client_name,email,treatment_area\nSynthetic One,one@example.test,Upper lip\nSynthetic Two,two@example.test,Chin";
const reset = () => Object.assign(db, { clients: [], batches: [], memories: [], memoryFailures: 0, batchCompleteFails: false, batchCompleteZeroRows: false, loseResponse: false });
beforeEach(() => reset());
describe("confirmImportAction on interrupted transactions", () => {
  it("a happy import creates the clients, their memories, and marks the batch completed", async () => {
    const { confirmImportAction } = await import("@/app/(app)/settings/import/actions");
    const r = await confirmImportAction(CSV, "other", "first");
    expect(r.ok).toBe(true);
    expect(db.clients).toHaveLength(2);
    expect(db.memories).toHaveLength(2);
    expect(db.batches[0].completed_at).toBeTruthy();
    expect(db.batches[0].voided_at).toBeUndefined();
  });
  it("reports all date errors in preview, refuses direct confirm, and imports the corrected paste", async () => {
    const text = [
      "Client name,Email,Date of birth,Treatment area,Last visit date",
      "Synthetic One,one@example.test,2023-02-29,Upper lip,31/04/2024",
      "Synthetic Two,two@example.test,1996-02-29,Chin,2024-06-31",
    ].join("\n");
    const { previewImportAction, confirmImportAction } = await import("@/app/(app)/settings/import/actions");
    const refusal = {
      ok: false,
      dateErrors: [
        { rowNumber: 1, field: "date_of_birth" },
        { rowNumber: 1, field: "last_visit_date" },
        { rowNumber: 2, field: "last_visit_date" },
      ],
    };
    expect(await previewImportAction(text)).toMatchObject(refusal);
    expect(await confirmImportAction(text, "other")).toMatchObject(refusal);
    expect(db.batches).toEqual([]);
    expect(db.clients).toEqual([]);
    expect(db.memories).toEqual([]);

    const corrected = text.replace("2023-02-29", "").replace("31/04/2024", "30/04/2024").replace("2024-06-31", "2024-06-30");
    expect(await previewImportAction(corrected)).toMatchObject({ ok: true });
    expect(await confirmImportAction(corrected, "other", "fixed")).toMatchObject({ ok: true });
    expect(db.clients).toMatchObject([
      { date_of_birth: null },
      { date_of_birth: "1996-02-29" },
    ]);
    expect(db.memories).toMatchObject([
      { occurred_on: "2024-04-30", occurred_on_text: null },
      { occurred_on: "2024-06-30", occurred_on_text: null },
    ]);
    expect(db.batches[0].completed_at).toBeTruthy();
  });
  it.each([
    [6902, "one history failure", () => { db.memoryFailures = 1; }],
    [6903, "two history failures", () => { db.memoryFailures = 2; }],
    [6904, "failed completion", () => { db.batchCompleteFails = true; }],
    [6905, "zero-row completion", () => { db.batchCompleteZeroRows = true; }],
  ] as const)("[seed %i] %s leaves no orphan clients and a retry restores all histories", async (seed, _fault, fail) => {
    const { confirmImportAction } = await import("@/app/(app)/settings/import/actions");
    fail();
    const run = () => confirmImportAction(CSV, "other", String(seed));
    do {
      expect(await run()).toMatchObject({ ok: false });
      expect([db.batches, db.clients, db.memories]).toEqual([[], [], []]);
    } while (db.memoryFailures);
    db.batchCompleteFails = db.batchCompleteZeroRows = false;
    expect(await run()).toMatchObject({ ok: true, summary: { clientsCreated: 2, memoriesCreated: 2 } });
    expect(db.memories.map(memory => memory.client_id)).toEqual(db.clients.map(client => client.id));
    expect(db.batches).toHaveLength(1);
    expect(db.batches[0].completed_at).toBeTruthy();
  });

  it("[seed 6906] a lost response still returns the first receipt after the plan now skips every client", async () => {
    const { confirmImportAction } = await import("@/app/(app)/settings/import/actions");
    const run = () => confirmImportAction(CSV, "other", "6906");
    db.loseResponse = true;
    expect((await run()).ok).toBe(false);
    expect(await run()).toMatchObject({ ok: true, summary: { clientsCreated: 2, memoriesCreated: 2, duplicatesSkipped: 0 } });
    expect((await confirmImportAction(CSV.replace("Chin", "Leg"), "other", "6906")).ok).toBe(false);
    expect((await confirmImportAction(CSV, "other")).ok).toBe(false);
    expect([db.batches.length, db.clients.length, db.memories.length]).toEqual([1, 2, 2]);
  });
});

it("[seed 6901] two matching imports write one batch, two clients and two histories", async () => {
  const { replayPair } = await import("../../../helpers/replay");
  const { confirmImportAction } = await import("@/app/(app)/settings/import/actions");
  const [a, b] = await replayPair(() => confirmImportAction(CSV, "other", "6901"));
  expect(db.batches).toHaveLength(1);
  expect(db.clients).toHaveLength(2);
  expect(db.memories).toHaveLength(2);
  expect(a).toMatchObject({ ok: true });
  expect(b).toEqual(a);
});
