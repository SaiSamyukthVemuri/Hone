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
      /const hasCardTask = [^;]*\bshowCardAuthorizationNeeded\b[^;]*;\s*const hasNeedsYou =[^;]*\|\| hasCardTask\b/,
    );
  });
  it("preserves the original showAddCardInNeedsYou gating shape (still requires signed at current version)", () => {
    expect(PORTAL_SOURCE).toMatch(
      /const showAddCardInNeedsYou\s*=\s*\n?\s*cardAuthTemplate != null &&\s*\n?\s*cardAuthSignedCurrent &&\s*\n?\s*activeCard === null &&\s*\n?\s*publishableKeyResolution\.ok;/,
    );
  });
});
describe("portal renders the State B placeholder copy when authorization is unsigned", () => {
  it("no-charge wrapper is mode-aware: blanket promise only in test; live states later authorized charges", () => {
    expect(PORTAL_SOURCE).toMatch(
      /stripeLivemode\s*\n?\s*\? LIVE_SAVE_CARD_NOTE\s*\n?\s*: "No charge will be made when you add a card\."/,
    );
    expect(PORTAL_SOURCE).toMatch(
      /stripeLivemode\s*\n?\s*\? LIVE_SIGN_CARD_NOTE\s*\n?\s*: "No charge will be made when you sign or when you add a card\."/,
    );
  });
  it("does NOT render the Add card form until cardAuthSigned is true", () => {
    expect(PORTAL_SOURCE).toMatch(
      /showAddCardInNeedsYou && publishableKeyResolution\.ok && \(/,
    );
  });
});
describe("portal renders the State C supporting copy in the Add card block", () => {
  it("repeats the no-charge reassurance inside the Add card block", () => {
    const occurrences =
      PORTAL_SOURCE.match(/No charge will be made when you add a card/g) ?? [];
    expect(occurrences.length).toBeGreaterThanOrEqual(2);
  });
});
describe("portal State A: no template configured copy", () => {
  it("explains the studio has not enabled online card setup", () => {
    expect(PORTAL_SOURCE).toContain(
      "doesn’t take cards online yet. Contact the studio with any payment questions.",
    );
  });
});
const CARD_COMPONENT_PATH = path.resolve(
  __dirname,
  "../../../components/payment-method-card.tsx",
);
const CARD_SOURCE = readFileSync(CARD_COMPONENT_PATH, "utf8");
describe("practitioner PaymentMethodCard renders one of four explicit branches", () => {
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
