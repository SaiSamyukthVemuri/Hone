import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
vi.mock("next/font/local", () => ({ default: () => ({ className: "", variable: "", style: { fontFamily: "x" } }) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/terms" }));
import PrivacyPolicyPage from "@/app/privacy/page";
import TermsOfServicePage from "@/app/terms/page";
import { PolicyVersionNote } from "@/app/_components/PolicyVersionNote";
import { appliesAfterNotice, POLICY_PUBLISHED_ON, PREVIOUS_POLICY, policyDates, policyPublished, PRIVACY_PUBLISHED_ON, refuseLiveDraft } from "@/lib/legal/policy-dates";
import { SMS_TERMS_UPDATED } from "@/lib/sms/setup-consent";

const text = (page: () => React.ReactNode) =>
  renderToStaticMarkup(createElement(page as never))
    .replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/[‘’]/g, "'").replace(/\s+/g, " ").replace(/ ([.,)])/g, "$1");
const TERMS = text(TermsOfServicePage);
const PRIVACY = text(PrivacyPolicyPage);
const section = (from: string, to: string) => TERMS.slice(TERMS.indexOf(from), TERMS.indexOf(to));
const BILLING = section("8. Payment and billing", "9. Termination");
const CLOSING = section("9. Termination", "10. Disclaimers");
const EXPORT = section("16. Data export and return on termination", "17. Changes to these Terms");

it("claims no AI feature while the app has none: Anthropic is named only for our own team's tools, no other AI provider at all", () => {
  const { dependencies } = JSON.parse(readFileSync("package.json", "utf8")) as { dependencies: Record<string, string> };
  expect(Object.keys(dependencies).filter((name) => /anthropic|openai|ai-sdk|generative-ai|mistral|cohere/.test(name))).toEqual([]);
  for (const page of [TERMS, PRIVACY]) expect(page).not.toMatch(/OpenAI|AI features|AI-assisted/);
});

describe("the approved subscription terms", () => {
  it.each([
    "By purchasing a subscription, you authorize Hone Care, Inc., through its payment processor, to charge your selected payment method for the amount displayed at checkout and automatically each month thereafter until cancelled.",
    "Creating an account, accepting an invitation, or using complimentary access or a trial does not by itself start a paid subscription.",
    "You find them in Settings, Subscription.",
    "Access ordinarily continues through the paid subscription period. After that, new bookings and new charts stop. You can still view and edit your records, use the data export in Settings, and chart visits that were booked before then. You can restart your subscription in Settings, Subscription. Cancelling does not close your account (see section 9).",
    "You can change your plan in Settings, Subscription. Access and seat limits change immediately. The new price applies at your next renewal. There is no immediate charge or credit. Moving to Solo ends access for your other team members and cancels pending invitations. Your records stay.",
    "If a renewal payment fails, we will email you and your studio keeps full access for seven days. After that, new bookings and new charts pause until the balance is paid. During the pause, you can still view and edit your records, use the data export in Settings, manage billing, and chart visits that were booked before the pause. If the payment still cannot be collected after several tries, your subscription may be cancelled. You can restart it in Settings, Subscription. Paying an old invoice does not restart it.",
    "The amount of tax depends on your billing address. If we start collecting tax on a subscription you already have, we will email you before the first charge that includes it. After that, the tax may change if tax rates, tax rules or your billing address change. A change in tax is not a price increase.",
  ])("section 8 says: %s", (statement) => {
    expect(BILLING).toContain(statement);
  });

  it.each([
    "It is the same in Canada and in the United States.",
    "Your studio pays the fee. We do not add it to your client's price.",
    "The fee is calculated on the whole card payment, including any tax on it, in the currency of the payment, and rounded to the nearest cent. For a card payment of $100.00 the fee is $0.50, for $200.00 it is $1.00 and for $1,000.00 it is $5.00, before any tax on the fee itself. If a client pays one part by card through Hone and another part in a different way, the fee applies only to the card part.",
    "If we are required to collect tax on this fee, we will email you before we add it.",
    "So are your Hone subscription, cancellation and no-show fees, and failed or declined payments.",
    "We also return the corresponding proportion when a payment dispute is resolved against your studio. Stripe's processing and dispute fees remain separate and are subject to Stripe's applicable terms.",
    "The fee starts for your studio only after its owner has accepted it in Hone. Until Hone shows the owner the fee and asks for a yes, the owner cannot accept it and your studio does not pay it. If your studio has not yet taken a card payment through Hone, it starts when the owner accepts it. If your studio already takes card payments through Hone, it starts only when we also switch it on, after the notice below. Until the fee starts, we do not charge your studio this 0.5% platform fee. Any other fees separately agreed with us remain unchanged. Continuing to take card payments is not acceptance.",
    "We may waive or modify the platform fee under a separate written agreement with your studio. Where such an agreement exists, its terms apply. A studio that is exempt neither accepts nor pays the fee, and can still take card payments. For every other studio:",
    "If your studio already takes card payments through Hone, we also email the owner separately at least 30 days before the fee starts.",
    "If your studio has not yet taken a card payment through Hone, we show the owner the fee before it can start. The owner must expressly accept it before the first payment it applies to.",
    "Accepting the fee does not change any other part of an existing arrangement with us.",
    "Card payments through Hone need a separate setup and are not available to every studio.",
    "This section is about what your studio pays Hone. Apart from the platform fee above, it is separate from the payments your studio takes from its own clients through Stripe, which are governed by your own Stripe agreement and by the policies you set for your clients. Nothing in this section changes what your clients pay, or the refund and fee policies you set for them.",
  ])("section 8 on the platform fee: %s", (statement) => {
    expect(BILLING).toContain(statement);
  });

  it("offers come with their price and end before anyone accepts, and never turn into a paid plan on their own", () => {
    expect(BILLING).toContain(
      "We may offer complimentary access, trials, introductory pricing, discounts, individually agreed subscription prices or subscriptions that begin on a later date. Before you accept an offer, we will explain in writing what you pay immediately, how long the offer lasts, when your first recurring payment is due, the recurring price afterwards, the currency, any applicable taxes and how to cancel. An offer becomes a paid subscription only if you expressly agree to the recurring charges when you accept the offer or agree to them separately later. If the offer ends without that agreement, we do not charge you. If the terms of an offer differ from this section, the offer terms you accepted apply to that offer.",
    );
    expect(TERMS).not.toMatch(/\$1(?![\d,.])|\$1\.00 (for|a|per)\b|three (calendar )?months/i);
  });

  it("section 8 keeps its order: plan, renewal, failed payment, cancelling, refunds, taxes, fee, offers, existing arrangements", () => {
    const at = ["Hone offers monthly subscriptions.", "You can change your plan", "By purchasing a subscription", "If a renewal payment fails", "You may cancel your subscription", "are non-refundable", "Subscription prices exclude",
      "Hone charges the studio a platform fee of 0.5%", "We may offer", "Existing studios and complimentary access.", "we may end complimentary access", "This section is about what your studio pays Hone."].map((s) => BILLING.indexOf(s));
    expect(at).not.toContain(-1);
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });

  it("describes the fee directly and never as a plan, and never says that every studio pays it", () => {
    expect(BILLING).not.toMatch(/\bplan(s|ned) (a|to) |proposed|coming soon|future fee|we may show the owner/i);
    expect(BILLING.split("only after its owner has accepted it in Hone.").length).toBe(2);
  });

  it("names no Stripe rate and does not deny a fee on client payments any more", () => {
    expect(BILLING).not.toMatch(/2\.9|30 cents|changes how client payments/);
  });

  it("section 2 names no separate texting terms, because setting up texts asks for none", () => {
    expect(section("2. The Service", "3. Eligibility")).toContain("must only text people who have opted in.");
    expect(TERMS).not.toMatch(/have their own terms|accept them when you set up text messages/);
  });

  it("no longer says a studio keeps access to the end of a month", () => {
    expect(TERMS).not.toMatch(/end of the month/i);
  });

  it("section 9 covers subscription fees, and only after a warning by email", () => {
    expect(CLOSING).toContain("You fail to pay fees you owe us, including subscription fees (see section 8), and they remain unpaid 14 days after we warned you by email");
  });

  it("cancelling, a pause, ending complimentary access, suspending and closing are different things", () => {
    for (const statement of [
      "Cancelling a subscription stops future renewals. It does not close your account or delete your records (see section 8).",
      "A pause means that new bookings and new charts stop under section 8, for example after a failed renewal payment. Your account is not suspended or closed. You can still sign in, view and edit your records, and use the data export in Settings.",
      "Ending complimentary access follows the notice rule in section 8.",
      "Suspending your account means that we stop your access to Hone for one of the reasons below.",
      "Closing your account (termination) ends your studio's access to Hone. It does not by itself delete your records (see section 16).",
    ]) expect(CLOSING).toContain(statement);
  });

  it("only the owner or a proper representative can close a studio, and closing cancels the subscription", () => {
    expect(CLOSING).toContain(
      "Only the studio's owner, or a representative with proper authority, can ask us to close a studio's account or to send a copy of its records after it is closed. Email privacy@hone.care at any time. We confirm the request before we close the account. As part of closing it, we cancel any active Hone subscription so that it does not renew.",
    );
    expect(CLOSING).not.toContain("cancel it in Settings, Subscription first");
    // Nothing in the product does this by itself: the operator's steps are written down.
    const runbook = readFileSync("docs/11_RUNBOOK.md", "utf8");
    const steps = runbook.slice(runbook.indexOf("## Closing a studio account"), runbook.indexOf("## Ops alerts"));
    expect(steps).toMatch(/Cancel the subscription in Stripe[\s\S]*Verify/);
  });

  it("there is one rule for getting a copy of the data, and sections 7.7 and 9 point to it", () => {
    expect(EXPORT).toContain(
      "Export Your Data before you close your account. The studio's owner can use the data export in Settings, which lists what it includes. After your account is closed, by you or by us, the studio's owner or a representative with proper authority can ask for a copy of Your Data within 30 days by emailing privacy@hone.care.",
    );
    expect(section("7.7 Return or deletion", "7.8 Audit")).toContain("Section 16 says how to get a copy of Your Data before and after your account is closed.");
    expect(section("7.7 Return or deletion", "7.8 Audit")).toContain("We review permanent-deletion requests sent to privacy@hone.care by hand");
    expect(PRIVACY).toContain("Requests for permanent deletion are handled by hand, case by case");
    expect(PRIVACY).not.toContain("delete it afterwards");
    expect(CLOSING).toContain("If your account is closed, by you or by us, section 16 says how to get a copy of Your Data.");
    expect(PRIVACY).toContain("Section 16 of the Terms says how a studio gets a copy of its data before its account is closed and for 30 days after.");
    expect(TERMS).not.toMatch(/On termination(?: of your account)?, you may (?:export|request)/);
  });

  it("says once how tax works, and keeps no older tax sentence", () => {
    expect(BILLING.split("US dollars").length).toBe(2);
    expect(BILLING).not.toMatch(/before any price increase|before we add it to a charge/);
  });

  it("the policy lists the billing details Hone keeps and what Stripe receives", () => {
    expect(PRIVACY).toContain(
      "Billing information, if you sign up for a Hone plan: your name, email address, studio name, plan and studio country; your subscription's status and dates; which invoices were paid or not paid; which billing emails we sent you; when you accepted our Terms and Privacy Policy, and which version; when you allowed the monthly charge, with the plan, the price and the words you agreed to; and Stripe's reference numbers",
    );
    expect(PRIVACY).toContain(
      "We keep the record of what you agreed to before a checkout, also when the purchase was not finished: the versions of the Terms and this policy, the plan, the price, the words you agreed to, the time, and Stripe's reference numbers. It has no end date yet.",
    );
    expect(PRIVACY).toContain(
      "Stripe collects and keeps your card details, your business name, your billing address with its country and state or province, and any business tax ID you add. Stripe uses the address, the tax ID and the plan to calculate any tax on your subscription. Hone reads from Stripe your card type, last four digits and expiry date, your billing country and state or province, your tax ID, and your invoices with their dates, discounts, credits, tax and totals and their payment and refund status. We use this to show you your billing and to check and correct it. Hone does not store full card numbers.",
    );
    expect(PRIVACY).toContain(
      "For a subscription, Stripe processes the payments, calculates any tax, manages the renewals and makes the invoices and receipts. We also use these records to meet our financial record-keeping obligations. We send Stripe your account email, the plan you choose, your studio's country, and internal identifiers for your account and purchase. We do not send it client records, treatment notes or health information, for your subscription or to calculate tax.",
    );
    expect(PRIVACY).not.toContain("not stored by Hone");
  });
});

describe("existing accounts keep their agreement and their notice", () => {
  it("section 8 keeps every existing arrangement, ends complimentary access only with 90 days' notice, and converts nobody", () => {
    expect(BILLING).toContain(
      "Existing studios and complimentary access. If your studio uses Hone under an existing agreement, a grandfathered arrangement or a complimentary access arrangement, it keeps the terms of that arrangement, including any fees already agreed with us. A studio that used Hone before " + (policyDates().draft ? "" : policyDates().published + ", ") + "the publication date of these Terms, without a written agreement and without agreed fees is treated as having a complimentary access arrangement. You do not have to take card payments through Hone or buy a subscription to keep using Hone under your present arrangement.",
    );
    expect(BILLING).toContain(
      "Unless otherwise agreed in writing, we may end complimentary access by giving the studio owner at least 90 days' advance written notice. We will explain when complimentary access ends and what subscription options are available. We will not automatically convert your studio to a paid subscription or charge you unless the studio owner expressly agrees to the applicable subscription and billing terms. Continuing to use Hone does not by itself mean that you agree to a paid subscription.",
    );
    expect(BILLING).toContain("When the notice period ends, your studio has the same access as after a paid subscription ends. New bookings and new charts stop. You can still view and edit your records, use the data export in Settings, and chart visits that were booked before then. We do not charge you, and your studio does not move to a paid plan by itself.");
    expect(BILLING).not.toContain("30 days' notice before a subscription plan");
    expect(TERMS).toContain(
      "together with the Privacy Policy, any existing agreement, grandfathered arrangement or complimentary access arrangement described in section 8, and any offer you accepted, constitute the entire agreement",
    );
    expect(TERMS).toContain("Where these Terms ask for your express agreement, continued use is not enough.");
  });

  it("both pages keep the promise of 30 days' notice by email for material changes", () => {
    expect(TERMS).toContain("Material changes will be communicated by email at least 30 days before taking effect.");
    expect(PRIVACY).toContain("Material changes will be communicated via email to account holders at least 30 days before taking effect.");
  });

  it.each(["Terms", "policy"] as const)("the note on the %s says from which day it applies to existing accounts, and which version applies until then", (name) => {
    const note = text(() => createElement(PolicyVersionNote, { name, version: "2027-03-01" })).replace(/ ;/g, ";");
    expect(note).toContain("updated on March 1, 2027.");
    expect(note).toMatch(/(They apply|It applies) to new accounts from that day\. If you or your studio had a Hone account before that day, (they apply|it applies) to you from the day named in the email we send you about this version\. That day is at least 30 full days after we sent the email\. Until then, and if we have not sent you that email, /);
    expect(note).toContain(name === "Terms"
      ? "email, the version of " + PREVIOUS_POLICY + ", applies to you. Using Hone does not change this."
      : `email, the version that applied to you before still applies. Earlier versions: ${policyDates().published}; ${PREVIOUS_POLICY}. Using Hone does not change this.`);
    expect(note).toContain(name === "Terms"
      ? "it covers only that new subscription, or only your own account at that studio. It does not change your other agreements with us. A team member who joins a studio agrees for themselves only. That does not bind the studio or its owner, and does not change what the studio pays or its arrangement with us."
      : "it covers only the information we collect from then on for that new subscription, or for your own account at that studio. It does not change the rules for information we already hold.");
  });

  it("both pages carry their dates, and no version reaches back", () => {
    for (const [page, day] of [[TERMS, POLICY_PUBLISHED_ON], [PRIVACY, PRIVACY_PUBLISHED_ON]])
      expect(page).toContain("Effective date: " + policyDates(day).effective + " · Last updated: " + policyDates(day).published);
    expect(TERMS).toContain("a new version applies only from the day named in our email about it, which is at least 30 full days after we sent that email. It does not apply to the time before that day.");
    expect(PRIVACY).toContain("We do not apply a revision retroactively to information already collected under an earlier version.");
  });
});

describe("the publish date", () => {
  it("of the Privacy Policy is the day on the texting pages too, so one constant moves them all", () => {
    expect(SMS_TERMS_UPDATED).toBe(policyDates(PRIVACY_PUBLISHED_ON).published);
  });

  it("gives existing accounts more than 30 days after the email, whatever the publish day", () => {
    expect(appliesAfterNotice("2026-12-28")).toBe("January 28, 2027");
    expect(policyDates("2026-12-24")).toEqual({
      draft: false,
      published: "December 24, 2026",
      effective: "December 24, 2026 for new accounts, and the day named in our email for accounts that already existed",
    });
  });

  it("no build takes a day that is not set or not real, so no page can show a placeholder", () => {
    for (const bad of ["PUBLISH-DATE", "", "January 15, 2027", "2027-02-31", "draft-", "draft-2027-02-31"]) {
      expect(() => policyDates(bad), bad).toThrow("Set the publish day");
    }
    expect(policyDates("2027-01-15").draft).toBe(false);
    expect(() => refuseLiveDraft("2027-01-15", "production", "https://hone.care")).not.toThrow();
  });

  it.each(["https://hone.care", "https://hone.care/", "https://www.hone.care", "HTTPS://HONE.CARE:443", "",
    "hone.care", "https://hone.care.", "https://hone.example", "https://some-build.vercel.app", "https://hone-staging-kappa.vercel.app.hone.care", "http://hone-staging-kappa.vercel.app", "hone-staging-kappa.vercel.app"])(
    "the live site cannot be built with a draft: address '%s'", (origin) => {
      expect(() => refuseLiveDraft("draft-2026-12-25", "production", origin)).toThrow("Set the publish day");
      vi.stubEnv("VERCEL_ENV", "production");
      vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", origin);
      for (const name of ["Terms", "policy"] as const) expect(() => text(() => createElement(PolicyVersionNote, { name, version: "draft-2026-12-25" }))).toThrow("Set the publish day");
      vi.unstubAllEnvs();
    });

  it("the live project cannot be built with a draft by giving it the test site's address", () => {
    for (const host of ["hone.care", "www.hone.care"]) {
      expect(() => refuseLiveDraft("draft-2026-12-25", "production", "https://hone-staging-kappa.vercel.app", host)).toThrow("Set the publish day");
    }
  });

  it("a draft says so on every other site, takes effect for nobody, and never counts as published", () => {
    for (const [env, origin] of [["production", "https://hone-staging-kappa.vercel.app"], ["preview", "https://hone.care"], [undefined, "http://localhost:3000"]] as const) {
      expect(() => refuseLiveDraft("draft-2026-12-25", env, origin)).not.toThrow();
    }
    expect(policyDates("draft-2026-12-25")).toMatchObject({ draft: true, published: "December 25, 2026", effective: "none, this is a draft" });
    expect(policyPublished(new Date("2099-01-01"), "draft-2026-12-25")).toBe(false);
    for (const name of ["Terms", "policy"] as const) {
      const note = text(() => createElement(PolicyVersionNote, { name, version: "draft-2026-12-25" }));
      const before = name === "Terms" || policyDates().draft ? PREVIOUS_POLICY : policyDates().published;
      expect(note).toContain(`Draft, not published. This text was written on December 25, 2026 for review and is not in effect. Nobody is bound by it. The version of ${before}, is in effect.`);
      expect(note).not.toContain("to new accounts from that day");
    }
    for (const [page, day] of [[TERMS, POLICY_PUBLISHED_ON], [PRIVACY, PRIVACY_PUBLISHED_ON]] as const) {
      if (policyDates(day).draft) expect(page).toMatch(/Draft: Hone (Terms of Service|Privacy Policy).*Draft, not published\./);
      else expect(page).not.toMatch(/Draft: |Draft, not published/);
    }
  });

  it("the build cannot skip that check: both pages are built ahead of time and take their dates from it", () => {
    for (const [p, day] of [["app/terms/page.tsx", ""], ["app/privacy/page.tsx", "PRIVACY_PUBLISHED_ON"], ["app/privacy/[version]/page.tsx", ""]]) {
      const source = readFileSync(p, "utf8");
      expect(source, p).toContain('export const dynamic = "error";');
      expect(source, p).toContain(`policyDates(${day}).published`);
      expect(source, p).toContain(`policyDates(${day}).effective`);
      expect(source, p).toMatch(/<(PolicyVersionNote |EarlierPrivacyNote )/);
    }
    for (const day of [POLICY_PUBLISHED_ON, PRIVACY_PUBLISHED_ON]) expect(day).toMatch(/^(draft-)?\d{4}-\d{2}-\d{2}$/);
  });
});
