import { expect, it, vi } from "vitest";
import {
  CHARGE_CONSENT_DETAILS, CHARGE_CONSENT_VERSION, chargeConsentGiven, chargeConsentLabel, chargeConsentValue,
  costsMore, OFFER_CONSENT_DETAILS, OFFER_CONSENT_VERSION, PLAN_CHANGE_CONSENT_VERSION, PLAN_CHANGE_DETAILS, planChangeConsentLabel, planChangeConsentValue, recordCheckoutConsents, recordPlanChangeConsent,
} from "@/lib/subscriptions/charge-consent";
import { PLAN_KEYS, PLANS } from "@/lib/subscriptions/plans";
import { savedPolicy } from "./helpers/saved-policy";

// Saved authorizations name this version. New words, a new price or a new plan: change the version and this table together.
it("the words of each version stay the words owners were given", () => {
  expect({ version: CHARGE_CONSENT_VERSION, labels: PLAN_KEYS.map((plan) => chargeConsentLabel(plan)), details: CHARGE_CONSENT_DETAILS }).toEqual({
    version: "checkout 2026-12-24",
    labels: [
      "I authorize Hone to charge my card $49 USD every month for the Solo plan, plus any tax that applies, until I cancel.",
      "I authorize Hone to charge my card $99 USD every month for the Studio plan, plus any tax that applies, until I cancel.",
    ],
    details:
      "Any tax that applies is added at checkout. Your subscription renews automatically every month, and we charge your card each time, " +
      "until you cancel. You can cancel at any time in Settings, Subscription, and keep full access until the end of your current paid billing period.",
  });
  const day = "January 24, 2027";
  expect({ version: PLAN_CHANGE_CONSENT_VERSION, labels: [planChangeConsentLabel("studio", "solo", day), planChangeConsentLabel("solo", "studio", day)], details: PLAN_CHANGE_DETAILS }).toEqual({
    version: "plan change 2026-12-24",
    labels: [
      "By confirming, you authorize Hone to charge your card $49 USD every month for the Solo plan, plus any tax that applies, starting January 24, 2027, until you cancel.",
      "I authorize Hone to charge my card $99 USD every month for the Studio plan, plus any tax that applies, starting January 24, 2027, until I cancel.",
    ],
    details:
      "There is no charge or credit today. Your subscription renews automatically every month, and we charge your card each time, " +
      "until you cancel. You can cancel at any time in Settings, Subscription, and keep full access until the end of your current paid billing period.",
  });
  expect(PLAN_KEYS.map((plan) => [PLANS[plan].currency, PLANS[plan].interval, PLANS[plan].unitAmount % 100])).toEqual([["usd", "month", 0], ["usd", "month", 0]]);
});

it("only the ticked box of this plan, with today's words, is an authorization", () => {
  expect(chargeConsentGiven(chargeConsentValue("solo"), "solo")).toBe(true);
  for (const value of [null, "", "on", "true", "solo", chargeConsentValue("studio"), "2026-01-01.solo", planChangeConsentValue("solo", "January 24, 2027")]) expect(chargeConsentGiven(value, "solo")).toBe(false);
});

it.each([
  ["an error", { data: null, error: { message: "x" } }], ["false", { data: false, error: null }],
  ["nothing", { data: null, error: null }], ["any other answer", { data: { id: "1" }, error: null }],
])("stops when the database answers with %s", async (_label, answer) => {
  const db = { ...savedPolicy(), rpc: vi.fn().mockResolvedValue(answer) };
  await expect(recordCheckoutConsents(db, { attempt: "a", user: "u", plan: "solo" })).rejects.toThrow("consent_not_recorded");
  await expect(recordPlanChangeConsent(db, { change: "c", user: "u", from: "studio", plan: "solo", startsOn: "January 24, 2027" })).rejects.toThrow("consent_not_recorded");
});

it("only a move to a dearer plan costs more", () => {
  expect([costsMore("solo", "studio"), costsMore("studio", "solo"), costsMore("solo", "solo")]).toEqual([true, false, false]);
});

// Saved authorizations name this version too: new words need a new version.
it("the words of an agreed $1 price", async () => {
  const label = (months: 1 | 3 | null) => chargeConsentLabel("solo", { plan: "solo", months });
  expect([OFFER_CONSENT_VERSION, label(1), label(3), label(null), OFFER_CONSENT_DETAILS.slice(CHARGE_CONSENT_DETAILS.length)]).toEqual([
    "checkout offer 2026-12-25",
    "I authorize Hone to charge my card $1 USD for the first month of the Solo plan, and then $49 USD every month, plus any tax that applies, until I cancel.",
    "I authorize Hone to charge my card $1 USD every month for the first 3 months of the Solo plan, and then $49 USD every month, plus any tax that applies, until I cancel.",
    "I authorize Hone to charge my card $1 USD every month for the Solo plan, plus any tax that applies, until I cancel.",
    " The $1 price ends if you change your plan or your subscription ends.",
  ]);
  for (const [months, amount] of [[1, 4900], [3, 4900], [null, 100]] as const) {
    const rpc = vi.fn(async () => ({ data: true, error: null }));
    await recordCheckoutConsents({ ...savedPolicy(), rpc } as never, { attempt: "a", user: "u", plan: "solo", offer: { plan: "solo", months, acceptedAt: "2026-12-25T00:00:00Z" } });
    expect(rpc).toHaveBeenCalledWith("record_hone_checkout_consents", expect.objectContaining({ p_price_minor: amount, p_charge_text: expect.stringContaining("$1 USD") }));
  }
});
