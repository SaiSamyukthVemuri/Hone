import { describe, expect, it, vi } from "vitest";
import { chartingViewForPage } from "@/lib/charting/page-view";
const stored = (v: unknown) => vi.fn(async () => ({ full_name: "Avery Example", charting_view: v }));
describe("the presentation preference on an authorized chart", () => {
  it("honours the personal New view preference outside the machine rollout", async () => {
    const read = stored("new");
    expect(await chartingViewForPage({ rolloutOn: false, readMetadata: read })).toEqual({ toggleVisible: true, view: "new" });
    expect(read).toHaveBeenCalledTimes(1);
  });
  it("rollout on shows the toggle and honours the stored choice", async () => {
    expect(await chartingViewForPage({ rolloutOn: true, readMetadata: stored("new") })).toEqual({ toggleVisible: true, view: "new" });
    expect(await chartingViewForPage({ rolloutOn: true, readMetadata: stored("current") })).toEqual({ toggleVisible: true, view: "current" });
  });
  it("nothing stored, something unexpected stored, or a failed read all mean Current (with the toggle still shown)", async () => {
    for (const read of [async () => undefined, async () => ({}), stored("NEW"), stored(7), async () => { throw new Error("down"); }]) {
      expect(await chartingViewForPage({ rolloutOn: true, readMetadata: read })).toEqual({ toggleVisible: true, view: "current" });
    }
  });
});
