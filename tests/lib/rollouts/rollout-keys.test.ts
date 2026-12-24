import { describe, expect, it } from "vitest";
import { ADMIN_ROLLOUTS, adminRollout, parseRolloutKey } from "@/lib/rollouts/rollout-keys";

describe("the admin rollout allow-list", () => {
  it("lists exactly the charting, Machines, tax and commission rollouts, in that order", () => {
    expect(ADMIN_ROLLOUTS.map((r) => r.key)).toEqual(["charting_new_view_xcell", "machine_switches", "studio_taxes", "commissions"]);
  });
  it("accepts only a listed key, spelled exactly; anything else is refused", () => {
    expect(parseRolloutKey("charting_new_view_xcell")).toBe("charting_new_view_xcell");
    expect(parseRolloutKey("machine_switches")).toBe("machine_switches");
    for (const v of ["", "MACHINE_SWITCHES", "machine_switches ", "front_desk", "split_payments", "studio_taxes ", "charting_new_view_xcell,machine_switches", null, undefined, 1, ["machine_switches"]]) {
      expect(parseRolloutKey(v), String(v)).toBeNull();
    }
  });
  it("the charting rollout offers Off, Pilot and All; the Machines rollout only Off and Pilot", () => {
    expect(adminRollout("charting_new_view_xcell").modes).toEqual(["off", "pilot", "all"]);
    expect(adminRollout("studio_taxes").modes).toEqual(["off", "all"]);
    expect(adminRollout("machine_switches").modes).toEqual(["off", "pilot"]);
  });
});
