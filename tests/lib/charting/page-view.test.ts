import { describe, expect, it, vi } from "vitest";
import { chartingViewForPage } from "@/lib/charting/page-view";
const stored = (v: unknown) => vi.fn(async () => ({ full_name: "Avery Example", charting_view: v }));
describe("the presentation preference on an authorized chart", () => {
  it("honours the personal New view preference outside the machine rollout", async () => {
    const read = stored("new");
    expect(await chartingViewForPage(read)).toBe("new");
    expect(read).toHaveBeenCalledTimes(1);
  });
  it("honours the existing preference key for Classic", async () => {
    expect(await chartingViewForPage(stored("current"))).toBe("current");
  });
  it("an absent, malformed or unreadable preference starts in Classic", async () => {
    for (const read of [async () => undefined, async () => ({}), stored("NEW"), stored(7), async () => { throw new Error("down"); }]) {
      expect(await chartingViewForPage(read)).toBe("current");
    }
  });
});
