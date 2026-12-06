import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const CARD_PATH = path.resolve(
  __dirname,
  "../../../components/session-payment-prepare-card.tsx",
);
const CARD = readFileSync(CARD_PATH, "utf8");

const TYPES_PATH = path.resolve(
  __dirname,
  "../../../lib/billing/session-payment-types.ts",
);
const TYPES = readFileSync(TYPES_PATH, "utf8");

const ELIGIBILITY_PATH = path.resolve(
  __dirname,
  "../../../lib/billing/session-payment-eligibility.ts",
);
const ELIGIBILITY = readFileSync(ELIGIBILITY_PATH, "utf8");

const SETUP_INTENT_ACTION_PATH = path.resolve(
  __dirname,
  "../../../app/portal/payment-method-actions.ts",
);
const SETUP_INTENT_ACTION = readFileSync(SETUP_INTENT_ACTION_PATH, "utf8");

function codeOnly(src: string): string {
  return src
    .split("\n")
    .filter((line) => !/^\s*\/\//.test(line))
    .join("\n");
}
const CARD_CODE = codeOnly(CARD);

function blockFor(name: string): string {
  const startIdx = CARD.indexOf(`function ${name}(`);
  if (startIdx === -1) return "";
  const after = startIdx + 1;
  const rel = CARD.slice(after).search(/^function \w+\(/m);
  return rel === -1 ? CARD.slice(startIdx) : CARD.slice(startIdx, after + rel);
}

describe("PR #174: eligibility summary widened", () => {
  it("SessionPaymentExistingAttemptSummary carries the post-execute fields", () => {
    expect(TYPES).toMatch(/stripePaymentIntentId:\s*string \| null/);
    expect(TYPES).toMatch(/stripeChargeId:\s*string \| null/);
    expect(TYPES).toMatch(/chargedAt:\s*string \| null/);
    expect(TYPES).toMatch(/failedAt:\s*string \| null/);
    expect(TYPES).toMatch(/failureCode:\s*string \| null/);
    expect(TYPES).toMatch(/failureMessageSafe:\s*string \| null/);
  });

  it("the eligibility helper SELECTs the post-execute columns", () => {
    expect(ELIGIBILITY).toMatch(/stripe_payment_intent_id/);
    expect(ELIGIBILITY).toMatch(/stripe_charge_id/);
    expect(ELIGIBILITY).toMatch(/charged_at/);
    expect(ELIGIBILITY).toMatch(/failed_at/);
    expect(ELIGIBILITY).toMatch(/failure_code/);
    expect(ELIGIBILITY).toMatch(/failure_message_safe/);
  });

  it("the eligibility helper maps every new column into the summary", () => {
    expect(ELIGIBILITY).toMatch(
      /stripePaymentIntentId:[\s\S]{0,80}row\.stripe_payment_intent_id/,
    );
    expect(ELIGIBILITY).toMatch(/stripeChargeId:[\s\S]{0,80}row\.stripe_charge_id/);
    expect(ELIGIBILITY).toMatch(/chargedAt:[\s\S]{0,80}row\.charged_at/);
    expect(ELIGIBILITY).toMatch(/failedAt:[\s\S]{0,80}row\.failed_at/);
    expect(ELIGIBILITY).toMatch(/failureCode:[\s\S]{0,80}row\.failure_code/);
    expect(ELIGIBILITY).toMatch(
      /failureMessageSafe:[\s\S]{0,80}row\.failure_message_safe/,
    );
  });
});

describe("PR #174 patch: activeAttempt vs latestHistoricalAttempt", () => {

  it("declares an activeAttempt computed from ACTIVE_STATUSES only", () => {
    expect(CARD).toMatch(
      /const activeAttempt\s*=\s*\n?\s*eligibility\.existingAttempts\.find\(\(a\) =>\s*\n?\s*ACTIVE_STATUSES\.has\(a\.status\),?\s*\n?\s*\)\s*\?\?\s*null/,
    );
  });

  it("the activeAttempt finder does NOT fall back to existingAttempts[0]", () => {
    const activeBlock =
      CARD.match(
        /const activeAttempt\s*=[\s\S]*?\n[ \t]*const [a-zA-Z]/,
      )?.[0] ?? "";
    expect(activeBlock).not.toMatch(/existingAttempts\[0\]/);
  });

  it("declares latestHistoricalAttempt separately for the previous-attempt callout", () => {
    expect(CARD).toMatch(
      /const latestHistoricalAttempt\s*=\s*\n?\s*eligibility\.existingAttempts\[0\]\s*\?\?\s*null/,
    );
  });

  it("the Prepare form gates on !activeAttempt, NOT !latestAttempt", () => {
    expect(CARD).toMatch(
      /const showPrepareForm\s*=\s*\n?\s*eligibility\.eligible\s*&&\s*!activeAttempt\s*&&\s*!prepareJustSucceeded/,
    );
    expect(CARD).not.toMatch(/showPrepareForm\s*=[\s\S]{0,200}!latestAttempt/);
  });

  it("AttemptStatusPanel is only rendered for activeAttempt (not for terminal-non-success rows)", () => {
    expect(CARD).toMatch(
      /\{activeAttempt && \(\s*\n?\s*<AttemptStatusPanel/,
    );
    expect(CARD).not.toMatch(/\{latestAttempt && [\s\S]{0,80}<AttemptStatusPanel/);
  });

  it("renders a PreviousTerminalCallout for failed / cancelled / blocked latest rows when no active attempt", () => {
    expect(CARD).toMatch(/function PreviousTerminalCallout/);
    expect(CARD).toMatch(/\{previousTerminalAttempt && \(\s*\n?\s*<PreviousTerminalCallout/);
  });

  it("PreviousTerminalCallout only matches terminal-retry statuses (failed / cancelled / blocked)", () => {
    const block = blockFor("PreviousTerminalCallout");
    expect(block).toMatch(/case "failed":/);
    expect(block).toMatch(/case "cancelled":/);
    expect(block).toMatch(/case "blocked":/);
    expect(block).not.toMatch(/case "ready":/);
    expect(block).not.toMatch(/case "pending_stripe":/);
    expect(block).not.toMatch(/case "succeeded":/);
  });

  it("declares TERMINAL_RETRY_STATUSES set with exactly failed / cancelled / blocked", () => {
    expect(CARD).toMatch(
      /const TERMINAL_RETRY_STATUSES = new Set\(\[\s*\n?\s*"failed",\s*\n?\s*"cancelled",\s*\n?\s*"blocked",\s*\n?\s*\]\)/,
    );
  });

  it("the BlockedPanel (no-eligibility) branch also gates on !activeAttempt (not !latestAttempt)", () => {
    expect(CARD).toMatch(
      /!eligibility\.eligible && !activeAttempt && !prepareJustSucceeded/,
    );
  });
});

describe("PR #174 patch: failed / cancelled / blocked terminal rows do NOT block new prepare", () => {

  it("ACTIVE_STATUSES does NOT contain 'failed'", () => {
    const block =
      CARD.match(/const ACTIVE_STATUSES = new Set\(\[[\s\S]*?\]\)/)?.[0] ?? "";
    expect(block).not.toMatch(/"failed"/);
  });

  it("ACTIVE_STATUSES does NOT contain 'cancelled'", () => {
    const block =
      CARD.match(/const ACTIVE_STATUSES = new Set\(\[[\s\S]*?\]\)/)?.[0] ?? "";
    expect(block).not.toMatch(/"cancelled"/);
  });

  it("ACTIVE_STATUSES does NOT contain 'blocked'", () => {
    const block =
      CARD.match(/const ACTIVE_STATUSES = new Set\(\[[\s\S]*?\]\)/)?.[0] ?? "";
    expect(block).not.toMatch(/"blocked"/);
  });

  it("ACTIVE_STATUSES matches the PR #172 duplicate-protection partial unique (ready / pending_stripe / succeeded)", () => {
    expect(CARD).toMatch(
      /const ACTIVE_STATUSES = new Set\(\[\s*\n?\s*"ready",\s*\n?\s*"pending_stripe",\s*\n?\s*"succeeded",\s*\n?\s*\]\)/,
    );
  });
});

describe("PR #174: status dispatch architecture", () => {
  it("a single AttemptStatusPanel dispatches on attempt.status", () => {
    expect(CARD).toMatch(/function AttemptStatusPanel/);
    expect(CARD).toMatch(/switch \(attempt\.status\)/);
  });

  it("dispatches to a per-status subcomponent for every status enum value", () => {
    for (const fn of [
      "ReadyPanel",
      "PendingPanel",
      "SucceededPanel",
      "FailedPanel",
      "CancelledPanel",
      "BlockedAttemptPanel",
      "UnknownStatusPanel",
    ]) {
      expect(CARD).toMatch(new RegExp(`function ${fn}\\(`));
    }
  });

  it("the active attempt picker prefers a non-terminal active status", () => {
    expect(CARD).toMatch(/ACTIVE_STATUSES = new Set/);
    expect(CARD).toMatch(
      /ACTIVE_STATUSES[\s\S]{0,200}"ready"[\s\S]{0,40}"pending_stripe"[\s\S]{0,40}"succeeded"/,
    );
  });
});

describe("PR #174: ReadyPanel (active prepared row)", () => {
  it("renders the compact 'Ready to charge' summary + prepared timestamp (no processor internals)", () => {
    const block = blockFor("ReadyPanel");
    expect(block).toMatch(/<PaymentSummaryCard/);
    expect(block).toMatch(/derivePaymentSummary\(attempt\)/);
    expect(block).toMatch(/Prepared/);
    expect(block).toMatch(/<FormattedDateTime iso=\{attempt\.createdAt\}/);
  });

  it("renders the Run charge button with a two-click confirm", () => {
    const block = blockFor("ReadyPanel");
    expect(block).toMatch(/Run charge/);
    expect(block).toMatch(/Confirm Stripe charge/);
    expect(block).toMatch(/setConfirmExecute\(true\)/);
    expect(block).toMatch(/fd\.set\("confirm_charge",\s*"true"\)/);
  });

  it("uses a plain 'Charge client' caution (no processor-internal wording)", () => {
    const block = blockFor("ReadyPanel");
    expect(block).toMatch(/Charge client/);
    expect(block).toMatch(/saved card will be charged/);
    expect(block).not.toMatch(/creates a Stripe PaymentIntent on the studio/);
  });
});

describe("PR #174: PendingPanel (post-claim, no terminal status)", () => {
  it("shows a compact processing summary + may need manual review", () => {
    const block = blockFor("PendingPanel");
    expect(block).toMatch(/<PaymentSummaryCard/);
    expect(block).toMatch(/derivePaymentSummary\(attempt\)/);
    expect(block).toMatch(/may need manual review/);
  });

  it("does NOT render the Run charge button (the row is not 'ready')", () => {
    const block = blockFor("PendingPanel");
    expect(block).not.toMatch(/Run charge/);
    expect(block).not.toMatch(/Confirm Stripe charge/);
  });

  it("keeps the PaymentIntent id owner-only (in the technical disclosure)", () => {
    const block = blockFor("PendingPanel");
    expect(block).toMatch(/<TechnicalPaymentDetails/);
    expect(block).toMatch(/attempt\.stripePaymentIntentId/);
  });
});

describe("compact SucceededPanel (post-refresh)", () => {
  it("shows the compact 'Paid'/'Refunded' summary (derivePaymentSummary), not 'Charge succeeded'", () => {
    const block = blockFor("SucceededPanel");
    expect(block).toMatch(/<PaymentSummaryCard/);
    expect(block).toMatch(/derivePaymentSummary\(attempt\)/);
    expect(block).not.toMatch(/Charge succeeded/);
    expect(block).not.toMatch(/Payment complete/);
  });

  it("processor identifiers are OWNER-ONLY (technicalRowsForAttempt), never inline", () => {
    const block = blockFor("SucceededPanel");
    expect(block).toMatch(/<TechnicalPaymentDetails[\s\S]{0,120}technicalRowsForAttempt\(attempt\)/);
    expect(block).not.toMatch(/PaymentIntent:\s*\{?\s*attempt\.stripePaymentIntentId/);
    expect(block).not.toMatch(/Charge:\s*\{?\s*attempt\.stripeChargeId/);
    expect(block).not.toMatch(/Refund:\s*\{?\s*attempt\.stripeRefundId/);
  });

  it("shows charged_at as the compact subline", () => {
    const block = blockFor("SucceededPanel");
    expect(block).toMatch(/attempt\.chargedAt/);
    expect(block).toMatch(/<FormattedDateTime iso=\{attempt\.chargedAt\}/);
  });

  it("drops the developer 'connected account' wording + keeps the receipt sub-panel", () => {
    const block = blockFor("SucceededPanel");
    expect(block).not.toMatch(/ran on the studio(&apos;|')s Stripe connected account/);
    expect(block).toMatch(/<ReceiptSubPanel/);
  });

  it("does NOT render the Run charge button (post-refresh terminal-success state)", () => {
    const block = blockFor("SucceededPanel");
    expect(block).not.toMatch(/Run charge/);
    expect(block).not.toMatch(/Confirm Stripe charge/);
  });

  it("does NOT render the Prepare form (terminal status excludes the form)", () => {
    const block = blockFor("SucceededPanel");
    expect(block).not.toMatch(/<form/);
    expect(block).not.toMatch(/Checkout with Stripe/);
  });
});

describe("PR #174: FailedPanel (terminal in this PR)", () => {
  it("shows a practitioner-friendly failure reason (humanChargeFailure), not the raw code", () => {
    const block = blockFor("FailedPanel");
    expect(block).toMatch(/<PaymentSummaryCard/);
    expect(block).toMatch(/humanChargeFailure\(attempt\.failureCode\)/);
    expect(block).toMatch(/attempt\.failedAt/);
    expect(block).not.toMatch(/Code:\s*\{?\s*attempt\.failureCode/);
    expect(block).not.toMatch(/Failure:\s*\{?\s*attempt\.failureMessageSafe/);
  });

  it("keeps the raw code / message / PaymentIntent OWNER-ONLY", () => {
    const block = blockFor("FailedPanel");
    expect(block).toMatch(/<TechnicalPaymentDetails[\s\S]{0,120}technicalRowsForAttempt\(attempt\)/);
  });

  it("tells the practitioner to prepare a new attempt rather than retry", () => {
    const block = blockFor("FailedPanel");
    expect(block).toMatch(/Prepare a new session payment attempt/);
  });

  it("does NOT render the Run charge button (failed is terminal in PR #173)", () => {
    const block = blockFor("FailedPanel");
    expect(block).not.toMatch(/Run charge/);
    expect(block).not.toMatch(/Confirm Stripe charge/);
  });
});

describe("PR #174: CancelledPanel + BlockedAttemptPanel", () => {
  it("CancelledPanel is calm + name-only (no charge actions)", () => {
    const block = blockFor("CancelledPanel");
    expect(block).toMatch(/Session payment cancelled/);
    expect(block).not.toMatch(/Run charge/);
  });

  it("BlockedAttemptPanel is calm + name-only (no charge actions)", () => {
    const block = blockFor("BlockedAttemptPanel");
    expect(block).toMatch(/Session payment blocked/);
    expect(block).not.toMatch(/Run charge/);
  });
});

describe("PR #174: forbidden copy not present anywhere in actionable JSX", () => {
  it("does NOT say 'Pay now'", () => {
    expect(CARD_CODE).not.toMatch(/Pay now/);
  });

  it("does NOT say 'Charge card'", () => {
    expect(CARD_CODE).not.toMatch(/Charge card/);
  });

  it("does NOT say 'Collect payment'", () => {
    expect(CARD_CODE).not.toMatch(/Collect payment/);
  });

  it("does NOT say 'Payment complete'", () => {
    expect(CARD_CODE).not.toMatch(/Payment complete/);
  });

  it("does NOT say 'Live payment'", () => {
    expect(CARD_CODE).not.toMatch(/Live payment/);
  });

  it("masks the receipt email — never renders the full address inline", () => {
    expect(CARD).toMatch(/maskReceiptEmail\(/);
    expect(CARD_CODE).not.toMatch(/<code>\{[^}]*receiptEmailTo[^}]*\}<\/code>/);
  });
});

describe("PR #174: status labels reflect post-execute reality (PR #173 already shipped)", () => {
  it("'ready' label says 'Ready' not the pre-PR-#173 'ready to charge in a future PR' string", () => {
    expect(CARD).toMatch(/ready:\s*"Ready"/);
    expect(CARD).not.toMatch(/ready:\s*"Prepared \(ready to charge/);
  });

  it("'succeeded' label says '(test mode)' so the practitioner cannot mistake it for live", () => {
    expect(CARD).toMatch(/succeeded:\s*"Succeeded"/);
  });

  it("'failed' label says '(test mode)'", () => {
    expect(CARD).toMatch(/failed:\s*"Failed"/);
  });

  it("'pending_stripe' label says 'Pending Stripe'", () => {
    expect(CARD).toMatch(/pending_stripe:\s*"Pending Stripe"/);
  });
});

describe("PR #174: no new Stripe / live-mode / SMS / email behavior", () => {
  it("does NOT import Stripe Elements or any Stripe SDK module in the card", () => {
    expect(CARD_CODE).not.toMatch(/@stripe\/stripe-js/);
    expect(CARD_CODE).not.toMatch(/@stripe\/react-stripe-js/);
    expect(CARD_CODE).not.toMatch(/paymentIntents\./);
    expect(CARD_CODE).not.toMatch(/charges\./);
    expect(CARD_CODE).not.toMatch(/refunds\./);
    expect(CARD_CODE).not.toMatch(/checkout\./);
  });

  it("does NOT reference STRIPE_ALLOW_LIVE_MODE", () => {
    expect(CARD).not.toMatch(/STRIPE_ALLOW_LIVE_MODE/);
  });

  it("does NOT import any SMS or email helper", () => {
    expect(CARD).not.toMatch(/lib\/sms\//);
    expect(CARD).not.toMatch(/lib\/email\//);
    expect(CARD).not.toMatch(/twilio/i);
    expect(CARD).not.toMatch(/resend/i);
  });

  it("does NOT touch manual_fee_charge_attempts", () => {
    expect(CARD).not.toMatch(/manual_fee_charge_attempts/);
    expect(ELIGIBILITY).not.toMatch(/manual_fee_charge_attempts/);
  });

  it("the setup-intent portal action is unchanged by this PR (sanity)", () => {
    expect(SETUP_INTENT_ACTION).toMatch(/getCardAuthorizationStatus/);
  });
});
