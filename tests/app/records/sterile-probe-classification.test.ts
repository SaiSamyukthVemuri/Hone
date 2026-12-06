import { describe, expect, it } from "vitest";
import { isValidProbeOptionKey, PROBE_OPTIONS } from "@/lib/probes";
describe("the isValidProbeOptionKey predicate backs #1/#2 accept/reject", () => {
  it("accepts every catalog key and rejects unknown / empty / free text", () => {
    for (const o of PROBE_OPTIONS) {
      expect(isValidProbeOptionKey(o.key)).toBe(true);
    }
    expect(isValidProbeOptionKey("")).toBe(false);
    expect(isValidProbeOptionKey("probe")).toBe(false);
    expect(isValidProbeOptionKey("../../etc")).toBe(false);
    expect(isValidProbeOptionKey("sterex-gold-two-piece-f3-short-EVIL")).toBe(false);
  });
});
