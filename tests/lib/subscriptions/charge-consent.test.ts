import { expect, it, vi } from "vitest";
import {
  CHARGE_CONSENT_LABEL, CHARGE_CONSENT_VERSION, chargeConsentDetails, chargeConsentGiven, chargeConsentLines, chargeConsentValue,
  costsMore, OFFER_CONSENT_VERSION, PLAN_CHANGE_CONSENT_VERSION, PLAN_CHANGE_DETAILS, planChangeConsentLabel, planChangeConsentValue, recordCheckoutConsents, recordPlanChangeConsent,
} from "@/lib/subscriptions/charge-consent";
import { PLAN_KEYS, PLANS } from "@/lib/subscriptions/plans";
import { COMMERCIAL_AGREEMENT, policyConsentGiven } from "@/lib/subscriptions/policy-consent";
import { POLICY_PUBLISHED_ON } from "@/lib/legal/policy-dates";
import { renewalDay } from "@/lib/subscriptions/renewal-day";
import { savedPolicy } from "./helpers/saved-policy";

// Saved authorizations name this version. New words, a new price or a new plan: change the version and this table together.
it("the words of each version stay the words owners were given", () => {
  expect([CHARGE_CONSENT_VERSION, COMMERCIAL_AGREEMENT, CHARGE_CONSENT_LABEL, ...PLAN_KEYS.map((plan) => chargeConsentDetails(plan))]).toEqual([
    "checkout 2026-12-26",
    "I confirm that I am authorized to subscribe on behalf of this business. I agree to Hone's Terms of Service and acknowledge its Privacy Policy.",
    "I authorize Hone Care, Inc. to charge the amount shown today and automatically renew my subscription each month at the displayed subscription price plus applicable taxes until I cancel.",
    "Today you pay $49 USD for the first month of the Solo plan, plus applicable taxes. Stripe shows the taxes and the total before you pay. Your subscription renews one month after you pay and then every month, at $49 USD a month plus applicable taxes, until you cancel. You can cancel at any time in Settings, Subscription, and keep full access until the end of your current paid billing period.",
    "Today you pay $99 USD for the first month of the Studio plan, plus applicable taxes. Stripe shows the taxes and the total before you pay. Your subscription renews one month after you pay and then every month, at $99 USD a month plus applicable taxes, until you cancel. You can cancel at any time in Settings, Subscription, and keep full access until the end of your current paid billing period.",
  ]);
  const day = "January 24, 2027";
  expect({ version: PLAN_CHANGE_CONSENT_VERSION, labels: [planChangeConsentLabel("studio", "solo", day), planChangeConsentLabel("solo", "studio", day)], details: PLAN_CHANGE_DETAILS }).toEqual({
    version: "plan change 2026-12-26",
    labels: [
      "By confirming, you authorize Hone Care, Inc. to charge your card $49 USD every month for the Solo plan, plus any tax that applies, starting January 24, 2027, until you cancel.",
      "I authorize Hone Care, Inc. to charge my card $99 USD every month for the Studio plan, plus any tax that applies, starting January 24, 2027, until I cancel.",
    ],
    details:
      "There is no charge or credit today. Your subscription renews automatically every month, and we charge your card each time, " +
      "until you cancel. You can cancel at any time in Settings, Subscription, and keep full access until the end of your current paid billing period.",
  });
  expect(PLAN_KEYS.map((plan) => [PLANS[plan].currency, PLANS[plan].interval, PLANS[plan].unitAmount % 100])).toEqual([["usd", "month", 0], ["usd", "month", 0]]);
});

it("the lines of the review step, read in order, are the saved words", () => {
  expect(chargeConsentLines("solo")).toEqual({
    today: "Today you pay $49 USD for the first month of the Solo plan, plus applicable taxes.",
    taxes: "Stripe shows the taxes and the total before you pay.",
    renewal: "Your subscription renews one month after you pay and then every month, at $49 USD a month plus applicable taxes, until you cancel.",
    cancel: "You can cancel at any time in Settings, Subscription, and keep full access until the end of your current paid billing period.",
  });
  for (const plan of PLAN_KEYS) {
    const { today, taxes, renewal, cancel } = chargeConsentLines(plan);
    expect(chargeConsentDetails(plan)).toBe([today, taxes, renewal, cancel].join(" "));
  }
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
  const first = "Today you pay $1 USD for the first month of the Solo plan, plus applicable taxes. Stripe shows the taxes and the total before you pay. Your subscription renews one month after you pay and then every month, at ";
  const last = " plus applicable taxes, until you cancel. You can cancel at any time in Settings, Subscription, and keep full access until the end of your current paid billing period. The $1 price ends if you change your plan or your subscription ends.";
  const words = (months: 1 | 3 | null) => chargeConsentDetails("solo", { plan: "solo", months });
  expect([OFFER_CONSENT_VERSION, words(1), words(3), words(null)]).toEqual([
    "checkout offer 2026-12-26",
    first + "$49 USD a month" + last,
    first + "$1 USD a month for the first 3 months and at $49 USD a month after them," + last,
    first + "$1 USD a month" + last,
  ]);
  for (const [months, amount] of [[1, 4900], [3, 4900], [null, 100]] as const) {
    const rpc = vi.fn(async () => ({ data: true, error: null }));
    await recordCheckoutConsents({ ...savedPolicy(), rpc } as never, { attempt: "a", user: "u", plan: "solo", offer: { plan: "solo", months, acceptedAt: "2026-12-25T00:00:00Z" } });
    expect(rpc).toHaveBeenCalledWith("record_hone_checkout_consents", expect.objectContaining({ p_price_minor: amount, p_charge_text: expect.stringContaining("$1 USD") }));
  }
});

it("only the box of the Terms in force is an agreement, not one from a page with older Terms", () => {
  expect(policyConsentGiven(POLICY_PUBLISHED_ON)).toBe(true);
  for (const value of [null, "", "on", "true", "2026-11-22"]) expect(policyConsentGiven(value)).toBe(false);
});

it.each([
  ["2026-12-25T17:00:00Z", "January 25, 2027"], ["2027-01-31T17:00:00Z", "February 28, 2027"],
  ["2028-01-30T17:00:00Z", "February 29, 2028"], ["2027-03-31T16:00:00Z", "April 30, 2027"],
  // The evening in Toronto is already the next day in UTC.
  ["2027-01-29T00:00:00Z", "February 27, 2027"], ["2027-03-31T00:00:00Z", "April 29, 2027"], ["2027-03-01T00:00:00Z", "March 31, 2027"],
])("a purchase at %s renews on %s in Toronto, the day Stripe charges", (paid, day) => {
  expect(renewalDay(new Date(paid), "America/Toronto")).toBe(day);
});