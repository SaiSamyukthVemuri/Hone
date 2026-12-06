import { describe, expect, it } from "vitest";
import { tallyItems } from "@/lib/waitlist/over-invite-progress";

describe("batch progress tally", () => {
  const row = (state: string) => ({ state, reason_class: null, issued_at: null }) as never;
  it("counts claimed and pending items as waiting, and neither as sent", () => {
    const t = tallyItems([row("pending"), row("claimed"), row("claimed"), row("sent")]);
    expect(t.waiting).toBe(3);
    expect(t.sent).toBe(1);
  });
});
