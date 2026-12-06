import { describe, expect, it } from "vitest";
import { NEEDS_ATTENTION_COMPACT_COUNT } from "@/app/(app)/dashboard/needs-attention-panel";
describe("Needs Attention panel interaction contract", () => {
  it("starts compact", () => {
    expect(NEEDS_ATTENTION_COMPACT_COUNT).toBe(6);
  });
});
