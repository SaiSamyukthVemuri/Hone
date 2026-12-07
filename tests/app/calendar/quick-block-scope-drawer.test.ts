import { describe, expect, it, vi } from "vitest";
import { quickBlockScopeFor } from "@/lib/calendar/block-scope";

// HON-48 F1 (held for Sam's rule): the quick block drawer says whom a new block
// applies to under practitioner capacity. Synthetic names.

vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} }),
}));
vi.mock("@/app/(app)/calendar/calendar-block-actions", () => ({ createCalendarTimedBlockAction: vi.fn() }));

const NAMES = { "p-ana": "Synthetic Ana", "p-bo": "Synthetic Bo" };

describe("quickBlockScopeFor", () => {
  it("capacity off gives no scope", () => {
    expect(quickBlockScopeFor({ names: undefined, isOwner: true, currentPractitionerId: "p-ana", currentPractitionerName: "Synthetic Ana" })).toBeUndefined();
    expect(quickBlockScopeFor({ names: undefined, isOwner: false, currentPractitionerId: "p-bo", currentPractitionerName: "Synthetic Bo" })).toBeUndefined();
  });

  it("a non-owner gets their own time only", () => {
    expect(quickBlockScopeFor({ names: NAMES, isOwner: false, currentPractitionerId: "p-bo", currentPractitionerName: "Bo fallback" })).toEqual({ kind: "self", name: "Synthetic Bo" });
  });

  it("the owner chooses from the active roster with nothing preselected", () => {
    expect(quickBlockScopeFor({ names: NAMES, isOwner: true, currentPractitionerId: "p-ana", currentPractitionerName: "Synthetic Ana" })).toEqual({
      kind: "choose",
      options: [{ id: "p-ana", name: "Synthetic Ana" }, { id: "p-bo", name: "Synthetic Bo" }],
      defaultValue: "",
    });
  });
});
