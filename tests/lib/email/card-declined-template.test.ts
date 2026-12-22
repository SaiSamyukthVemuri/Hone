import { describe, expect, it } from "vitest";
import { buildCardDeclinedEmail, type CardDeclinedEmailInput } from "@/lib/email/templates/card-declined";

const base: CardDeclinedEmailInput = {
  studioName: "Fern & Field Electrolysis",
  clientName: "Robin",
  chargeLabel: "Late cancellation fee",
  appointmentDateLabel: "Friday, December 18",
  amountLabel: "$25.00 CAD",
  cardLabel: "Visa ending in 4242",
  updateCardUrl: "https://app.example.test/portal/login?studio=fern-field",
  studioContactEmail: "desk@fern.example",
  reference: "K3M9QX",
};

describe("card declined email", () => {
  it("keeps the amount, card and studio name out of the subject", () => {
    const { subject } = buildCardDeclinedEmail(base);
    expect(subject).toBe("Your payment didn't go through · Ref K3M9QX");
    expect(subject).not.toMatch(/\$|4242|Visa|Fern/);
  });

  it("states what was charged, the amount and the card in both bodies", () => {
    const { html, text } = buildCardDeclinedEmail(base);
    for (const body of [html, text]) {
      expect(body).toContain("Late cancellation fee");
      expect(body).toContain("Friday, December 18");
      expect(body).toContain("$25.00 CAD");
      expect(body).toContain("Visa ending in 4242");
    }
  });

  it("offers one update-card button to the portal and the same link in the text part", () => {
    const { html, text } = buildCardDeclinedEmail(base);
    expect(html).toContain('href="https://app.example.test/portal/login?studio=fern-field"');
    expect(html).toContain("Update my card");
    expect(text).toContain("https://app.example.test/portal/login?studio=fern-field");
  });

  it("asks the client to contact the studio when there is no portal, and has no button", () => {
    const { html, text } = buildCardDeclinedEmail({ ...base, updateCardUrl: null });
    expect(html).not.toContain("Update my card");
    expect(html).not.toContain("<a href=\"https://app.example.test");
    expect(text).toContain("desk@fern.example");
    expect(html).toContain("desk@fern.example");
  });

  it("never names a bank decline code or reason", () => {
    const { html, text } = buildCardDeclinedEmail(base);
    for (const body of [html, text]) expect(body).not.toMatch(/insufficient|card_declined|do_not_honor|fraud/i);
  });

  it("escapes studio-controlled text", () => {
    const { html } = buildCardDeclinedEmail({ ...base, studioName: "<b>X</b>", clientName: "<i>Y</i>" });
    expect(html).not.toContain("<b>X</b>");
    expect(html).not.toContain("<i>Y</i>");
    expect(html).toContain("&lt;b&gt;X&lt;/b&gt;");
  });

  it("drops the date and card lines when they are unknown, leaving no empty label", () => {
    const { html, text } = buildCardDeclinedEmail({ ...base, appointmentDateLabel: null, cardLabel: null });
    expect(text).not.toMatch(/Appointment:\s*\n|Card:\s*\n/);
    expect(html).not.toContain("Card</td>");
    expect(html).not.toContain("Appointment</td>");
  });

  it("carries the privacy preheader", () => {
    const { html, text } = buildCardDeclinedEmail(base);
    expect(html).toContain("data-hone-preheader");
    expect(text.startsWith("A message from Fern & Field Electrolysis.")).toBe(true);
  });
});
