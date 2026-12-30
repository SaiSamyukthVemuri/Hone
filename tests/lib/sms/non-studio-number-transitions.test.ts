import { describe, expect, it } from "vitest";
import {
  chooseStartReply,
  decideStart,
  decideStop,
  sharedNumberReach,
  smsSendVerdict,
  stopBlocks,
  type SenderKeywordFacts,
  type SmsConsentPurpose,
} from "@/lib/sms/consent-ledger";
import { sharedNumberStaysSilent, stopSender } from "@/lib/sms/shared-number-hold";

const shared = "+16045550100";
const canada = "+16045550101";
const us = "+18885550102";
const client = "+14165550103";
const config = { TWILIO_FROM_NUMBER: shared, HONE_SMS_SHARED_NUMBER_HOLD_UNTIL: "2027-01-24" };
const before = new Date("2027-01-24T07:59:59Z");
const after = new Date("2027-01-24T08:00:00Z");
const stopped = (sender: string | null, restored = false): SenderKeywordFacts => ({
  sender,
  lastStopAt: "2026-12-28T15:00:00Z",
  lastStartAt: restored ? "2026-12-28T16:00:00Z" : null,
});
const both: SmsConsentPurpose[] = ["appointment_confirmations", "appointment_reminders"];
const keyword = (to: string) => ({
  messageSid: "sample",
  senderPhone: client,
  studioNumber: to,
  recordedMessageSids: new Set<string>(),
});

// W4 scope after receipt. These tests are independent of routing, carrier messages and database resolution.
describe.each([
  ["reserved", "+18005550104"],
  ["released", "+12125550105"],
  ["unassigned", "+16045550106"],
])("%s destination, distinct from every sending studio", (_, to) => {
  it.each([before, after])("keeps a STOP on its named destination, including when a different studio was also stopped, at %s", (now) => {
    const reach = sharedNumberReach(config, now);
    const number = stopSender(to, config, now);
    expect(number).toBe(to);
    expect(decideStop(keyword(to))).toEqual({ outcome: "recorded" });
    const isolated = [stopped(number)];
    expect(stopBlocks(isolated, to, reach)).toBe(true);
    for (const sender of [canada, us]) {
      for (const purpose of both) {
        const input = { sender, purpose, rowStopAt: isolated[0].lastStopAt };
        const facts = { phone: client, purposes: both, keywords: isolated, stampExplained: true, unwordedConsent: false };
        expect(smsSendVerdict(facts, input, reach)).toEqual({ ok: true });
        expect(smsSendVerdict({ ...facts, purposes: [] }, input, reach)).toEqual({ ok: false, reason: "no_consent_for_purpose" });
        for (const blocker of [sender, null]) {
          const keywords = [stopped(number, true), stopped(blocker)];
          expect(smsSendVerdict({ ...facts, keywords }, input, reach)).toEqual({ ok: false, reason: "stopped" });
        }
      }
    }
  });

  it("keeps shared-number safeguards during the transition", () => {
    const keywordAtDestination = [stopped(to)];
    expect(stopBlocks(keywordAtDestination, shared, sharedNumberReach(config, before))).toBe(true);
    expect(stopBlocks(keywordAtDestination, shared, sharedNumberReach(config, after))).toBe(false);
    expect(stopBlocks(keywordAtDestination, null, "over")).toBe(true);
    expect(stopSender(to, {}, before)).toBeNull();
    expect(stopBlocks(keywordAtDestination, us, sharedNumberReach({}, before))).toBe(true);
    expect(sharedNumberStaysSilent(shared, config, before)).toBe(true);
    expect(sharedNumberStaysSilent(to, config, before)).toBe(false);
  });

  it("neither starts another studio nor creates agreement on receipt or replay", () => {
    const ordinary = { ...keyword(to), agreedPurposes: [], keywords: [stopped(canada)] };
    expect(decideStart(ordinary)).toEqual({ outcome: "noop", restoredPurposes: [] });
    const repeat = { ...ordinary, recordedMessageSids: new Set(["sample"]) };
    expect(decideStop(repeat)).toEqual({ outcome: "duplicate" });
    expect(decideStart(repeat)).toEqual({ outcome: "duplicate", restoredPurposes: [] });
    expect(decideStart({ ...ordinary, keywords: [stopped(canada), stopped(to)] })).toEqual({
      outcome: "restored", restoredPurposes: [],
    });
    expect(stopBlocks([stopped(canada), stopped(to, true)], canada, "over")).toBe(true);
  });

  it("does not claim resumption when there is no eligible agreement", () => {
    const noEligible = { readBack: { resumes: false, stillBlocked: false }, waitlist: { resumed: false, emailOnly: false } };
    expect(chooseStartReply({ ...noEligible, outcome: "noop" })).toBe("none");
    expect(chooseStartReply({ ...noEligible, outcome: "duplicate" })).toBe("none");
    // This helper runs only for an assigned destination. W4 exits before choosing a reply.
    expect(chooseStartReply({ ...noEligible, outcome: "restored" })).toBe("still_blocked");
    expect(chooseStartReply({ ...noEligible, outcome: "restored", readBack: null })).toBe("none");
  });
});
