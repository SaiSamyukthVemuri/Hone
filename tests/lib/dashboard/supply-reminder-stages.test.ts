import { describe, expect, it } from "vitest";
import { buildDashboardTodo, type BuildDashboardTodoInput } from "@/lib/dashboard/todo-model";
import { applyDismissals, resolvedStudioDismissalKeys, studioIdentity } from "@/lib/dashboard/needs-attention-visibility";
import type { StoredDismissal } from "@/lib/dashboard/attention-dismissal";
import { buildNeedsAttention } from "@/lib/dashboard/needs-attention-model";

const EXPIRY = "2026-07-13";
const base: Omit<BuildDashboardTodoInput, "supplies" | "todayLocal"> = {
  assistant: { items: [], hasItems: false, totalFound: 0 },
  metrics: { reviewedSessions: 0, incompleteRecords: 0, missingProbeLots: 0, aftercareNotMarked: 0, recordsMissingDetails: 0 },
  studio: { isOwner: true, intakesAwaitingReviewCount: 0, activeServicesCount: 3, paymentStatus: { hasAccount: true, onboardingCompleted: true, payoutsEnabled: true } },
};
const needsOn = (today: string, expiry = EXPIRY) =>
  buildNeedsAttention({
    assistant: base.assistant,
    intakesAwaitingReview: [],
    todo: buildDashboardTodo({ ...base, todayLocal: today, supplies: [{ id: "s1", item_description: "Probes", manufacturer_name: "Maker", expiry_date: expiry }] }),
  });
const shown = (today: string, stored: StoredDismissal[], expiry?: string) =>
  applyDismissals(needsOn(today, expiry), stored, new Set()).shown.studioItems.map((i) => i.reason);
const dismissOn = (today: string): StoredDismissal => studioIdentity(needsOn(today).studioItems[0])!;

describe("dismissing one stage of a sterile item reminder hides that stage only", () => {
  it("Expires soon: stays hidden while it expires soon, then Expires today and Expired show", () => {
    const stored = [dismissOn("2026-07-01")];
    expect(shown("2026-07-01", stored)).toEqual([]);
    expect(shown("2026-07-12", stored)).toEqual([]);
    expect(shown("2026-07-13", stored)).toEqual(["Expires today"]);
    expect(shown("2026-07-14", stored)).toEqual(["Expired"]);
  });
  it("Expires today: Expired still shows the next day", () => {
    const stored = [dismissOn("2026-07-13")];
    expect(shown("2026-07-13", stored)).toEqual([]);
    expect(shown("2026-07-14", stored)).toEqual(["Expired"]);
  });
  it("Expired: does not come back every day", () => {
    const stored = [dismissOn("2026-07-14")];
    expect(shown("2026-07-14", stored)).toEqual([]);
    expect(shown("2026-08-30", stored)).toEqual([]);
  });
  it("a corrected expiry date starts the stages again", () => {
    expect(shown("2026-07-14", [dismissOn("2026-07-14")], "2026-07-10")).toEqual(["Expired"]);
  });
  it("a dismissal saved before stages existed (the date alone) hides no stage", () => {
    const old = [{ itemKey: "supply_expiry:s1", instanceToken: EXPIRY }];
    expect(shown("2026-07-01", old)).toEqual(["Expires soon"]);
    expect(shown("2026-07-13", old)).toEqual(["Expires today"]);
    expect(shown("2026-07-14", old)).toEqual(["Expired"]);
  });
  it("a stored dismissal is kept while the item is still listed, at any stage", () => {
    expect(resolvedStudioDismissalKeys(needsOn("2026-07-14"), [dismissOn("2026-07-01")])).toEqual([]);
  });
});
