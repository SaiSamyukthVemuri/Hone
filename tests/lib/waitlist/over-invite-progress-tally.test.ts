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
describe("an item skipped because its opening ended or filled is counted under its own reason (PD-P19-01)", () => {
  const skipped = (reason_class: string) => ({ state: "skipped", reason_class, issued_at: null });
  it("keeps filled and ended openings out of the reasonless 'not sent' count", () => {
    const t = tallyItems([skipped("opening_filled"), skipped("opening_filled"), skipped("opening_expired"), skipped("already_invited"), skipped("owner_stopped")]);
    expect(t).toMatchObject({ openingFilled: 2, openingEnded: 1, skipped: 1, stopped: 1 });
  });
});
