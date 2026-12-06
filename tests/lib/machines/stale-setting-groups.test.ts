import { describe, expect, it } from "vitest";

import {
  addGroup,
  firstGroup,
  highestOrdinal,
  recordedGroupsMoved,
} from "@/lib/machines/setting-groups";

describe("the second tab's collision, step by step", () => {
  it("both tabs independently derive the SAME next identity", () => {
    const recorded = ["g1"];
    const tabOneDraft = recorded.map((id) => ({ id, recorded: true, channels: [], values: {} }));
    const tabTwoDraft = recorded.map((id) => ({ id, recorded: true, channels: [], values: {} }));

    const tabOne = addGroup(tabOneDraft, highestOrdinal(tabOneDraft) + 1);
    const tabTwo = addGroup(tabTwoDraft, highestOrdinal(tabTwoDraft) + 1);

    expect(tabOne.map((g) => g.id)).toEqual(["g1", "g2"]);
    expect(
      tabTwo.map((g) => g.id),
      "the two tabs minted different identities, so there is nothing to guard",
    ).toEqual(["g1", "g2"]);
  });

  it("so after the first tab saves, the second tab's save is REFUSED", () => {
    const tabTwoExpected = ["g1"];
    const nowRecorded = ["g1", "g2"];

    expect(
      recordedGroupsMoved(tabTwoExpected, nowRecorded),
      "tab two's save would have filed its g2 as a REVISION of tab one's",
    ).toBe(true);
  });

  it("and the empty-setup case collides the same way on g1", () => {
    const tabOne = firstGroup();
    const tabTwo = firstGroup();
    expect(tabOne[0]!.id).toBe("g1");
    expect(tabTwo[0]!.id).toBe("g1");
    expect(recordedGroupsMoved([], ["g1"])).toBe(true);
  });

  it("CONTROL: an UNCHANGED set is not refused", () => {
    expect(recordedGroupsMoved(["g1"], ["g1"])).toBe(false);
    expect(recordedGroupsMoved([], [])).toBe(false);
    expect(recordedGroupsMoved(["g1", "g2"], ["g1", "g2"])).toBe(false);
  });

  it("CONTROL: order and duplicates are not changes", () => {
    expect(recordedGroupsMoved(["g2", "g1"], ["g1", "g2"])).toBe(false);
    expect(recordedGroupsMoved(["g1", "g1"], ["g1"])).toBe(false);
  });

  it("a REMOVED group counts as movement too", () => {
    expect(recordedGroupsMoved(["g1", "g2"], ["g1"])).toBe(true);
  });

  it("a RENAMED-SET of the same size is movement", () => {
    expect(recordedGroupsMoved(["g1", "g2"], ["g1", "g3"])).toBe(true);
  });
});
