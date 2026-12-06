import { describe, expect, it } from "vitest";
import { isActionFailure } from "@/lib/actions/action-result";

describe("isActionFailure: only an explicit failure counts as a failure", () => {
  it("is true for { ok: false, error: <string> }", () => {
    expect(isActionFailure({ ok: false, error: "Only the studio owner can change prices." })).toBe(true);
    expect(isActionFailure({ ok: false, error: "" }), "an empty sentence is still an explicit failure").toBe(true);
  });

  it("is false for a success result", () => {
    expect(isActionFailure({ ok: true })).toBe(false);
    expect(isActionFailure({ ok: true, value: 3 })).toBe(false);
  });

  it("is false for undefined and null (an old server that has not deployed results yet)", () => {
    expect(isActionFailure(undefined)).toBe(false);
    expect(isActionFailure(null)).toBe(false);
  });

  it("is false for { ok: false } with no error sentence (nothing to show, so it cannot be reported as a failure)", () => {
    expect(isActionFailure({ ok: false })).toBe(false);
    expect(isActionFailure({ ok: false, error: 42 })).toBe(false);
    expect(isActionFailure({ ok: false, error: null })).toBe(false);
  });

  it("is false for the old pre-result return shapes", () => {
    expect(isActionFailure({ error: "old shape message" })).toBe(false);
    expect(isActionFailure({ success: false })).toBe(false);
    expect(isActionFailure({})).toBe(false);
    expect(isActionFailure("failed")).toBe(false);
    expect(isActionFailure(false)).toBe(false);
    expect(isActionFailure(0)).toBe(false);
  });

  it("does not throw on any of them (reading result.ok on undefined would)", () => {
    for (const v of [undefined, null, 0, "", true, [], {}]) expect(() => isActionFailure(v)).not.toThrow();
  });
});
