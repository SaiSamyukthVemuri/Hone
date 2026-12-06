import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const CARD = readFileSync(
  path.resolve(__dirname, "../../../components/session-payment-prepare-card.tsx"),
  "utf8",
);

const amountRegion = CARD.slice(
  CARD.indexOf('data-testid="authoritative-amount"') - 900,
  CARD.indexOf('name="internal_note"'),
);

describe("the reference is displayed; the FINAL charge is the editable total", () => {
  it("renders the server reference and submits it only as a stale-price check", () => {
    expect(amountRegion).toMatch(/formatCadFromCents\(amount\.amountCents\)/);
    expect(amountRegion).toMatch(/name="expected_amount_cents"/);
    expect(amountRegion).toMatch(/type="hidden"/);
  });

  it("the reference itself is never an input", () => {
    const referenceTag = CARD.slice(
      CARD.lastIndexOf("<", CARD.indexOf('data-testid="authoritative-amount"')),
      CARD.indexOf('data-testid="authoritative-amount"'),
    );
    expect(referenceTag).not.toMatch(/<input/);
  });

  it("the legacy unguarded amount field is gone for good", () => {
    expect(CARD).not.toMatch(/name="amount_dollars"/);
    expect(CARD).not.toMatch(/aria-label="Amount in Canadian dollars"/);
    expect(CARD).not.toMatch(/suggestedAmount/);
    expect(CARD).not.toMatch(/You can adjust before preparing/);
  });

  it("parses the typed total with the SAME parser the server uses", () => {
    expect(CARD).toMatch(
      /import \{[\s\S]{0,200}parseCadAmountToCents[\s\S]{0,120}\} from "@\/lib\/billing\/cad-amount"/,
    );
    expect(CARD).toMatch(/parseCadAmountToCents\(\s*finalAmount,/);
  });

  it("names the booked service and its duration beside the reference", () => {
    expect(amountRegion).toMatch(/Booked service/);
    expect(amountRegion).toMatch(/\{amount\.serviceName\}/);
    expect(amountRegion).toMatch(/amount\.durationMinutes != null/);
  });

  it("states the source truthfully for both pricing paths", () => {
    expect(amountRegion).toMatch(/amount\.source === "custom_pricing"/);
    expect(amountRegion).toMatch(/Client-specific price for this service\./);
    expect(amountRegion).toMatch(/Booked service price\./);
    expect(amountRegion).toMatch(/amount\.customPricingNote/);
  });

  it("blocked pricing replaces the form with a calm reason — never a blank box", () => {
    expect(CARD).toMatch(/data-testid="pricing-blocked"/);
    expect(CARD).toMatch(/presentation\.unresolvedExplanation/);
    const PERM_MSG = readFileSync(
      path.join(process.cwd(), "lib/billing/ready-control-permission.ts"),
      "utf8",
    );
    expect(PERM_MSG).toMatch(/unresolvedAmountMessage\(amountResult\)/);
    expect(CARD).toMatch(/const stripeForm = presentation\.prepareFormAmount !== null && eligibleDetails \? \(\s*<PrepareForm/);
    const PERM_PF = readFileSync(
      path.join(process.cwd(), "lib/billing/ready-control-permission.ts"),
      "utf8",
    );
    expect(PERM_PF).toMatch(
      /showPrepareForm && amountResult\?\.kind === "resolved" \? amountResult : null/,
    );
  });

  it("carries no historical-session-price fallback", () => {
    const code = CARD.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    expect(code).not.toMatch(/pricePaidCents != null\s*\n?\s*\?/);
    expect(code).not.toMatch(/Suggestion from session price/);
  });
});
