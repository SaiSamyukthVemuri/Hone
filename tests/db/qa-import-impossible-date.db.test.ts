import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, closePool } from "./helpers/harness";
import { dropSynthStudio, seedSynthStudioA, type SynthStudio } from "./helpers/synth-fleet";
import { parseDateLoose, parseImportText, toMemoryInsertFields } from "@/lib/import/quick-import";

// QA-P7-01. confirmImportAction (app/(app)/settings/import/actions.ts) creates the
// clients first, then saves ALL imported treatment memories in one insert. One
// impossible date in the paste (31/04/2024) reaches Postgres as '2024-04-31'.
// The single insert fails, so every client's imported history is lost while the
// clients stay, and a re-import skips those clients as duplicates.

let S: SynthStudio;
beforeEach(async () => {
  S = await seedSynthStudioA();
});
afterEach(async () => {
  if (S) await dropSynthStudio(S);
});
afterAll(async () => {
  await closePool();
});

describe("QA-P7-01: one impossible date in an import", () => {
  it("does not throw away every other row's treatment history", async () => {
    const paste = [
      "Client name,Email,Treatment area,Last visit date,Imported note",
      "Maya R,maya@x.example,Chin,12/11/2024,good response",
      "Maya R,maya@x.example,Upper lip,31/04/2024,typo in the old system",
      "Maya R,maya@x.example,Jawline,2024-10-02,tolerated well",
    ].join("\n");
    const parsed = parseImportText(paste);
    const batchId = (
      await adminQuery(`insert into public.import_batches (studio_id, source_type) values ($1,'other') returning id`, [S.studioId])
    ).rows[0].id as string;
    const memories = parsed.rows.map((r) => toMemoryInsertFields(r, "other")!);

    // The action's own shape: one multi-row insert for the whole batch.
    const cols = [
      "studio_id", "client_id", "import_batch_id", "source_type", "source_row_number",
      "occurred_on", "occurred_on_text", "treatment_area_text", "imported_note",
    ];
    const values: unknown[] = [];
    const tuples = memories.map((m, i) => {
      values.push(
        S.studioId, S.clientId, batchId, m.source_type, m.source_row_number,
        m.occurred_on, m.occurred_on_text, m.treatment_area_text, m.imported_note,
      );
      const ph = cols.map((_, j) => "$" + String(i * cols.length + j + 1));
      return "(" + ph.join(",") + ")";
    });
    const res = await adminQuery(
      "insert into public.imported_treatment_memories (" + cols.join(",") + ") values " + tuples.join(","),
      values,
    )
      .then(() => ({ ok: true as const, code: null as string | null }))
      .catch((e) => ({ ok: false as const, code: (e as { code?: string }).code ?? null }));
    const saved = (
      await adminQuery(`select count(*)::int n from public.imported_treatment_memories where import_batch_id=$1`, [batchId])
    ).rows[0].n as number;

    expect({ res, saved, badDateParsedAs: parseDateLoose("31/04/2024") }).toEqual({
      res: { ok: true, code: null },
      saved: 3,
      badDateParsedAs: null,
    });
  });

  it("an impossible date of birth does not block every client in the paste", async () => {
    const dob = parseDateLoose("2023-02-29");
    const res = await adminQuery(
      `insert into public.clients (id, studio_id, name, date_of_birth) values ($1,$2,'Ana Diaz',$3::date), ($4,$2,'Jordan Lee',null)`,
      [randomUUID(), S.studioId, dob, randomUUID()],
    )
      .then(() => "ok")
      .catch((e) => (e as { code?: string }).code ?? "error");
    expect({ dob, res }).toEqual({ dob: null, res: "ok" });
  });
});
