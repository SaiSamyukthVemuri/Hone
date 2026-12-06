import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const PORTAL_PAGE_PATH = path.resolve(
  __dirname,
  "../../../app/portal/page.tsx",
);
const PORTAL_SOURCE = readFileSync(PORTAL_PAGE_PATH, "utf8");

describe("portal gating computes the new card-authorization-needed placeholder", () => {
  it("exposes a showCardAuthorizationNeeded flag", () => {
    expect(PORTAL_SOURCE).toMatch(
      /const showCardAuthorizationNeeded\s*=\s*\n?\s*cardAuthTemplate != null &&\s*\n?\s*cardAuthSignatureSummary == null &&\s*\n?\s*activeCard === null;/,
    );
  });

  it("the flag participates in the Needs you visibility decision", () => {
    expect(PORTAL_SOURCE).toMatch(
      /const hasNeedsYou =[\s\S]*?\|\| showCardAuthorizationNeeded\b/,
    );
  });

  it("preserves the original showAddCardInNeedsYou gating shape (still requires signed at current version)", () => {
    expect(PORTAL_SOURCE).toMatch(
      /const showAddCardInNeedsYou\s*=\s*\n?\s*cardAuthTemplate != null &&\s*\n?\s*cardAuthSignedCurrent &&\s*\n?\s*activeCard === null &&\s*\n?\s*publishableKeyResolution\.ok;/,
    );
  });
});

describe("portal renders the State B placeholder copy when authorization is unsigned", () => {
  it("uses the heading 'Card authorization needed before adding a card'", () => {
    expect(PORTAL_SOURCE).toContain(
      "Card authorization needed before adding a card",
    );
  });

  it("tells the client to sign the form above", () => {
    expect(PORTAL_SOURCE).toContain(
      "please review",
    );
    expect(PORTAL_SOURCE).toContain("sign the card authorization form above");
  });

  it("no-charge wrapper is mode-aware: blanket promise only in test; live states later authorized charges", () => {
    expect(PORTAL_SOURCE).toMatch(
      /stripeLivemode\s*\n?\s*\? LIVE_SAVE_CARD_NOTE\s*\n?\s*: "No charge will be made when you add a card\."/,
    );
    expect(PORTAL_SOURCE).toMatch(
      /stripeLivemode\s*\n?\s*\? LIVE_SIGN_CARD_NOTE\s*\n?\s*: "No charge will be made when you sign or when you add a card\."/,
    );
  });

  it("renders a 'Review card authorization' deep-link to #forms-to-sign", () => {
    expect(PORTAL_SOURCE).toContain("Review card authorization");
    expect(PORTAL_SOURCE).toContain('href="#forms-to-sign"');
  });

  it("the unsigned forms section carries the matching id and scroll-margin", () => {
    expect(PORTAL_SOURCE).toContain('id="forms-to-sign"');
    expect(PORTAL_SOURCE).toContain("scroll-mt-20");
  });

  it("does NOT render the Add card form until cardAuthSigned is true", () => {
    expect(PORTAL_SOURCE).toMatch(
      /showAddCardInNeedsYou && publishableKeyResolution\.ok && \(/,
    );
  });
});

describe("portal renders the State C supporting copy in the Add card block", () => {
  it("includes 'You have signed card authorization.' supporting line", () => {
    expect(PORTAL_SOURCE).toContain("You have signed card authorization.");
  });

  it("repeats the no-charge reassurance inside the Add card block", () => {
    const occurrences =
      PORTAL_SOURCE.match(/No charge will be made when you add a card/g) ?? [];
    expect(occurrences.length).toBeGreaterThanOrEqual(2);
  });
});

describe("portal State A: no template configured copy", () => {
  it("uses 'Card setup is not available yet:' wording", () => {
    expect(PORTAL_SOURCE).toContain("Card setup is not available yet:");
  });

  it("explains the studio has not enabled online card setup", () => {
    expect(PORTAL_SOURCE).toContain(
      "the studio has not activated its card authorization form",
    );
  });

  it("the old terse 'Card-on-file authorization is not configured yet.' copy is gone", () => {
    expect(PORTAL_SOURCE).not.toContain(
      "Card-on-file authorization is not configured yet.",
    );
  });
});

const CARD_COMPONENT_PATH = path.resolve(
  __dirname,
  "../../../components/payment-method-card.tsx",
);
const CARD_SOURCE = readFileSync(CARD_COMPONENT_PATH, "utf8");

describe("practitioner PaymentMethodCard renders one of four explicit branches", () => {
  it("active card path renders brand/last4/expiry", () => {
    expect(CARD_SOURCE).toContain(
      "Card on file: {activeCard.brand} ending in {activeCard.last4}",
    );
  });

  it("'no template configured' block uses 'Card authorization template not configured'", () => {
    expect(CARD_SOURCE).toContain(
      "Card authorization template not configured",
    );
    expect(CARD_SOURCE).toContain(
      "Activate a card authorization consent template in Settings",
    );
  });

  it("'authorization not signed' block uses the exact heading from the spec", () => {
    expect(CARD_SOURCE).toContain("Card authorization not signed");
    expect(CARD_SOURCE).toContain(
      "This client cannot add a card on file yet because they have not\n        signed the card authorization form.",
    );
  });

  it("'authorization not signed' block tells Chloe what to tell the client", () => {
    expect(CARD_SOURCE).toContain(
      "Ask the client to open\n        their portal and complete Card authorization under Needs you.",
    );
    expect(CARD_SOURCE).toContain(
      "Once signed, the Add card option appears in their portal once the studio's payment setup is complete.",
    );
  });

  it("'signed but no card' block uses the calm follow-up copy", () => {
    expect(CARD_SOURCE).toContain(
      "Card authorization signed, but no card is on file yet.",
    );
    expect(CARD_SOURCE).toContain(
      "Ask the client to open the portal and add a card.",
    );
  });

  it("the prior terse 'No card on file.' italic line is gone (replaced by the four-branch render)", () => {
    expect(CARD_SOURCE).not.toMatch(/italic[^"]*">No card on file\./);
  });

  it("accepts the two new gating props", () => {
    expect(CARD_SOURCE).toMatch(
      /cardAuthorizationTemplateExists:\s*boolean/,
    );
    expect(CARD_SOURCE).toMatch(/cardAuthorizationSigned:\s*boolean/);
  });

  it("does not render Charge / Replace / Remove affordances (still read-only per PR #135)", () => {
    const codeOnly = CARD_SOURCE.replace(/\/\*[\s\S]*?\*\//g, "").replace(
      /^\s*\/\/.*$/gm,
      "",
    );
    expect(codeOnly).not.toMatch(/>Charge</);
    expect(codeOnly).not.toMatch(/>Remove card</);
    expect(codeOnly).not.toMatch(/>Replace card</);
  });

  it("does not import the Supabase admin client", () => {
    expect(CARD_SOURCE).not.toMatch(/admin-server|createAdminClient/);
  });
});

const ELIGIBILITY_PATH = path.resolve(
  __dirname,
  "../../../lib/billing/manual-fee-eligibility.ts",
);
const ELIGIBILITY_SOURCE = readFileSync(ELIGIBILITY_PATH, "utf8");

describe("manual fee eligibility blocked reasons use the new practitioner-actionable copy", () => {
  it("the 'no card on file' reason now tells Chloe what to ask the client", () => {
    expect(ELIGIBILITY_SOURCE).toContain(
      "Ask the client to open their portal and add a card.",
    );
    expect(ELIGIBILITY_SOURCE).toContain(
      "They must first sign card authorization in the portal",
    );
  });

  it("the 'card lacks signature' reason matches the PaymentMethodCard heading", () => {
    expect(ELIGIBILITY_SOURCE).toContain(
      "Card authorization not signed. The client must sign card authorization in the portal before a card can be added or a manual fee can be prepared.",
    );
  });

  it("the old terse 'Card on file has no signed card authorization.' line is gone", () => {
    expect(ELIGIBILITY_SOURCE).not.toMatch(
      /push\(\s*["']Card on file has no signed card authorization\.["']/,
    );
  });

  it("no PaymentIntent / charges / refunds / Checkout / live-mode code was added", () => {
    expect(ELIGIBILITY_SOURCE).not.toMatch(/paymentIntents\.create/);
    expect(ELIGIBILITY_SOURCE).not.toMatch(/charges\.create/);
    expect(ELIGIBILITY_SOURCE).not.toMatch(/refunds\.create/);
    expect(ELIGIBILITY_SOURCE).not.toMatch(/checkout\.sessions/);
    expect(ELIGIBILITY_SOURCE).not.toMatch(/STRIPE_ALLOW_LIVE_MODE=true/);
  });
});
