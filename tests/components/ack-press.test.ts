
import { describe, expect, it } from "vitest";

import { ACK_PRESS } from "@/components/ui/control-base";

// HON-109: the pre-hydration press acknowledgement. It must stay a PRESS cue (CSS :active, a ring), never look like the spinner, and never gain a
// property that is unsafe on an arbitrary background (a fill, a scale, an opacity change: each makes a stacking context or hides a label).

describe("ACK_PRESS", () => {
  const classes = ACK_PRESS.split(/\s+/);
  it("every utility is an :active state, so it paints only while pressed", () => {
    expect(classes.length).toBeGreaterThan(0);
    for (const c of classes) expect(c.startsWith("active:"), c).toBe(true);
  });
});
