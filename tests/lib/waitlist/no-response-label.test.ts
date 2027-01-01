import { describe, expect, it } from "vitest";
import { STATUS_LABEL, actionAvailability, statusMeaning } from "@/lib/waitlist/admission-model";
import { describeInvitation, type InvitationFacts } from "@/lib/waitlist/invitation-history";

const NOW = Date.parse("2026-12-20T12:00:00Z");
const facts = (over: Partial<InvitationFacts>): InvitationFacts => ({
  invitationId: "i1", issuedAt: "2026-12-10T12:00:00Z", expiresAt: "2026-12-12T12:00:00Z",
  redeemedAt: null, expiredAt: null, releasedAt: null, declinedAt: null, ...over,
});
const outcome = (over: Partial<InvitationFacts>) => describeInvitation(facts(over), "UTC", NOW).outcome;

describe("an invitation that lapsed without an answer reads No response", () => {
  it("whether or not the studio has recorded that it ran out", () => {
    expect(outcome({ expiredAt: "2026-12-13T09:00:00Z" })).toBe("No response");
    expect(outcome({})).toBe("No response");
    expect(STATUS_LABEL.expired).toBe("No response");
    expect(statusMeaning("invited", { invitationElapsed: true, invitationRedeemed: false })).toMatch(/^No response\./);
  });
  it("a declined, withdrawn, used or open one never does", () => {
    expect(outcome({ declinedAt: "2026-12-11T09:00:00Z" })).toBe("Declined");
    expect(outcome({ releasedAt: "2026-12-11T09:00:00Z" })).toBe("Released without a recorded reason");
    expect(outcome({ redeemedAt: "2026-12-11T09:00:00Z" })).toBe("Link used");
    expect(outcome({ expiresAt: "2026-12-22T12:00:00Z" })).toBe("Open");
    expect(STATUS_LABEL.released).toBe("Released");
    for (const context of [{ invitationElapsed: false, invitationRedeemed: false }, { invitationElapsed: true, invitationRedeemed: true }, { invitationFactsUnknown: true }]) {
      expect(statusMeaning("invited", context)).not.toContain("No response");
    }
  });
  it("a refused action still reads as a sentence", () => {
    expect(actionAvailability("claim", "expired")).toMatchObject({ reason: "Only a waiting entry can be claimed. This one is expired." });
  });
});
