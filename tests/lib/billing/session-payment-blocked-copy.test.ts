import { describe, expect, it } from "vitest";
import { plainCardBlock } from "@/lib/billing/session-payment-blocked-copy";
import { NO_CARD_ON_FILE_REASON } from "@/lib/billing/session-payment-types";

describe("plainCardBlock", () => {
  it("turns each technical card blocking reason into what is wrong and what to do", () => {
    const cases: Array<[string, string]> = [
      ["Session is not linked to a confirmed appointment. Freeform-session payments are not supported in v1.",
        "This chart is not linked to an appointment. Check out from the appointment on the Dashboard or Calendar."],
      ["Appointment is not completed (current status: confirmed). Mark the appointment complete before preparing a session payment.",
        "The visit is not finished yet. Use Checkout to finish it and take payment."],
      ["Appointment is not completed (current status: cancelled). Mark the appointment complete before preparing a session payment.",
        "This appointment was cancelled, so there is nothing to check out."],
      ["Appointment is not completed (current status: no_show). Mark the appointment complete before preparing a session payment.",
        "This appointment was marked no-show, so there is nothing to check out."],
      ["Session has not started yet. A session payment cannot be prepared until the session is in progress.",
        "This visit has not started yet. Checkout opens once it starts."],
      [NO_CARD_ON_FILE_REASON, "This client has no saved card. Take cash or e-transfer, or ask them to add a card in their portal."],
      ["Card authorization is not signed. Ask the client to open their portal and sign card authorization before a session payment can be prepared.",
        "The client has not signed the card authorization. Ask them to sign it in their portal."],
      ["Card authorization on file is out of date. Ask the client to open their portal and sign the updated card authorization before a session payment can be prepared.",
        "The client's card authorization is out of date. Ask them to sign the new one in their portal."],
      ["Client must re-sign the current card authorization for the card on file.",
        "The client's card authorization is out of date. Ask them to sign the new one in their portal."],
      ["Card authorization template is not configured. Set it up in Settings before preparing a session payment.",
        "Card payments need a card authorization form. Set one up in Settings."],
      ["Studio payment settings are not configured. Complete Stripe onboarding in Settings before preparing a session payment.",
        "Card payments are not set up. Finish Stripe setup in Settings."],
      ["Studio is missing a Stripe connected account. Complete Stripe onboarding in Settings.",
        "Card payments are not set up. Finish Stripe setup in Settings."],
      ["A session payment attempt is already prepared for this session (status: ready). Cancel it before preparing another.",
        "A card charge is already waiting for this visit. Confirm or cancel it below."],
    ];
    for (const [reason, plain] of cases) expect(plainCardBlock([reason])).toEqual([plain]);
  });

  it("keeps a reason it does not know, drops duplicates and never shows a raw status code", () => {
    expect(plainCardBlock(["Card authorization could not be verified. Refresh and try again."])).toEqual(["Card authorization could not be verified. Refresh and try again."]);
    expect(plainCardBlock([
      "Studio payment settings are not configured. Complete Stripe onboarding in Settings before preparing a session payment.",
      "Studio is missing a Stripe connected account. Complete Stripe onboarding in Settings.",
    ])).toHaveLength(1);
    for (const line of plainCardBlock(["Appointment is not completed (current status: weird_state). Mark the appointment complete before preparing a session payment."])) {
      expect(line).not.toMatch(/_|current status|v1|—/);
    }
  });
});
