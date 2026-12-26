import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
vi.mock("next/font/local", () => ({ default: () => ({ className: "", variable: "", style: { fontFamily: "x" } }) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/terms" }));
import PrivacyPolicyPage from "@/app/privacy/page";
import TermsOfServicePage from "@/app/terms/page";

const words = (page: unknown) => renderToStaticMarkup(createElement(page as never))
  .replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/[‘’]/g, "'").replace(/\s+/g, " ").replace(/ ([.,)])/g, "$1");

const TERMS = words(TermsOfServicePage);
const PRIVACY = words(PrivacyPolicyPage);

describe("the owner's wording decisions of December 25, 2026", () => {
  it.each([
    "Each party's total cumulative liability to the other for any claim arising from or related to these Terms or the Hone service is limited to the greater of: US$1,000, or The fees you paid us for Hone in the 12 months preceding the claim.",
    "These limits and exclusions do not cover fraud, wilful misconduct, gross negligence, fees properly owed, refunds due, your duties under section 12 in the cases listed in section 12.3 or liability that law does not allow the parties to limit.",
    "If we end this agreement without a breach by you, we will refund the unused part of the subscription period you have paid for.",
    "The same applies if you end this agreement because of our unresolved material breach, or under section 14.",
    "Neither party is liable to the other for indirect, incidental, special, consequential, or punitive damages, including loss of profits, revenue, data, or business opportunities.",
    "Amounts that section 12 makes a party pay for a third party's claim are not excluded by this.",
    "Fees that count are your Hone subscription fees, the 0.5% platform fee in section 8.6 and any other fees for Hone that you agreed with us.",
    "Not counted are taxes, Stripe's own fees, amounts that were refunded, credited or reversed, and the money your clients pay you.",
    "converted to US dollars at the daily exchange rate that the Bank of Canada published for the day of the claim or, if it published none for that day, for the last day before it.",
    "A claim is not covered merely because it concerns your interactions with your clients or data you uploaded.",
    "You do not cover a claim to the extent that we caused it or contributed to it.",
    "The limit in section 11 applies to your duties in this section, including the cost of the defence.",
    "If we are late, your duty becomes smaller only as far as the delay harmed the defence.",
    "Neither party may agree to a settlement that admits fault of the other or binds the other to pay or to do something, without the other's written consent.",
    "IPL hair removal is recorded on the laser chart.",
    "Hone does not check whether a setting is safe or suitable for a client",
    "by written notice, with no further liability. The refund in section 8.4 still applies.",
    "Either party may end this agreement for a material breach that remains unresolved 14 days after written notice.",
    "The pause of new bookings and new charts after those seven days, and the cancellation of a subscription whose renewal cannot be collected, do not suspend or close your account and do not wait for the 14 days.",
    "We discontinue the service. We will give you at least 90 days' notice and refund the unused part of the subscription period you have paid for",
  ])("the Terms say: %s", (sentence) => expect(TERMS).toContain(sentence));

  it("names no unlimited liability for privacy, no old limit and no ending without the 14 days", () => {
    expect(TERMS).not.toMatch(/do not cover[^.]*(privacy|confidential)|\$100 CAD|You violate these Terms/);
  });

  it("lifts the studio's limit in exactly four listed cases", () => {
    const list = TERMS.slice(TERMS.indexOf("does not apply to the extent that the claim arises from one of these:"), TERMS.indexOf("This list is complete."));
    expect(list.match(/Physical injury|Use or disclosure of client data|Messages sent|Use of Hone for protected/g)).toHaveLength(4);
    expect(TERMS).not.toMatch(/Your interactions with your clients Your violation|Your Data or content you upload/);
  });

  it("names no provider that this version does not use", () => {
    expect(TERMS + PRIVACY).not.toMatch(/Cloudflare|Turnstile|Persona\b|Anthropic/);
    expect(TERMS).toContain("we do not sign business associate agreements");
  });
});
