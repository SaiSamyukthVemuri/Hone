import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pickPreClientWatchPlanSource } from "@/lib/sessions/clinical-summary";
function read(rel: string): string {
  return readFileSync(join(process.cwd(), rel), "utf8");
}
const MIGRATION = read(
  "supabase/migrations/0084_practitioner_default_machine_frequency.sql",
);
describe("machine frequency: tap toggle with a sticky last-used default", () => {
  it("migration 0084 is additive and nullable (no backfill, old rows unaffected)", () => {
    expect(MIGRATION).toMatch(
      /add column if not exists default_machine_frequency text/,
    );
    expect(MIGRATION).toMatch(/default_machine_frequency is null/);
    expect(MIGRATION).not.toMatch(/not null/i);
    expect(MIGRATION).not.toMatch(/update public\./);
    expect(MIGRATION).not.toMatch(/drop column/);
  });
});
type Candidate = {
  id: string;
  started_at: string;
  record_status: string | null;
  next_session_note?: string | null;
};
const NEWER = "2026-03-10T10:00:00Z";
const OLDER = "2026-01-10T10:00:00Z";
function blocksMap(
  entries: Array<[string, Array<{ caution_for_next_session: boolean; caution_note: string | null }>]>,
) {
  return new Map(entries);
}
describe("pickPreClientWatchPlanSource", () => {
  it("a newer charted session WITHOUT notes does not hide older guidance", () => {
    const newerCharted: Candidate = {
      id: "new",
      started_at: NEWER,
      record_status: "draft",
      next_session_note: null,
    };
    const olderWithNote: Candidate = {
      id: "old",
      started_at: OLDER,
      record_status: "draft",
      next_session_note: "Start lower on upper lip.",
    };
    expect(
      pickPreClientWatchPlanSource([newerCharted, olderWithNote], blocksMap([])),
    ).toBe(olderWithNote);
  });
  it("the newest session WITH a note wins over older ones", () => {
    const a: Candidate = {
      id: "a",
      started_at: NEWER,
      record_status: "draft",
      next_session_note: "newest plan",
    };
    const b: Candidate = {
      id: "b",
      started_at: OLDER,
      record_status: "draft",
      next_session_note: "older plan",
    };
    expect(pickPreClientWatchPlanSource([a, b], blocksMap([]))).toBe(a);
  });
  it("area-level caution data qualifies a session even without a note", () => {
    const newerEmpty: Candidate = {
      id: "new",
      started_at: NEWER,
      record_status: "draft",
      next_session_note: null,
    };
    const olderCaution: Candidate = {
      id: "old",
      started_at: OLDER,
      record_status: "draft",
      next_session_note: null,
    };
    const map = blocksMap([
      ["old", [{ caution_for_next_session: true, caution_note: null }]],
    ]);
    expect(pickPreClientWatchPlanSource([newerEmpty, olderCaution], map)).toBe(
      olderCaution,
    );
  });
  it("whitespace-only notes do not qualify; no content anywhere returns null", () => {
    const a: Candidate = {
      id: "a",
      started_at: NEWER,
      record_status: "draft",
      next_session_note: "   ",
    };
    const b: Candidate = {
      id: "b",
      started_at: OLDER,
      record_status: "draft",
      next_session_note: null,
    };
    expect(pickPreClientWatchPlanSource([a, b], blocksMap([]))).toBeNull();
  });
});
