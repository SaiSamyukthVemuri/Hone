import { describe, expect, it } from "vitest";
import { PREVIEW_SOURCES, renderPreview } from "@/lib/email/render/preview";
import { SENDABLE_TEMPLATE_KEYS, TEMPLATE_KEYS, TEMPLATES, templateDesignIsUsed } from "@/lib/email/render/registry";
import { DESIGN_KEYS } from "@/lib/email/render/types";

const studio = { name: "Sample Studio", timezone: "America/Toronto", address: "1 Sample Street", contactEmail: "hello@sample.example" };

describe("the preview shows only links a real email carries", () => {
  it.each(TEMPLATE_KEYS)("%s offers no directions or preferences link, in any design or sample", (templateKey) => {
    for (const designKey of DESIGN_KEYS) {
      for (const source of PREVIEW_SOURCES) {
        const r = renderPreview({ templateKey, designKey, source, studio, test: false, assetOrigin: null });
        expect(`${r.text}${r.html}`).not.toMatch(/Get directions|Directions:|Email and text preferences/);
      }
    }
  });

  it("still shows the address and the portal link, which real emails carry", () => {
    const r = renderPreview({ templateKey: "booking_confirmation", designKey: "hone_default", source: "studio", studio, test: false, assetOrigin: null });
    expect(r.text).toContain("1 Sample Street");
    expect(r.text).toContain("Open your client portal");
  });
});

describe("designs no email uses yet", () => {
  it("are exactly these, and an email that is not sent yet is always one of them", () => {
    expect(TEMPLATE_KEYS.filter((k) => !templateDesignIsUsed(k)).sort()).toEqual([
      "client_cancel_confirmation", "postcare_aftercare", "refund_confirmation", "waitlist_confirmation",
      "waitlist_invitation_reminder", "waitlist_invitation_withdrawn",
    ]);
    for (const k of SENDABLE_TEMPLATE_KEYS) expect(TEMPLATES[k].notSentYet).toBeUndefined();
  });
});
