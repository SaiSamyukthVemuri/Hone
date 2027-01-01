import { createHash } from "node:crypto";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
vi.mock("next/font/local", () => ({ default: () => ({ className: "", variable: "", style: { fontFamily: "x" } }) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/terms" }));
import PrivacyPolicyPage from "@/app/privacy/page";
import TermsOfServicePage from "@/app/terms/page";
import { PLANS } from "@/lib/subscriptions/plans";

const wording = (page: () => React.ReactNode) => {
  const html = renderToStaticMarkup(createElement(page as never));
  return html.slice(html.indexOf("<article"), html.indexOf("</article>"))
    .replace(/<header[\s\S]*?<\/header>/, "").replace(/<aside[\s\S]*?<\/aside>/, "")
    .replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/[‘’]/g, "'").replace(/\s+/g, " ").replace(/ ([.,)])/g, "$1");
};
const TERMS = wording(TermsOfServicePage);
const PRIVACY = wording(PrivacyPolicyPage);

// The owner's interim commercial wording of December 25, 2026, sentence by sentence.
const INTERIM = [
  "Hone Care, Inc. provides business management software for electrolysis studios, laser and IPL hair removal studios and other supported professional practices, including scheduling, client management, charting, communications and payment-related functionality.",
  "The subscribing business is responsible for its professional services, staff, client relationships and authorized use of the software.",
  "Hone offers monthly subscriptions.",
  "Current standard pricing is US$49 per month for Solo and US$99 per month for Studio, unless a different written arrangement applies.",
  "Prices are stated in US dollars and exclude applicable taxes.",
  "Your selected plan, price, applicable taxes, amount due and renewal information are displayed before purchase.",
  "By purchasing a subscription, you authorize Hone Care, Inc., through its payment processor, to charge your selected payment method for the amount displayed at checkout and automatically each month thereafter until cancelled.",
  "Renewals are charged at the agreed subscription price plus applicable taxes.",
  "You may cancel your subscription before the next renewal through your subscription settings.",
  "If those settings are unavailable, contact hello@hone.care from the registered owner's email before renewal.",
  "Cancellation prevents future subscription renewals.",
  "Access ordinarily continues through the paid subscription period.",
  "Except where required by applicable law or expressly agreed by Hone, subscription fees for a commenced billing period are non-refundable.",
  "Duplicate charges and confirmed billing errors will be corrected.",
  "Nothing in these Terms limits mandatory legal rights.",
  "Subscription prices exclude applicable sales taxes, GST, HST and other applicable transaction taxes.",
  "Hone calculates and collects applicable taxes where required and displays them separately.",
  "You are responsible for providing accurate billing and tax information.",
  "Taxes applicable to services you sell to your own clients remain your responsibility.",
  "Studios may connect supported payment accounts to process client payments through Hone.",
  "For eligible transactions, Hone charges the studio a platform fee of 0.5% of the amount successfully processed through Stripe using Hone.",
  "This fee is separate from Stripe's payment processing fees and Hone's subscription fees.",
  "The applicable platform fee is deducted from eligible payment proceeds where supported.",
  "Cash, e-transfers and payments recorded outside supported Hone payment processing are excluded.",
  "Hone's platform fee is returned proportionally when an eligible payment is refunded, subject to the applicable payment arrangement.",
  "Any applicable taxes on Hone's platform fees will be identified separately.",
  "Studios remain responsible for their client transactions, refund policies, charge authorizations and disputes.",
  "Complimentary, promotional, grandfathered and separately negotiated arrangements are governed by their agreed terms.",
  "A complimentary studio will not be converted to a paid subscription without express agreement.",
  "Hone may provide appointment-related messaging through third-party communications providers.",
  "Availability depends on location, number availability, verification, carrier requirements and applicable approvals.",
  "Studios must obtain and maintain appropriate client consent, honour opt-outs and use messaging only for permitted purposes.",
  "Message delivery cannot be guaranteed.",
  "Hone may restrict messaging where necessary to address abuse, compliance requirements or provider restrictions.",
  "Studios retain their rights in the information they provide.",
  "Hone processes information as necessary to operate, secure, support and maintain the service, subject to the applicable Privacy Policy and data processing terms.",
  "Studios are responsible for obtaining required permissions and determining whether the service is appropriate for their legal and professional obligations.",
  "Hone provides software tools and does not provide medical, clinical or professional advice.",
  "Studios remain responsible for treatment decisions, records, client consent and professional obligations.",
  "Hone may suspend affected functionality where reasonably necessary to address security risks, unlawful activity, payment failure, abuse or material violations of these Terms, subject to applicable law and agreed protections.",
  "Hone will provide at least 30 days' advance notice of material subscription price increases.",
  "Material changes will be communicated appropriately, and fresh affirmative acceptance will be obtained where required."
];

describe("the owner's interim commercial wording", () => {
  it.each(INTERIM)("the Terms say: %s", (sentence) => expect(TERMS).toContain(sentence));

  it("names the prices the app charges", () => {
    expect(TERMS).toContain(`US$${PLANS.solo.unitAmount / 100} per month for Solo and US$${PLANS.studio.unitAmount / 100} per month for Studio`);
  });

  it("gives the owner's contact details", () => {
    expect(TERMS).toMatch(/General questions: hello@hone\.care Website: https:\/\/hone\.care Legal notices: privacy@hone\.care Operator: Hone Care, Inc\., a Delaware corporation/);
  });
});

describe("nothing in the Terms or the Privacy Policy is invented, missing or false", () => {
  it("shows no placeholder and promises no address that does not exist", () => {
    for (const page of [TERMS, PRIVACY]) expect(page).not.toMatch(/\[[^\]]*\]|forthcoming|will be provided here|to be (confirmed|determined)|TBD|lorem/i);
  });

  it("claims neither HIPAA compliance nor any certificate", () => {
    expect(TERMS).toContain("Hone does not claim HIPAA compliance, and we do not sign business associate agreements.");
    expect(TERMS).toContain("You must not use Hone to create, receive, store or send protected health information where HIPAA requires a business associate agreement with us. This applies until we offer such an agreement and have signed one with you.");
    expect(TERMS).toContain("Use Hone for protected health information where HIPAA requires a business associate agreement with us (section 6)");
    expect(PRIVACY).toContain("Hone does not claim HIPAA compliance.");
    for (const page of [TERMS, PRIVACY]) expect(page).not.toMatch(/SOC ?2|ISO ?27001|HITRUST|PCI|HIPAA[- ](compliant|ready|certified)|certified/i);
  });

  it("makes no promise that no code or paper keeps", () => {
    expect(PRIVACY).not.toMatch(/under contract|evaluating Canadian data residency/);
    expect(PRIVACY).toContain("your sign-in with its email address stays until you ask us to delete it");
  });

  it("uses one name for the fee", () => {
    for (const page of [TERMS, PRIVACY]) expect(page).not.toMatch(/transaction fee/i);
  });
});

// A published version keeps its text. While the text is a draft it may change under its draft day, and the hash changes with it.
it("keeps the published Terms and the December 30 texting release privacy wording", () => {
  const dated = /(before )(?:[A-Z][a-z]+ \d+, \d{4}, )?(the publication date of these Terms)|((?:on or after|SMS Terms last updated) )[A-Z][a-z]+ \d+, \d{4}/g;
  const note = /(?:These Terms were|This policy was) updated on .*?(?:its arrangement with us|information we already hold)\. /;
  const hash = (page: string) => createHash("sha256").update(page.replace(note, "").replace(dated, "$1$2$3")).digest("hex").slice(0, 16);
  const sharedOptOut = "Hone's shared number honours the same opt-out words and plain requests. Hone sends no confirmation from the shared number when you opt out.";
  expect(PRIVACY).toContain(sharedOptOut);
  expect(PRIVACY).toContain("Text START to the studio's own number to request texts again. Another STOP may still apply. A code never lifts a STOP.");
  expect(PRIVACY).not.toContain("turns its texts back on by itself");
  expect({ terms: hash(TERMS), privacy: hash(PRIVACY) }).toEqual({ terms: "3b0fa17e04e3b429", privacy: "b9a5eef14a0bbfd2" });
});
