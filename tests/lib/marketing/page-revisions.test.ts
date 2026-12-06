import { describe, expect, it } from "vitest";
import { PAGE_REVISIONS } from "@/lib/marketing/page-revisions";
const code = (s: string) => s.replace(/^\s*\/\/.*$/gm, "");
describe("item 15: the shown revision date is a real, pinned constant", () => {
  it("every date is a valid ISO calendar date and none is in the future", () => {
    for (const [p, d] of Object.entries(PAGE_REVISIONS)) {
      expect(d, p).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      const t = Date.parse(`${d}T00:00:00Z`);
      expect(Number.isFinite(t), p).toBe(true);
      expect(new Date(t).toISOString().slice(0, 10), p).toBe(d);
      expect(t, p).toBeLessThanOrEqual(Date.now());
    }
  });
});
