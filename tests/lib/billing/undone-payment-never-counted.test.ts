import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// An undone payment keeps its row, so every reader of the table must leave closed rows out. Only the history line reads them.
const HISTORY = "lib/billing/undone-payments.ts";
// Finds the visit a correction belongs to. It reads no money, and the database refuses to correct a closed row.
const VISIT_ONLY = "app/(app)/appointment-settlement-actions.ts";
const LIST_ONLY = "lib/dashboard/other-money-forms.ts";
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const at = path.join(dir, name);
    return statSync(at).isDirectory() ? files(at) : /\.tsx?$/.test(name) ? [at] : [];
  });

describe("readers of recorded payments", () => {
  const readers = ["app", "lib", "components"].flatMap(files).filter((f) => readFileSync(f, "utf8").includes('"appointment_settlements"'));
  it("are the known ones", () => {
    expect(readers.sort()).toEqual([
      VISIT_ONLY,
      "app/(app)/calendar/edit-appointment-actions.ts",
      "app/(app)/clients/[id]/_profile/tabs/session-timeline-data.ts",
      "lib/billing/appointment-settlement.ts",
      "lib/billing/owner-recorded-payment-receipts.ts",
      HISTORY,
      LIST_ONLY,
      "lib/dashboard/unpaid-attention.ts",
      "lib/finance/statement-money-read.ts",
      "lib/practice-finance/repository.ts",
    ]);
  });
  it.each(readers.filter((f) => ![HISTORY, LIST_ONLY, VISIT_ONLY].includes(f)))("%s counts live records only", (file) => {
    const source = readFileSync(file, "utf8");
    expect(source).toContain('.is("superseded_at", null)');
    for (const read of source.split('.from("appointment_settlements")').slice(1)) {
      expect(read.split(".from(")[0]).toContain('.is("superseded_at", null)');
    }
  });
});
