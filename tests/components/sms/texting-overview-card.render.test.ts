import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TextMessagesParts } from "@/components/sms/TextMessagesParts";
import { TextingOverviewCard, TextingSendNotice } from "@/components/sms/TextingOverviewCard";
import { textingOverview, type TextingFacts } from "@/lib/sms/texting-overview";

const OWN = "+16045550100";
const active: TextingFacts = {
  country: "CA", sender: { status: "active", phoneNumber: OWN }, approval: "approved", carrierReason: null, registrationForm: false,
  shared: { kind: "not_requested" }, route: { kind: "own", phone: OWN }, pause: "not_paused", delivery: "live",
  switches: { send_confirmation_sms: true, send_24h_sms_reminders: true, send_confirmation_emails: true },
};
const pending: TextingFacts = { ...active, approval: "pending", route: { kind: "none" } };
const card = (facts: TextingFacts) => renderToStaticMarkup(createElement(TextingOverviewCard, { overview: textingOverview(facts) }));
const notice = (facts: TextingFacts) => renderToStaticMarkup(createElement(TextingSendNotice, { overview: textingOverview(facts) }));
const checks = (html: string) => html.match(/data-confirmed-check/g)?.length ?? 0;

describe("TextingOverviewCard", () => {
  it("names one state in words and is labelled by its heading", () => {
    const html = card(active);
    expect(html).toContain('data-texting-state="active"');
    expect(html).toContain("Texting is on");
    expect(html).toContain("(604) 555-0100");
    const id = /aria-labelledby="([^"]+)"/.exec(html)?.[1];
    expect(html).toContain(`<h3 id="${id}"`);
  });
  it("puts a check only beside confirmed facts", () => {
    expect(checks(card(active))).toBe(2);
    expect(checks(card(pending))).toBe(0);
  });
  it("switches that are on read as not sending while the number waits", () => {
    const html = card(pending);
    expect(html).toContain("Text on, not sending yet");
    expect(html).not.toMatch(/>Text on</);
    expect(html).toContain("Phone carrier:");
  });
});

describe("TextingSendNotice", () => {
  it("says how many switched-on texts cannot be sent, why, and links to the next step", () => {
    const html = notice({ ...pending, approval: "not_filed", registrationForm: true });
    expect(html).toContain("2 texts are turned on, but none can be sent yet.");
    expect(html).toContain('href="/settings/integrations/text-messaging"');
  });
  it("says nothing is blocked when texting is on", () => {
    expect(notice(active)).not.toContain("turned on, but");
  });
  it("never links to the page it is on", () => {
    expect(notice({ ...active, switches: {} })).not.toContain('href="/settings/studio/text-messages"');
  });
});

describe("TextMessagesParts", () => {
  it("links both parts and marks the current one", () => {
    const html = renderToStaticMarkup(createElement(TextMessagesParts, { current: "messages" }));
    expect(html).toContain('href="/settings/integrations/text-messaging"');
    expect(/<a[^>]*aria-current="page"[^>]*>/.exec(html)?.[0]).toContain('href="/settings/studio/text-messages"');
    expect(html.match(/aria-current/g)).toHaveLength(1);
  });
});
