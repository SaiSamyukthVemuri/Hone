import { describe, expect, it } from "vitest";
import { draftSavedElsewhere } from "@/lib/note-drafts/saved-elsewhere";

// HON-130 (Insurance P3a): a restored draft is flagged when a note of its kind was saved after its last edit; it is never hidden by this helper.
const draft = (fields: { body?: string; areas?: string[] }) => ({ fields, savedAt: "2026-11-02T10:00:00Z" });
const note = (body: string, created_at: string, areas: string[] = []) => ({ body, areas, created_at });

describe("draftSavedElsewhere", () => {
  it("no note saved after the draft's last edit: no warning at all (an older note never flags it)", () => {
    expect(draftSavedElsewhere(draft({ body: "x" }), [note("x", "2026-11-02T09:59:59Z")], false)).toBeNull();
    expect(draftSavedElsewhere(draft({ body: "x" }), [], false)).toBeNull();
  });
  it("a newer note with the same body is a match, naming that note's time", () => {
    expect(draftSavedElsewhere(draft({ body: "Hello world" }), [note("Hello world", "2026-11-02T10:05:00Z")], false)).toEqual({ state: "match", at: "2026-11-02T10:05:00Z" });
  });
  it("whitespace and line-ending differences still match", () => {
    expect(draftSavedElsewhere(draft({ body: "Hello\r\n  world \n" }), [note("  Hello world", "2026-11-02T10:05:00Z")], false)?.state).toBe("match");
  });
  it("a newer note with a different body is only 'maybe'", () => {
    expect(draftSavedElsewhere(draft({ body: "Hello world" }), [note("something else", "2026-11-02T10:05:00Z")], false)).toEqual({ state: "maybe" });
  });
  it("for a kind that records areas, different areas are only 'maybe'; the same areas (any order or case) match; kinds without areas ignore them", () => {
    const n = note("body", "2026-11-02T10:05:00Z", ["Left cheek", "Chin"]);
    expect(draftSavedElsewhere(draft({ body: "body", areas: ["Chin"] }), [n], true)).toEqual({ state: "maybe" });
    expect(draftSavedElsewhere(draft({ body: "body", areas: ["chin", "left cheek"] }), [n], true)?.state).toBe("match");
    expect(draftSavedElsewhere(draft({ body: "body", areas: ["Chin"] }), [n], false)?.state).toBe("match");
  });
  it("an empty draft body never matches (it says 'maybe' when a newer note exists)", () => {
    expect(draftSavedElsewhere(draft({ body: "  " }), [note("", "2026-11-02T10:05:00Z")], false)).toEqual({ state: "maybe" });
  });
});
