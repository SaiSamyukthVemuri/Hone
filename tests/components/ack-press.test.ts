import { describe, expect, it } from "vitest";
import { ACK_PRESS } from "@/components/ui/control-base";
describe("ACK_PRESS", () => {
  const classes = ACK_PRESS.split(/\s+/);
  it("every utility is an :active state, so it paints only while pressed", () => {
    expect(classes.length).toBeGreaterThan(0);
    for (const c of classes) expect(c.startsWith("active:"), c).toBe(true);
  });
});
