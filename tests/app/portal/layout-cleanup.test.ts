import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const PORTAL_PATH = path.resolve(
  __dirname,
  "../../../app/portal/page.tsx",
);
const SOURCE = readFileSync(PORTAL_PATH, "utf8");

describe("header now carries the Email <studio> contact action", () => {
  it("renders an Email button gated on contactHref in the header cluster", () => {
    const headerBlock =
      SOURCE.match(/<header[\s\S]*?<\/header>/)?.[0] ?? "";
    expect(headerBlock).toMatch(/\{contactHref && \(/);
    expect(headerBlock).toMatch(/Email \{studio\.name\}/);
    expect(headerBlock).toMatch(/<form action=\{portalLogoutAction\}>/);
    const contactIdx = headerBlock.indexOf("{contactHref &&");
    const logoutIdx = headerBlock.indexOf("portalLogoutAction");
    expect(contactIdx).toBeGreaterThan(-1);
    expect(logoutIdx).toBeGreaterThan(contactIdx);
  });

  it("the right cluster is laid out as a horizontal row (PR #166)", () => {
    const headerBlock =
      SOURCE.match(/<header[\s\S]*?<\/header>/)?.[0] ?? "";
    expect(headerBlock).toMatch(
      /<div className="flex flex-row items-center gap-4">/,
    );
    expect(headerBlock).not.toMatch(
      /<div className="flex flex-col items-end gap-3">/,
    );
  });

  it("the legacy bottom 'Need help?' heading is gone", () => {
    expect(SOURCE).not.toMatch(/<h3[^>]*>\s*Need help\?\s*</);
  });

  it("the legacy 'Email <studio>' button at the bottom of Your info is gone", () => {
    const occurrences =
      SOURCE.match(/Email \{studio\.name\}/g) ?? [];
    expect(occurrences.length).toBe(1);
  });
});

describe("section headings reflect the new top-level structure", () => {
  it("the legacy 'Your info' h2 is gone", () => {
    expect(SOURCE).not.toMatch(/>\s*Your info\s*</);
  });

  it("Appointments has an h2 heading", () => {
    expect(SOURCE).toMatch(/<h2[^>]*>\s*Appointments\s*</);
  });

  it("Care instructions has an h2 heading (promoted out of Your info)", () => {
    expect(SOURCE).toMatch(/<h2[^>]*>\s*Care instructions\s*</);
  });

  it("Forms and records has an h2 heading", () => {
    expect(SOURCE).toMatch(/<h2[^>]*>\s*Forms and records\s*</);
  });

  it("the legacy 'Signed forms' h3 is replaced by 'Completed forms'", () => {
    expect(SOURCE).not.toMatch(/>\s*Signed forms\s*</);
    expect(SOURCE).toMatch(/<h3[^>]*>\s*Completed forms\s*</);
  });

  it("the Needs you section is still present and unchanged", () => {
    expect(SOURCE).toMatch(/>\s*Needs you\s*</);
    expect(SOURCE).toMatch(/\{hasNeedsYou \?/);
  });
});

describe("care instructions are open by default", () => {
  it("the care-instructions <details> carries the open attribute", () => {
    expect(SOURCE).toMatch(/<details open className="flex flex-col gap-2">/);
  });

  it("only one <details> wraps the care content (no legacy duplicate)", () => {
    const careHeadingOccurrences =
      SOURCE.match(/>\s*Care instructions\s*</g) ?? [];
    expect(careHeadingOccurrences.length).toBe(1);
  });

  it("the inner summary reads 'Review these before and after your appointment.'", () => {
    expect(SOURCE).toContain(
      "Review these before and after your appointment.",
    );
  });
});

describe("completed forms render as quiet records, not actionable cards", () => {
  it("non-photo rows use 'Completed ' as the caption prefix", () => {
    expect(SOURCE).toMatch(/:\s*"Completed ";/);
    expect(SOURCE).not.toMatch(/:\s*"Signed ";/);
  });

  it("rows drop the heavy bordered card style and use a soft border-top divider list", () => {
    const completedFormsBlock =
      SOURCE.match(
        /\{signedConsentTemplates\.length > 0 && \(([\s\S]*?)\)\}/,
      )?.[1] ?? "";
    expect(completedFormsBlock).toMatch(/border-t py-3/);
    expect(completedFormsBlock).not.toMatch(
      /backgroundColor:\s*"#FAFAF7"[\s\S]{0,200}border:\s*"1px solid #E5E2D9"/,
    );
  });

  it("a footnote sets expectations honestly: a viewable copy is coming soon", () => {
    expect(SOURCE).toContain(
      "A viewable copy of signed forms is coming soon.",
    );
  });

  it("title rows lost the bold weight (no longer reads as a button label)", () => {
    const completedFormsBlock =
      SOURCE.match(
        /\{signedConsentTemplates\.length > 0 && \(([\s\S]*?)\)\}/,
      )?.[1] ?? "";
    expect(completedFormsBlock).not.toMatch(
      /\{t\.title\}[\s\S]{0,300}font-medium/,
    );
  });
});

describe("PR #158 card-authorization guidance is preserved", () => {
  it("the Card authorization needed placeholder still renders", () => {
    expect(SOURCE).toContain(
      "Card authorization needed before adding a card",
    );
  });

  it("the deep-link button + #forms-to-sign anchor both still exist", () => {
    expect(SOURCE).toContain('href="#forms-to-sign"');
    expect(SOURCE).toContain('id="forms-to-sign"');
  });

  it("the State C supporting line in the Add card block still exists", () => {
    expect(SOURCE).toContain("You have signed card authorization.");
  });

  it("the Add card form is still gated on cardAuthSigned + publishable key ok", () => {
    expect(SOURCE).toMatch(
      /showAddCardInNeedsYou && publishableKeyResolution\.ok && \(/,
    );
  });

  it("the State A 'card setup not available' wording still exists", () => {
    expect(SOURCE).toContain("Card setup is not available yet:");
  });
});

describe("no payment behavior added", () => {
  it("portal page does not call PaymentIntent / Charge / Refund / Checkout / live-mode", () => {
    expect(SOURCE).not.toMatch(/paymentIntents\.create/);
    expect(SOURCE).not.toMatch(/charges\.create/);
    expect(SOURCE).not.toMatch(/refunds\.create/);
    expect(SOURCE).not.toMatch(/checkout\.sessions/);
    expect(SOURCE).not.toMatch(/STRIPE_ALLOW_LIVE_MODE=true/);
  });

  it("portal page does not import the Supabase admin client", () => {
    expect(SOURCE).not.toMatch(/admin-server|createAdminClient/);
  });
});
