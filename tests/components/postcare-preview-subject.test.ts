import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PostcarePreviewModal } from "@/app/(app)/settings/studio/PostcareEditingHelpers";
import { POSTCARE_PREVIEW_REFERENCE, buildPostcareEmail, postcareOpening } from "@/lib/email/templates/postcare";

function previewText(studioName: string): string {
  const html = renderToStaticMarkup(
    createElement(PostcarePreviewModal, {
      studioName,
      contactEmail: null,
      ownerFallbackEmail: "owner@example.test",
      aftercareText: "",
      warningSignsText: "",
      productRecommendationsText: "",
      reviewUrl: "",
      reviewPromptText: "",
      onClose: () => {},
    }),
  );
  return html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, " ").trim();
}

function sentSubject(studioName: string): string {
  return buildPostcareEmail({
    bookingReference: POSTCARE_PREVIEW_REFERENCE,
    clientName: "Synthetic Client",
    studioName,
    studioEmail: null,
    practitionerName: null,
    serviceName: null,
    startsAt: null,
    timezone: "America/Toronto",
    aftercareText: null,
    warningSignsText: null,
    productRecommendationsText: null,
    reviewUrl: null,
  }).subject;
}

describe("postcare preview subject matches the sent subject", () => {
  it("shows exactly the subject the sender uses", () => {
    expect(previewText("Studio Synthetica")).toContain(`Subject: ${sentSubject("Studio Synthetica")}`);
  });
  it("never shows the treatment-revealing wording", () => {
    expect(previewText("Studio Synthetica")).not.toMatch(/aftercare for your appointment/i);
  });
  it("falls back to a neutral studio label before a name is saved", () => {
    expect(previewText("")).toContain(`Subject: ${sentSubject("your studio")}`);
  });
});

describe("postcare preview opening matches the sent opening", () => {
  it("shows the email's own opening line", () => {
    const sentBody = buildPostcareEmail({
      bookingReference: "K3M9QX",
      clientName: "Synthetic Client", studioName: "Studio Synthetica", studioEmail: null,
      practitionerName: null, serviceName: null, startsAt: null, timezone: "America/Toronto",
      aftercareText: null, warningSignsText: null, productRecommendationsText: null, reviewUrl: null,
    }).preview;
    expect(sentBody.startsWith(postcareOpening("Studio Synthetica"))).toBe(true);
    expect(previewText("Studio Synthetica")).toContain(postcareOpening("Studio Synthetica"));
  });
  it("never shows a greeting by name", () => {
    expect(previewText("Studio Synthetica")).not.toMatch(/client first name|\bHi\b/i);
  });
});

describe("postcare opening names the studio only", () => {
  const sent = () =>
    buildPostcareEmail({
      bookingReference: "K3M9QX",
      clientName: "Synthetic Client", studioName: "Studio Synthetica", studioEmail: null,
      practitionerName: "Synthetic Practitioner", serviceName: null, startsAt: null,
      timezone: "America/Toronto", aftercareText: null, warningSignsText: null,
      productRecommendationsText: null, reviewUrl: null,
    });
  it("carries no practitioner name in its opening line", () => {
    const opening = sent().preview.split("\n")[0];
    expect(opening).not.toContain("Synthetic Practitioner");
    expect(opening).toBe(postcareOpening("Studio Synthetica"));
  });
  it("is exactly what the settings preview shows", () => {
    expect(previewText("Studio Synthetica")).toContain(sent().preview.split("\n")[0]);
  });
  it("still names the practitioner later, where the client is told whom to contact", () => {
    expect(sent().text).toMatch(/contact Synthetic Practitioner at Studio Synthetica directly/);
  });
});
