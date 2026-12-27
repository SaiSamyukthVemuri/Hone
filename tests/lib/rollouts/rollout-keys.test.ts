import { describe, expect, it } from "vitest";
import { ADMIN_ROLLOUTS, adminRollout, parseRolloutKey } from "@/lib/rollouts/rollout-keys";

describe("the admin rollout allow-list", () => {
  it("lists only Front Desk: Machines, xCell and taxes are for every studio since 0575", () => {
    expect(ADMIN_ROLLOUTS.map((r) => r.key)).toEqual(["front_desk"]);
  });
  it("accepts only the listed key, spelled exactly; anything else is refused", () => {
    expect(parseRolloutKey("front_desk")).toBe("front_desk");
    for (const v of ["", "FRONT_DESK", "front_desk ", "charting_new_view_xcell", "machine_switches", "studio_taxes", "deposit_payments", "split_payments", null, undefined, 1, ["front_desk"]]) {
      expect(parseRolloutKey(v), String(v)).toBeNull();
    }
  });
  it("Front Desk offers only Off and Pilot", () => {
    expect(adminRollout("front_desk").modes).toEqual(["off", "pilot"]);
  });
  it("Front Desk says that it grants no seat, invites nobody, and what Off does to a receptionist who has one", () => {
    expect(adminRollout("front_desk").description).toMatch(/grants no seat and invites nobody.*already have a seat lose access until it is on again/);
  });
});
