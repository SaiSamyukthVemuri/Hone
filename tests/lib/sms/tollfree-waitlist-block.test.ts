import { describe, expect, it } from "vitest";
import { SMS_SKIP_REASONS } from "@/lib/sms/delivery-ledger";
import {
  HONE_TOLLFREE_WAITLIST_BLOCKED_SENDER,
  TOLLFREE_WAITLIST_SKIP_REASON,
  TOLLFREE_WAITLIST_SMS_SWITCH,
  waitlistSmsBlockedForSender,
} from "@/lib/sms/tollfree-waitlist-block";

const MG = `MG${"1".repeat(32)}`;

describe("the block", () => {
  it("names exactly one sender", () => {
    expect(HONE_TOLLFREE_WAITLIST_BLOCKED_SENDER).toBe("+18446320010");
  });
  it("fires only when the From number the app sends with is that sender, in any spelling", () => {
    for (const from of ["+18446320010", " +18446320010 ", "+1 844 632 0010", "+1 (844) 632-0010"]) {
      expect(waitlistSmsBlockedForSender({ TWILIO_FROM_NUMBER: from }), from).toBe(true);
    }
  });
  it("does not fire for a Canadian local number, another toll-free number, or no sender", () => {
    for (const from of ["+16045550142", "+14165550100", "+18005550100", "+18445550100", "+18446320011", "", undefined]) {
      expect(waitlistSmsBlockedForSender({ TWILIO_FROM_NUMBER: from }), String(from)).toBe(false);
    }
  });
  it("does not fire on a Messaging Service SID: the app does not choose the number then", () => {
    expect(waitlistSmsBlockedForSender({ TWILIO_MESSAGING_SERVICE_SID: MG, TWILIO_FROM_NUMBER: "+16045550142" })).toBe(false);
    expect(waitlistSmsBlockedForSender({ TWILIO_MESSAGING_SERVICE_SID: MG, TWILIO_FROM_NUMBER: "+18446320010" })).toBe(false);
    expect(waitlistSmsBlockedForSender({ TWILIO_MESSAGING_SERVICE_SID: MG })).toBe(false);
  });
  it("an empty Messaging Service SID counts as unset, as it does on the send path", () => {
    expect(waitlistSmsBlockedForSender({ TWILIO_MESSAGING_SERVICE_SID: "", TWILIO_FROM_NUMBER: "+18446320010" })).toBe(true);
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
