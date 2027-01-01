import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { BusinessDetails, CorrectionToSend } from "@/app/(app)/settings/integrations/text-messaging/TollFreeVerification";
import type { Correction } from "@/lib/sms/carrier-answer";
import { summarizeRejections } from "@/lib/sms/toll-free-rejections";
vi.mock("@/app/(app)/settings/integrations/text-messaging/actions", () => ({
  startTollFreeVerificationAction: async () => ({ ok: false, message: "x" }),
  refreshTollFreeVerificationAction: async () => ({ ok: false }),
  startCustomerProfileAction: async () => ({ ok: false, message: "x" }),
  refreshCustomerProfileAction: async () => ({ ok: false }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
const { renderToStaticMarkup } = await import("react-dom/server");
const { createElement } = await import("react");
const { TollFreeVerification } = await import("@/app/(app)/settings/integrations/text-messaging/TollFreeVerification");

const { NotApprovedYet, RequestSubmitted } = await import("@/app/(app)/settings/integrations/text-messaging/SetupNotices");

const html = (business: BusinessDetails | null = { status: null }, changes?: CorrectionToSend) =>
  renderToStaticMarkup(createElement(TollFreeVerification, { business, changes }) as ReactNode);
const refusal = (codes: number[], correction: Correction = { kind: "open", by: null }) => ({ correction, summary: summarizeRejections(codes, correction.kind !== "with_hone") });
const read = (h: string) => h.replace(/<[^>]+>/g, "\n").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").split(/\n+/).filter((l) => l.trim() !== "");
const correct = (codes: number[], correction?: Correction, sendBy: string | null = null) => html(null, { refusal: refusal(codes, correction), sendBy });

describe("asking the carrier to approve a toll-free number", () => {
  it("offers both pathways, sole proprietor and registered business, with none chosen for the owner", () => {
    const h = html();
    expect(h).toMatch(/value="sole_proprietor"\/>I work for myself/);
    expect(h).toMatch(/value="business"\/>My studio is a registered business/);
    expect(h).not.toContain("checked");
    expect(h).toMatch(/<button[^>]*disabled[^>]*>.*Open the approval form/);
  });
  it.each([null, { status: null }] as const)("distinguishes a one-person business with an EIN before opening the secure form (%j)", (business) => {
    const h = html(business);
    const question = h.slice(0, h.indexOf("</fieldset>"));
    expect(question).toMatch(/value="sole_proprietor"\/>I work for myself as a sole proprietor without an EIN<\/label>/);
    expect(question).toMatch(/value="business"\/>My studio is a registered business or has an EIN<\/label>/);
    expect(question).toContain("If you have an employer identification number (EIN), use the business name on your IRS letter.");
    expect(h.match(/<input\b/g)).toHaveLength(2);
    expect(h.match(/type="radio"/g)).toHaveLength(2);
    expect(h).not.toContain("checked");
  });
  it("keeps the business route selected after profile approval, including a one-person business with an EIN", () => {
    const h = html({ status: "approved" });
    expect(h.match(/<input[^>]*checked[^>]*>/g)).toEqual([expect.stringContaining('value="business"')]);
    expect(h).toContain("My studio is a registered business or has an EIN");
    expect(h).not.toContain("Open the business form");
  });
  it("uses the earlier identity for corrections without asking for an EIN or offering a new filing route", () => {
    const h = html({ status: "approved" }, { refusal: refusal([30498]), sendBy: null });
    expect(h).toContain("Review and resubmit");
    expect(h).not.toMatch(/<input\b|<fieldset\b|\bEIN\b|IRS letter|Open the (approval|business) form/);
  });
  it("Learn more says why the question is asked, and that Hone pays with no other account needed", () => {
    const more = /<details data-testid="learn-more"[\s\S]*<\/details>/.exec(html())![0];
    expect(more).toContain("Carriers check a sole proprietor and a registered business differently.");
    expect(more).toContain("Hone pays for the number and its approval.");
    expect(more).not.toContain("open=");
  });
  it.each([
    ["pending_review", "checking your business details", "Check for an answer"],
    ["in_review", "checking your business details", "Check for an answer"],
  ] as const)("a registered business whose details are %s sees %j and one button", (status, line, button) => {
    const h = html({ status });
    expect(h).toContain(line);
    expect(h).toContain(button);
    expect(h).not.toContain("Open the approval form");
  });
  it("refused business details can be corrected, or skipped for the approval form the server accepts without them", () => {
    const h = html({ status: "rejected" });
    expect(h).toContain("Your business details need changes. Correct them, or go on without them.");
    expect(h.match(/<button[^>]*>.*?<\/button>/g)!.map((b) => b.split(/<[^>]+>/).join(""))).toEqual(["Open the business form", "Open the approval form"]);
  });
  it("approved business details lead straight to the approval form", () => {
    expect(html({ status: "approved" })).toContain("Open the approval form");
  });
});

describe("Twilio asks for a correction", () => {
  const SUPPORTING = "Verification decisions and review timelines are managed by Twilio. Hone cannot override these decisions.";
  it("reads as the owner wrote it: the message, what to correct, one button, Twilio's guidance and the small code", () => {
    const h = correct([30498], { kind: "open", by: "2026-12-28T17:00:00.000Z" }, "December 28 at 12:00 PM");
    expect(read(h)).toEqual([
      "Request approval",
      "Changes needed",
      "Twilio, our messaging provider, needs additional information before approving your number.",
      "What needs correcting",
      "The way you described collecting client consent doesn't match the example you provided. Please update your information to reflect how your studio collects permission to send text messages.",
      "Send your changes by December 28 at 12:00 PM to keep your place in the faster review.",
      "Review and resubmit",
      "View Twilio's guidance",
      "↗",
      " (opens in a new tab)",
      SUPPORTING,
      "Code 30498",
      "Twilio help",
      "↗",
      " (opens in a new tab)",
      "Learn more",
      "Hone pays for the number and its approval. You don't need an account anywhere else.",
    ]);
    expect([...h.matchAll(/href="([^"]+)"/g)].map((m) => m[1])).toEqual(["https://www.twilio.com/docs/api/errors/30498", "https://help.twilio.com/"]);
    expect(h).not.toMatch(/contact hone|<input|disabled=""/i);
  });
  it("several codes make one list with one link each", () => {
    const h = correct([30498, 30513, 30473]);
    expect(h.match(/<li>/g)).toHaveLength(4);
    expect(h).toContain("Codes 30498, 30513, 30473");
    for (const code of [30498, 30513, 30473]) expect(h).toContain(`href="https://www.twilio.com/docs/api/errors/${code}"`);
    expect(h).toContain("If the change is needed there, Hone has been told.");
  });
  it.each([
    ["an unknown code", [30999], "Twilio gave a reason Hone can't explain yet. Hone has been told.", "Code 30999"],
    ["no code", [], "Twilio did not say which detail to correct. Hone has been told.", "Twilio help"],
  ] as const)("%s: no invented reason and no link to a page that may not exist, but the owner can still correct", (_name, codes, line, small) => {
    const h = correct([...codes]);
    expect(read(h)).toEqual(expect.arrayContaining([line, small, "Review and resubmit"]));
    expect(h).not.toContain("docs/api/errors");
  });
  it("after the seven days it says so and names no day", () => {
    const h = correct([30498], { kind: "late" });
    expect(h).toContain("The seven days for a faster review have passed. You can still send your changes. Twilio reviews them in the normal order.");
    expect(h).toContain("Review and resubmit");
  });
  it("a request Twilio takes no changes to has no button, says what went wrong and who has it", () => {
    const h = renderToStaticMarkup(createElement(NotApprovedYet, { refusal: refusal([30498], { kind: "with_hone" }) }) as ReactNode);
    expect(read(h)).toEqual(expect.arrayContaining([
      "Your number isn't approved yet",
      "The way you described collecting client consent doesn't match the example you provided.",
      "You can't correct this here. Hone has been told and is looking into it. We'll notify you when there is a next step.",
      "Your email settings stay the same.",
      SUPPORTING,
    ]));
    expect(h).not.toMatch(/<button|Please update|contact hone/i);
  });
});

describe("while a request waits", () => {
  const waiting = (props: Parameters<typeof RequestSubmitted>[0]) => read(renderToStaticMarkup(createElement(RequestSubmitted, props) as ReactNode));
  it("Twilio's review reads as the owner wrote it", () => {
    const lines = [
      "Your request is being reviewed",
      "Twilio, our messaging provider, is reviewing your application.",
      "Reviews typically take 3–5 business days.",
      "We'll notify you when your number is approved or if additional information is required.",
      "Hone cannot guarantee approval or control review timelines.",
    ];
    expect(waiting({ path: "toll_free" })).toEqual(lines);
    expect(waiting({ path: "toll_free", corrected: true })).toEqual([lines[0], "Your corrected details were sent.", ...lines.slice(1)]);
  });
});
