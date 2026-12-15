import { beforeEach, describe, expect, it, vi } from "vitest";
type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({
  clients: [] as Row[],
  batches: [] as Row[],
  memories: [] as Row[],
  clientError: null as string | null,
  memoryFailures: 0,
  batchCompleteFails: false,
  batchCompleteZeroRows: false,
  next: 1,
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
    from(table: "clients" | "import_batches" | "imported_treatment_memories") {
      const rows = table === "clients" ? db.clients : table === "import_batches" ? db.batches : db.memories;
      let op: "select" | "insert" | "update" = "select";
      let inserted: Row[] = [];
      let patch: Row = {};
      const filters: Array<(row: Row) => boolean> = [];
      const result = () => {
        if (op === "update") {
          inserted = rows.filter(row => filters.every(filter => filter(row)) && !(db.batchCompleteZeroRows && "completed_at" in patch));
          for (const row of inserted) Object.assign(row, patch);
        }
        return { data: op === "select" ? rows : inserted, error: (chain as { _err?: unknown })._err ?? null };
      };
      const chain: Record<string, unknown> = {
        select: () => chain,
        eq: (column: string, value: unknown) => {
          filters.push(row => row[column] === value);
          return chain;
        },
        is: (column: string) => {
          filters.push(row => row[column] == null);
          return chain;
        },
        not: (column: string) => {
          filters.push(row => row[column] != null);
          return chain;
        },
        insert: (v: Row | Row[]) => {
          op = "insert";
          const list = Array.isArray(v) ? v : [v];
          if (table === "import_batches" && list.some(row => row.id && rows.some(existing => existing.id === row.id))) {
            (chain as { _err?: unknown })._err = { code: "23505" };
            return chain;
          }
          if (table === "clients" && db.clientError) {
            (chain as { _err?: unknown })._err = { code: db.clientError };
            db.clientError = null;
            return chain;
          }
          if (table === "imported_treatment_memories" && db.memoryFailures > 0) {
            db.memoryFailures -= 1;
            inserted = [];
            (chain as { _err?: unknown })._err = { code: "XX000" };
            return chain;
          }
          inserted = list.map((r) => ({ ...r, id: r.id ?? `id${db.next++}` }));
          rows.push(...inserted);
          return chain;
        },
        update: (p: Row) => {
          op = "update";
          patch = p;
          if (table === "import_batches" && db.batchCompleteFails && "completed_at" in p) {
            (chain as { _err?: unknown })._err = { code: "XX000" };
            patch = {};
          }
          return chain;
        },
        single: () => {
          const { data, error } = result();
          return Promise.resolve({ data: data[0] ?? null, error });
        },
        maybeSingle: () => {
          const { data, error } = result();
          return Promise.resolve({ data: data[0] ?? null, error });
        },
        then: (f: (v: unknown) => unknown, r?: (e: unknown) => unknown) =>
          Promise.resolve(result()).then(f, r),
      };
      return chain;
    },
  }),
}));
const CSV = "client_name,email,treatment_area\nSynthetic One,one@example.test,Upper lip\nSynthetic Two,two@example.test,Chin";
const reset = () => Object.assign(db, { clients: [], batches: [], memories: [], clientError: null, memoryFailures: 0, batchCompleteFails: false, batchCompleteZeroRows: false, next: 1 });
beforeEach(() => reset());
describe("confirmImportAction on partial failure (today's behaviour)", () => {
  it("requires explicit review of a phone match and does not replay accepted clinical history", async () => {
    const text = "client_name,phone,treatment_area\nJordan Lee,416-555-0100,Chin\nRory Lee,416-555-0100,Upper lip";
    db.clients.push({ id: "jordan", name: "Jordan Lee", phone: "+1 (416) 555-0100", email: null, date_of_birth: null });
    const { previewImportAction, confirmImportAction } = await import("@/app/(app)/settings/import/actions");
    const preview = await previewImportAction(text);
    expect(preview.ok).toBe(true);
    if (!preview.ok) throw new Error("Could not preview the import");
    const token = preview.preview.identityReviewToken;
    expect(token).toMatch(/^[a-f0-9]{64}$/);
    expect(await confirmImportAction(text, "other")).toMatchObject({ ok: false });
    expect(db.batches).toHaveLength(0);
    expect(db.memories).toHaveLength(0);

    const sameSubmission = await Promise.all([
      confirmImportAction(text, "other", token ?? undefined),
      confirmImportAction(text, "other", token ?? undefined),
    ]);
    expect(sameSubmission.filter(result => result.ok)).toHaveLength(1);
    const imported = db.clients.slice(1);
    expect(imported.map(client => client.name)).toEqual(["Jordan Lee", "Rory Lee"]);
    expect(db.memories.map(memory => memory.client_id)).toEqual(imported.map(client => client.id));
    expect(await confirmImportAction(text, "other", token ?? undefined)).toMatchObject({ ok: false });
    expect(db.batches).toHaveLength(1);
    expect(db.memories).toHaveLength(2);
  });

  it.each([ ["40001", true], ["", false] ] as const)("retries a reviewed import only after a confirmed client insert rollback (%s)", async (code, mayRetry) => {
    const text = "client_name,phone,treatment_area\nJordan Lee,416-555-0100,Chin\nRory Lee,416-555-0100,Upper lip";
    db.clients.push({ id: "jordan", name: "Jordan Lee", phone: "+1 (416) 555-0100", email: null, date_of_birth: null });
    const { previewImportAction, confirmImportAction } = await import("@/app/(app)/settings/import/actions");
    const preview = await previewImportAction(text);
    if (!preview.ok || !preview.preview.identityReviewToken) throw new Error("Phone review is required");
    const token = preview.preview.identityReviewToken;
    db.clientError = code || "FETCH_ERROR";
    expect(await confirmImportAction(text, "other", token)).toMatchObject({ ok: false });
    expect(db.clients).toHaveLength(1);
    const retries = await Promise.all([
      confirmImportAction(text, "other", token),
      confirmImportAction(text, "other", token),
    ]);
    expect(retries.filter(result => result.ok)).toHaveLength(mayRetry ? 1 : 0);
    expect(db.batches).toHaveLength(1);
    expect(db.clients).toHaveLength(mayRetry ? 3 : 1);
    expect(db.memories).toHaveLength(mayRetry ? 2 : 0);
  });

  it("a happy import creates the clients, their memories, and marks the batch completed", async () => {
    const { confirmImportAction } = await import("@/app/(app)/settings/import/actions");
    const r = await confirmImportAction(CSV, "other");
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
    expect(await confirmImportAction(corrected, "other")).toMatchObject({ ok: true });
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
  it("when the memory insert fails twice: the batch is voided, the CLIENTS REMAIN, no memories exist, the answer is an error (rollback voids history only)", async () => {
    db.memoryFailures = 2;
    const { confirmImportAction } = await import("@/app/(app)/settings/import/actions");
    const r = await confirmImportAction(CSV, "other");
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.error).toContain("2 client(s) were created, but their imported treatment history could not be saved");
    expect(db.batches[0].voided_at).toBeTruthy();
    expect(db.batches[0].completed_at).toBeUndefined();
    expect(db.clients).toHaveLength(2);
    expect(db.memories).toHaveLength(0);
  });
  it("when the memory insert fails once: the single retry succeeds and the import completes", async () => {
    db.memoryFailures = 1;
    const { confirmImportAction } = await import("@/app/(app)/settings/import/actions");
    const r = await confirmImportAction(CSV, "other");
    expect(r.ok).toBe(true);
    expect(db.memories).toHaveLength(2);
  });
  it("a retry after a memory failure SKIPS the already-created clients as duplicates, so their history is never imported (lost partial-import history)", async () => {
    db.memoryFailures = 2;
    const { confirmImportAction } = await import("@/app/(app)/settings/import/actions");
    await confirmImportAction(CSV, "other");
    const again = await confirmImportAction(CSV, "other");
    expect(again.ok).toBe(false);
    expect(again.ok === false && again.error).toContain("Every row matched an existing client");
    expect(db.clients).toHaveLength(2);
    expect(db.memories).toHaveLength(0);
    expect(db.batches).toHaveLength(1);
  });
  it("when only the final completed_at update fails: the import is reported as NOT complete (with a do-not-rerun sentence), the data stays, and the batch is neither completed nor voided", async () => {
    db.batchCompleteFails = true;
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { confirmImportAction } = await import("@/app/(app)/settings/import/actions");
    const r = await confirmImportAction(CSV, "other");
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.error).toMatch(/could not be marked complete\. Do not run it again/);
    const line = String(log.mock.calls.at(-1)?.[0]);
    expect(line).toContain("import_batch_completion_mark_failed");
    expect(line).not.toMatch(/one@example|Synthetic/);
    log.mockRestore();
    expect(db.clients).toHaveLength(2);
    expect(db.memories).toHaveLength(2);
    expect(db.batches[0].completed_at).toBeUndefined();
    expect(db.batches[0].voided_at).toBeUndefined();
  });
  it("when the completed_at update matches ZERO rows (no error): treated as a failed completion mark, with the same sentence and a distinct 'no_rows' code in the log", async () => {
    db.batchCompleteZeroRows = true;
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { confirmImportAction } = await import("@/app/(app)/settings/import/actions");
    const r = await confirmImportAction(CSV, "other");
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.error).toMatch(/could not be marked complete\. Do not run it again/);
    const line = String(log.mock.calls.at(-1)?.[0]);
    expect(line).toContain("import_batch_completion_mark_failed");
    expect(line).toContain("no_rows");
    log.mockRestore();
    expect(db.batches[0].completed_at).toBeUndefined();
    expect(db.batches[0].voided_at).toBeUndefined();
  });
});
