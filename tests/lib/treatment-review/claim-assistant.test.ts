import { expect, it } from "vitest";
import { claimAssistantInput, claimHighlight } from "@/lib/treatment-review/claim-assistant";
import { demoClaim } from "@/lib/treatment-review/claims";

it("keeps the insurer notice out of ordinary draft requests", () => {
  const data = claimAssistantInput({ ...demoClaim, reason: "sample notice" });
  expect(data.issue).toBe("");
  expect(data.gaps).toEqual(["diagnosis", "codes", "approval"]);
  expect(claimHighlight({ focus: 1, reason: "records" }, data.gaps, false)).toBeNull();
  expect(claimHighlight({ focus: 1, reason: "unclear" }, data.gaps, false)).toEqual({focus: 1, followUp: null});
});
it("pairs an insurer notice with a fixed review action only", () => {
  const data = claimAssistantInput({ ...demoClaim, status: "denied", reason: "Records needed" });
  expect(data.issue).toBe("Records needed");
  expect(data.gaps[0]).toBe("reason");
  expect(claimHighlight({focus: 0, reason: "records"}, data.gaps, true)?.followUp).toContain("notice");
});
it.each([null, {focus: 0, reason: "__proto__"}, {focus: 1, reason: "records"},
  {focus: 0, reason: "records", code: "invented"}, {focus: -1, reason: "coding"}])("rejects invalid model output", value => {
  expect(claimHighlight(value, ["chart"], true)).toBeNull();
});
it("drafts only verified chart facts and excludes notice text, diagnoses and area names", () => {
  const { draft } = claimAssistantInput({ ...demoClaim, status: "denied", reason: "invented data" });
  expect(draft).toContain("reconsider");
  expect(draft).toContain("45 minutes");
  expect(draft).toContain("2 areas");
  expect(draft).not.toMatch(/invented data|Chin|Upper lip/);
  for (const chart of [null, { done: false, minutes: 45, areas: ["Chin"] },
    { done: true, minutes: null, areas: ["Chin"] }, { done: true, minutes: 12, areas: [] }]) {
    expect(claimAssistantInput({ ...demoClaim, snapshot: { chart, approval: null } }).draft).toBeNull();
  }
  expect(claimAssistantInput({ ...demoClaim, status: "closed" }).draft).toBeNull();
});
