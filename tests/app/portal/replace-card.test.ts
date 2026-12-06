import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const PORTAL_PAGE = path.resolve(
  __dirname,
  "../../../app/portal/page.tsx",
);
const PORTAL_PAGE_SOURCE = readFileSync(PORTAL_PAGE, "utf8");

const PORTAL_CARD_COMPONENT = path.resolve(
  __dirname,
  "../../../app/portal/PortalCardOnFileCard.tsx",
);
const PORTAL_CARD_SOURCE = readFileSync(PORTAL_CARD_COMPONENT, "utf8");

const PORTAL_FORM = path.resolve(
  __dirname,
  "../../../app/portal/PortalPaymentMethodForm.tsx",
);
const PORTAL_FORM_SOURCE = readFileSync(PORTAL_FORM, "utf8");
const SHARED_CARD_COPY = readFileSync(
  path.resolve(__dirname, "../../../lib/payments/portal-card-copy.ts"),
  "utf8",
);

const ACTION_FILE = path.resolve(
  __dirname,
  "../../../app/portal/payment-method-actions.ts",
);
const ACTION_SOURCE = readFileSync(ACTION_FILE, "utf8");

describe("portal replace-card surface (PR #151)", () => {
  it("PortalCardOnFileCard surfaces the test-mode disclaimer", () => {
    expect(SHARED_CARD_COPY).toMatch(
      /Test mode only\. No live card will be charged\./,
    );
    expect(PORTAL_CARD_SOURCE).toMatch(/\{TEST_MODE_CARD_NOTE\}/);
    expect(PORTAL_CARD_SOURCE).not.toMatch(/\byour card will be charged\b/i);
    expect(PORTAL_CARD_SOURCE).not.toMatch(/\bwe will charge\b/i);
  });

  describe("lawyer-approved LIVE authorization copy (2026-07-04)", () => {
    it("card-on-file card shows the approved authorization block in live mode", () => {
      expect(PORTAL_CARD_SOURCE).toMatch(/Card-on-file authorization/);
      expect(PORTAL_CARD_SOURCE).toMatch(
        /By saving a payment card on file, you authorize \{studio\}/,
      );
      expect(PORTAL_CARD_SOURCE).toMatch(/no-show fees;/);
      expect(PORTAL_CARD_SOURCE).toMatch(/late-cancellation fees;/);
      expect(PORTAL_CARD_SOURCE).toMatch(
        /not[\s\S]{0,40}the treatment provider or merchant of record/,
      );
      expect(PORTAL_CARD_SOURCE).toMatch(
        /You may contact \{studio\} with any questions about charges, refunds/,
      );
      expect(PORTAL_CARD_SOURCE).toMatch(/studioName/);
      expect(PORTAL_CARD_SOURCE).toMatch(/livemode \?/);
    });

    it("replace-card form shows the approved replace authorization in live mode", () => {
      expect(PORTAL_FORM_SOURCE).toMatch(
        /Saving a new card will replace the current card on file for \$\{studio\}/,
      );
      expect(PORTAL_FORM_SOURCE).toMatch(
        /you authorize \$\{studio\} to charge it for amounts you have agreed to pay/,
      );
      expect(PORTAL_FORM_SOURCE).toMatch(/studioName/);
    });

    it("preserves the mode-gated test-mode warning (shared constant)", () => {
      expect(PORTAL_CARD_SOURCE).toMatch(/TEST_MODE_CARD_NOTE/);
      expect(PORTAL_FORM_SOURCE).toMatch(/TEST_MODE_CARD_NOTE/);
      expect(SHARED_CARD_COPY).toMatch(/Test mode only/);
    });
  });

  it("portal payment-method action requires a portal session", () => {
    expect(ACTION_SOURCE).toMatch(/getCurrentPortalSession\(/);
  });

  it("portal payment-method action refuses archived clients", () => {
    expect(ACTION_SOURCE).toMatch(/archived_at/);
    expect(ACTION_SOURCE).toMatch(/archived_at != null|archived_at !== null/);
  });

  it("portal payment-method action passes card_authorization_signature_id to the SetupIntent", () => {
    expect(ACTION_SOURCE).toMatch(
      /cardAuthorizationSignatureId:\s*(signature\.id|cardAuth\.signatureId)/,
    );
  });

  it("portal payment-method action does NOT call paymentIntents.create, charges.create, refunds.create, or checkout.sessions", () => {
    expect(ACTION_SOURCE).not.toMatch(/paymentIntents\.create/);
    expect(ACTION_SOURCE).not.toMatch(/charges\.create/);
    expect(ACTION_SOURCE).not.toMatch(/refunds\.create/);
    expect(ACTION_SOURCE).not.toMatch(/checkout\.sessions/);
  });

  it("PortalPaymentMethodForm does NOT call paymentIntents/charges/refunds directly", () => {
    expect(PORTAL_FORM_SOURCE).not.toMatch(/paymentIntents\.create/);
    expect(PORTAL_FORM_SOURCE).not.toMatch(/charges\.create/);
    expect(PORTAL_FORM_SOURCE).not.toMatch(/refunds\.create/);
    expect(PORTAL_FORM_SOURCE).not.toMatch(/checkout\.sessions/);
  });

  it("PortalCardOnFileCard does NOT call paymentIntents/charges/refunds directly", () => {
    expect(PORTAL_CARD_SOURCE).not.toMatch(/paymentIntents\.create/);
    expect(PORTAL_CARD_SOURCE).not.toMatch(/charges\.create/);
    expect(PORTAL_CARD_SOURCE).not.toMatch(/refunds\.create/);
    expect(PORTAL_CARD_SOURCE).not.toMatch(/checkout\.sessions/);
  });
});

describe("portal replace-card auto-start (PR #152)", () => {
  it("PortalCardOnFileCard passes autoStart to PortalPaymentMethodForm in replace mode", () => {
    expect(PORTAL_CARD_SOURCE).toMatch(/<PortalPaymentMethodForm[\s\S]*?autoStart[\s\S]*?\/>/);
    expect(PORTAL_CARD_SOURCE).toMatch(/mode="replace"/);
  });

  it("PortalPaymentMethodForm declares an autoStart prop with a sensible default", () => {
    expect(PORTAL_FORM_SOURCE).toMatch(/autoStart\?\s*:\s*boolean/);
    expect(PORTAL_FORM_SOURCE).toMatch(/autoStart\s*=\s*false/);
  });

  it("PortalPaymentMethodForm guards auto-start against double-fire (useRef)", () => {
    expect(PORTAL_FORM_SOURCE).toMatch(/autoStartedRef\s*=\s*useRef/);
    expect(PORTAL_FORM_SOURCE).toMatch(/autoStartedRef\.current/);
  });

  it("PortalPaymentMethodForm exposes the 'Preparing secure card form...' loading copy", () => {
    expect(PORTAL_FORM_SOURCE).toMatch(/Preparing secure card form\.\.\./);
  });

  it("PortalPaymentMethodForm exposes the start-failure copy", () => {
    expect(PORTAL_FORM_SOURCE).toMatch(
      /We could not open the secure card form\. Please try again\./,
    );
  });

  it("Add mode default is autoStart=false (the existing manual click stays)", () => {
    expect(PORTAL_PAGE_SOURCE).toMatch(/<PortalPaymentMethodForm[\s\S]*?publishableKey=/);
    const addMatch = PORTAL_PAGE_SOURCE.match(
      /<PortalPaymentMethodForm[\s\S]*?publishableKey=\{[^}]+\}[\s\S]*?\/>/,
    );
    expect(addMatch).not.toBeNull();
    const addBlock = addMatch?.[0] ?? "";
    expect(addBlock).not.toMatch(/autoStart/);
    expect(addBlock).not.toMatch(/mode="replace"/);
  });
});
