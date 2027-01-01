import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
vi.mock("next/font/local", () => ({ default: () => ({ className: "", variable: "", style: { fontFamily: "x" } }) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/terms" }));
import PrivacyPolicyPage from "@/app/privacy/page";
import TermsOfServicePage from "@/app/terms/page";

const text = (page: () => React.ReactNode) =>
  renderToStaticMarkup(createElement(page as never)).replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/[‘’]/g, "'").replace(/\s+/g, " ").replace(/ ([.,)])/g, "$1");
const TERMS = text(TermsOfServicePage);
const PRIVACY = text(PrivacyPolicyPage);

describe("texting: offered where it is available, true before and after new studios can text, with no promise of a number or a day", () => {
  it.each([
    "Text messages are offered only where they are available for the studio. A studio without them reaches its clients by email.",
    "Where they are available, a studio in Canada texts from a shared Canadian number that Hone operates and that several studios use. Every text names the studio it is from. A STOP to that number can also stop the texts of the other studios on it, as the SMS Terms describe.",
    "A studio in the United States texts from a toll-free number of its own.",
    "By agreeing to these Terms for a studio, its owner agrees to the SMS Terms, and that the studio texts only clients who agreed to it, and never for marketing.",
    "Hone may switch on booking confirmations and reminders by text for it. The owner can switch them off in Settings. Hone may limit, pause or stop a studio's texts.",
    "Where a studio gets a toll-free number of its own, Hone operates it for the studio. Our texting provider, Twilio, and the phone carriers must approve that number before the first text.",
    "An approval can take longer than expected or be refused, so we do not promise a studio text messages, a number or a day on which texts start.",
    "No texts leave from that number before it is approved. Email reminders continue where the studio has them turned on.",
    "Limits apply to how many texts a studio can send from a toll-free number of its own, and we may change them. When a studio reaches a limit, its texts stop until the limit allows more, and email continues.",
    "A studio that already texts from a number set up earlier, or from Hone's shared notification number, keeps that arrangement.",
  ])("the Terms say: %s", (sentence) => expect(TERMS).toContain(sentence));

  it("the policy says who gives Twilio which details, and that some studios in Canada use the shared number", () => {
    expect(PRIVACY).toContain("the studio owner gives Twilio, in Twilio's own form inside Hone, details about the business and a contact person and how clients agree to texts");
    expect(PRIVACY).toContain("Where text messages are available for a studio, Hone may switch on confirmations and reminders for it, and its owner decides which of them stay on. It texts from a number of its own, which Hone operates for it, or, for some studios in Canada, from Hone's shared number");
  });

  it("asks no studio in Canada for a request and names no approval by Hone", () => {
    for (const page of [TERMS, PRIVACY]) expect(page).not.toMatch(/Hone decides for each studio|owner asks for them/);
  });

  it("neither offers a local number, promises every studio a number of its own or names a start day", () => {
    for (const page of [TERMS, PRIVACY]) expect(page).not.toMatch(/Hone then arranges|only this studio texts from|studios in Canada that were set up earlier|local number|within \d+ (business )?(days|weeks)[^.]*text/i);
  });
});
