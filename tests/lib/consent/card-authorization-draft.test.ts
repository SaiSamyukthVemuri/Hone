import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  CARD_AUTHORIZATION_DRAFT_V1_TITLE,
  CARD_AUTHORIZATION_DRAFT_V1_BODY,
  CARD_AUTHORIZATION_DRAFT_V1_BODY_LENGTH,
} from "@/lib/consent/card-authorization-draft";

describe("CARD_AUTHORIZATION_DRAFT_V1_TITLE", () => {
  it("is the product-ready title, not 'test'", () => {
    expect(CARD_AUTHORIZATION_DRAFT_V1_TITLE).toBe("Card on file authorization");
    expect(CARD_AUTHORIZATION_DRAFT_V1_TITLE).not.toBe("test");
  });

  it("is short enough to satisfy the DB CHECK on title length", () => {
    expect(CARD_AUTHORIZATION_DRAFT_V1_TITLE.length).toBeGreaterThanOrEqual(1);
    expect(CARD_AUTHORIZATION_DRAFT_V1_TITLE.length).toBeLessThanOrEqual(160);
  });
});

describe("CARD_AUTHORIZATION_DRAFT_V1_BODY: required coverage", () => {
  it("covers Card on file (Stripe, no full PAN/CVC, replaceable)", () => {
    expect(CARD_AUTHORIZATION_DRAFT_V1_BODY).toMatch(/Card on file/i);
    expect(CARD_AUTHORIZATION_DRAFT_V1_BODY).toMatch(/Stripe/);
    expect(CARD_AUTHORIZATION_DRAFT_V1_BODY).toMatch(
      /do not store my full card number/i,
    );
    expect(CARD_AUTHORIZATION_DRAFT_V1_BODY).toMatch(/security code/i);
    expect(CARD_AUTHORIZATION_DRAFT_V1_BODY).toMatch(/replace this card/i);
  });

  it("covers off-session completed-session charges", () => {
    expect(CARD_AUTHORIZATION_DRAFT_V1_BODY).toMatch(
      /Charges for completed sessions/i,
    );
    expect(CARD_AUTHORIZATION_DRAFT_V1_BODY).toMatch(/off-session charge/i);
    expect(CARD_AUTHORIZATION_DRAFT_V1_BODY).toMatch(
      /confirmed by the practitioner/i,
    );
    expect(CARD_AUTHORIZATION_DRAFT_V1_BODY).toMatch(/actual treatment/i);
  });

  it("covers late cancellation fees with policy reference", () => {
    expect(CARD_AUTHORIZATION_DRAFT_V1_BODY).toMatch(/Late cancellation fees/i);
    expect(CARD_AUTHORIZATION_DRAFT_V1_BODY).toMatch(/cancellation policy/i);
  });

  it("covers no-show fees with policy reference", () => {
    expect(CARD_AUTHORIZATION_DRAFT_V1_BODY).toMatch(/No-show fees/i);
    expect(CARD_AUTHORIZATION_DRAFT_V1_BODY).toMatch(/no-show policy/i);
  });

  it("covers receipts, refunds, disputes at a high level", () => {
    expect(CARD_AUTHORIZATION_DRAFT_V1_BODY).toMatch(
      /Receipts, refunds, and disputes/i,
    );
    expect(CARD_AUTHORIZATION_DRAFT_V1_BODY).toMatch(/refund policy/i);
    expect(CARD_AUTHORIZATION_DRAFT_V1_BODY).toMatch(/chargeback/i);
  });

  it("covers payment processing + privacy", () => {
    expect(CARD_AUTHORIZATION_DRAFT_V1_BODY).toMatch(
      /Payment processing and privacy/i,
    );
    expect(CARD_AUTHORIZATION_DRAFT_V1_BODY).toMatch(/PCI-compliant/);
    expect(CARD_AUTHORIZATION_DRAFT_V1_BODY).toMatch(/privacy policy/i);
  });

  it("covers scope and revocation", () => {
    expect(CARD_AUTHORIZATION_DRAFT_V1_BODY).toMatch(/Scope and revocation/i);
    expect(CARD_AUTHORIZATION_DRAFT_V1_BODY).toMatch(/replace the card/i);
    expect(CARD_AUTHORIZATION_DRAFT_V1_BODY).toMatch(/remove the card/i);
    expect(CARD_AUTHORIZATION_DRAFT_V1_BODY).toMatch(/revoke this authorization/i);
  });
});

describe("CARD_AUTHORIZATION_DRAFT_V1_BODY: risk avoidance", () => {
  it("does NOT contain a chargeback waiver", () => {
    expect(CARD_AUTHORIZATION_DRAFT_V1_BODY).not.toMatch(
      /waive[^.]{0,40}chargeback/i,
    );
    expect(CARD_AUTHORIZATION_DRAFT_V1_BODY).not.toMatch(
      /forfeit[^.]{0,40}chargeback/i,
    );
    expect(CARD_AUTHORIZATION_DRAFT_V1_BODY).toMatch(
      /does not waive my dispute rights/i,
    );
  });

  it("does NOT contain unbounded charge language", () => {
    expect(CARD_AUTHORIZATION_DRAFT_V1_BODY).not.toMatch(
      /any amount[\s\S]{0,40}any time/i,
    );
  });

  it("does NOT contain blanket non-refundable language", () => {
    expect(CARD_AUTHORIZATION_DRAFT_V1_BODY).not.toMatch(
      /non-refundable[\s\S]{0,40}all circumstances/i,
    );
  });

  it("does NOT contain unresolved {{ }} placeholders", () => {
    expect(CARD_AUTHORIZATION_DRAFT_V1_BODY).not.toMatch(/\{\{[^}]+\}\}/);
  });

  it("does NOT claim legal approval", () => {
    expect(CARD_AUTHORIZATION_DRAFT_V1_BODY).not.toMatch(/legally approved/i);
    expect(CARD_AUTHORIZATION_DRAFT_V1_BODY).not.toMatch(
      /reviewed by counsel/i,
    );
  });

  it("does NOT carry the draft / pre-legal-review disclaimer in the client-facing body", () => {
    expect(CARD_AUTHORIZATION_DRAFT_V1_BODY).not.toMatch(/draft prepared/i);
    expect(CARD_AUTHORIZATION_DRAFT_V1_BODY).not.toMatch(/software provider/i);
    expect(CARD_AUTHORIZATION_DRAFT_V1_BODY).not.toMatch(
      /legal review before live charges/i,
    );
  });
});

describe("CARD_AUTHORIZATION_DRAFT_V1_BODY: source-of-truth boundary", () => {

  it("the file header comment block carries the no-legal-approval boundary", () => {
    const src = readFileSync(
      path.resolve(
        __dirname,
        "../../../lib/consent/card-authorization-draft.ts",
      ),
      "utf8",
    );
    expect(src).toMatch(/NOT legally approved/);
    expect(src).toMatch(/legal[\s\S]{0,10}counsel must review/i);
  });
});

describe("CARD_AUTHORIZATION_DRAFT_V1_BODY: length + format", () => {
  it("satisfies the consent_form_templates.body CHECK (1 to 20000 chars)", () => {
    expect(CARD_AUTHORIZATION_DRAFT_V1_BODY_LENGTH).toBeGreaterThanOrEqual(1);
    expect(CARD_AUTHORIZATION_DRAFT_V1_BODY_LENGTH).toBeLessThanOrEqual(20000);
  });

  it("is substantially longer than the prior 'test' placeholder", () => {
    expect(CARD_AUTHORIZATION_DRAFT_V1_BODY_LENGTH).toBeGreaterThan(1000);
  });

  it("is studio-agnostic (no hardcoded studio names)", () => {
    expect(CARD_AUTHORIZATION_DRAFT_V1_BODY).not.toMatch(/Willow/i);
    expect(CARD_AUTHORIZATION_DRAFT_V1_BODY).not.toMatch(/My Studio/);
    expect(CARD_AUTHORIZATION_DRAFT_V1_BODY).toMatch(/this studio/i);
  });
});
