import { describe, expect, it } from "vitest";
import { SMS_SKIP_REASONS } from "@/lib/sms/delivery-ledger";
import {
  TOLLFREE_WAITLIST_SKIP_REASON,
  TOLLFREE_WAITLIST_SMS_SWITCH,
  isTollFreeSender,
  waitlistSmsBlockedForSender,
} from "@/lib/sms/tollfree-waitlist-block";

describe("which senders count as toll-free", () => {
  it("every North American toll-free prefix, in any common spelling", () => {
    for (const n of ["+18446320010", "+1 844 632 0010", "+1 (844) 632-0010", "+18005550100", "+18335550100", "+18555550100", "+18665550100", "+18775550100", "+18885550100"]) {
      expect(isTollFreeSender(n), n).toBe(true);
    }
  });
  it("geographic Canadian and US numbers, and malformed values, are not", () => {
    for (const n of ["+16045550100", "+14165550100", "+12125550100", "+15550001111", "18446320010", "+1844632001", ""]) {
      expect(isTollFreeSender(n), n).toBe(false);
    }
  });
});

describe("the block", () => {
  it("applies to a toll-free From number and to any Messaging Service, and to nothing else", () => {
    expect(waitlistSmsBlockedForSender({ TWILIO_FROM_NUMBER: "+18446320010" })).toBe(true);
    expect(waitlistSmsBlockedForSender({ TWILIO_MESSAGING_SERVICE_SID: `MG${"1".repeat(32)}`, TWILIO_FROM_NUMBER: "+16045550100" })).toBe(true);
    expect(waitlistSmsBlockedForSender({ TWILIO_FROM_NUMBER: "+16045550100" })).toBe(false);
    expect(waitlistSmsBlockedForSender({})).toBe(false);
  });
  it(`is lifted only by ${TOLLFREE_WAITLIST_SMS_SWITCH}=lifted`, () => {
    expect(waitlistSmsBlockedForSender({ TWILIO_FROM_NUMBER: "+18446320010", [TOLLFREE_WAITLIST_SMS_SWITCH]: "lifted" })).toBe(false);
    for (const v of ["true", "Lifted", " lifted", "allow"]) {
      expect(waitlistSmsBlockedForSender({ TWILIO_FROM_NUMBER: "+18446320010", [TOLLFREE_WAITLIST_SMS_SWITCH]: v }), v).toBe(true);
    }
  });
  it("its skip reason is in the ledger's closed vocabulary and fits the 0206 slug shape", () => {
    expect(SMS_SKIP_REASONS).toContain(TOLLFREE_WAITLIST_SKIP_REASON);
    expect(TOLLFREE_WAITLIST_SKIP_REASON).toMatch(/^[a-z][a-z0-9_]{2,63}$/);
  });
});
