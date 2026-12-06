import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const REPO_ROOT = path.resolve(__dirname, "../../..");
const read = (rel: string): string =>
  readFileSync(path.join(REPO_ROOT, rel), "utf8");

const CHARGE = read("lib/billing/session-payment-charge.ts");

const CHARGE_CODE = CHARGE.replace(/\/\*[\s\S]*?\*\//g, "").replace(
  /^[ \t]*\/\/.*$/gm,
  "",
);
const count = (s: string, re: RegExp): number => (s.match(re) ?? []).length;

describe("writeSucceededOutcome reports whether the success was persisted", () => {
  it("declares a SuccessPersistenceResult union (persisted true | false+reason)", () => {
    expect(CHARGE).toMatch(/type SuccessPersistenceResult =/);
    expect(CHARGE).toMatch(/persisted:\s*true;\s*by:\s*"this_invocation"/);
    expect(CHARGE).toMatch(/persisted:\s*true;\s*by:\s*"concurrent_writer"\s*\}/);
    expect(CHARGE).toMatch(
      /persisted:\s*false;\s*reason:\s*"db_error"\s*\|\s*"zero_rows"/,
    );
  });

  it("returns Promise<SuccessPersistenceResult>, not Promise<void>", () => {
    const sig =
      CHARGE.match(
        /async function writeSucceededOutcome\([\s\S]*?\}\): (Promise<[^>]+(?:<[^>]+>)?>)/,
      )?.[1] ?? "";
    expect(sig).toBe("Promise<SuccessPersistenceResult>");
  });

  it("returns persisted:true only after a proven write, and names the writer", () => {
    expect(CHARGE).toMatch(
      /return \{ persisted: true, by: "this_invocation" \};/,
    );
  });

  it("returns persisted:true by:concurrent_writer ONLY inside a proven-benign recheck", () => {
    expect(CHARGE).toMatch(
      /return \{ persisted: true, by: "concurrent_writer" \};/,
    );
    expect(CHARGE, "ownership must not travel on the persistence union").not.toMatch(
      /persisted: true;\s*by: "concurrent_writer";\s*receiptOwed/,
    );
    const zeroRowBlock =
      CHARGE.slice(CHARGE.indexOf("if (!updatedRows || updatedRows.length === 0)"));
    const classifyAt = zeroRowBlock.indexOf("classifyZeroRowSuccessWrite({");
    const benignAt = zeroRowBlock.indexOf("if (verdict.benign)");
    const concurrentAt = zeroRowBlock.indexOf('by: "concurrent_writer"');
    expect(classifyAt, "the classifier must be called").toBeGreaterThan(-1);
    expect(benignAt, "the benign branch must exist").toBeGreaterThan(classifyAt);
    expect(
      concurrentAt,
      "the concurrent-writer success must sit inside the proven-benign branch",
    ).toBeGreaterThan(benignAt);
  });

  it("returns persisted:false reason 'db_error' on a DB error", () => {
    expect(CHARGE).toMatch(/return \{ persisted: false, reason: "db_error" \};/);
  });

  it("returns persisted:false reason 'zero_rows' on a zero-row update", () => {
    expect(CHARGE).toMatch(
      /return \{ persisted: false, reason: "zero_rows" \};/,
    );
  });
});

describe("non-persistence raises a critical ops alert (operator wake-up)", () => {
  it("DB error raises CRITICAL session_payment_succeeded_write_failed", () => {
    expect(CHARGE).toMatch(
      /severity: "critical",\s*event: "session_payment_succeeded_write_failed"/,
    );
  });

  it("zero rows keeps the CRITICAL session_payment_succeeded_write_zero_rows alert", () => {
    expect(CHARGE).toMatch(
      /severity: "critical",\s*event: "session_payment_succeeded_write_zero_rows"/,
    );
  });
});

describe("callers return needs_manual_review when persistence fails, not succeeded", () => {
  it("both success callers call writeSucceededOutcome and capture the result", () => {
    expect(count(CHARGE_CODE, /const persistence = await writeSucceededOutcome\(/g)).toBe(2);
  });

  it("both callers guard on !persistence.persisted before returning success", () => {
    expect(count(CHARGE_CODE, /if \(!persistence\.persisted\)/g)).toBe(2);
  });

  it("the persistence-failed branch returns needs_manual_review (ok:false), never succeeded", () => {
    const branches = CHARGE.match(
      /if \(!persistence\.persisted\)\s*\{([\s\S]*?)\}\n/g,
    );
    expect(branches?.length).toBe(2);
    for (const b of branches ?? []) {
      expect(b).toMatch(/outcome:\s*"needs_manual_review"/);
      expect(b).toMatch(/message:\s*SUCCESS_NOT_PERSISTED_MESSAGE/);
      expect(b).not.toMatch(/ok:\s*true/);
      expect(b).not.toMatch(/outcome:\s*"succeeded"/);
    }
  });

  it("returns a normal success only on the persisted path", () => {
    const guardIdx = CHARGE.indexOf("if (!persistence.persisted)");
    const okIdx = CHARGE.indexOf('outcome: "succeeded"', guardIdx);
    expect(guardIdx).toBeGreaterThan(-1);
    expect(okIdx).toBeGreaterThan(guardIdx);
  });
});

describe("needs_manual_review-after-success carries safe reconciliation ids", () => {
  it("the result type allows stripePaymentIntentId + attemptId on the failure variant", () => {
    expect(CHARGE).toMatch(/stripePaymentIntentId\?:\s*string;/);
    expect(CHARGE).toMatch(/attemptId\?:\s*string;/);
  });

  it("the persistence-failed branch returns both reconciliation ids", () => {
    const branches = CHARGE.match(
      /if \(!persistence\.persisted\)\s*\{([\s\S]*?)\}\n/g,
    );
    for (const b of branches ?? []) {
      expect(b).toMatch(/stripePaymentIntentId:\s*pi\.id/);
      expect(b).toMatch(/attemptId:/);
    }
  });

  it("the operator-facing message names no card data, payload, or secret", () => {
    expect(CHARGE).toMatch(/const SUCCESS_NOT_PERSISTED_MESSAGE =/);
    const msg =
      CHARGE.match(/SUCCESS_NOT_PERSISTED_MESSAGE =\s*\n?\s*"([^"]*)"/)?.[1] ??
      "";
    expect(msg.length).toBeGreaterThan(0);
    expect(msg).not.toMatch(/client_secret|card|cvc|cvv|sk_(live|test)_/i);
  });
});

describe("Stripe failure paths unchanged", () => {
  it("still writes a failed outcome and returns outcome:'failed' on decline", () => {
    expect(CHARGE).toMatch(/writeFailedOutcome/);
    expect(CHARGE).toMatch(/outcome:\s*"failed"/);
  });

  it("still leaves the row pending + needs_manual_review on an unknown post-claim error", () => {
    expect(CHARGE).toMatch(/unknown_error_after_claim/);
  });
});

describe("Stripe gates + live-mode block unchanged", () => {
  it("keeps exactly one paymentIntents.create", () => {
    expect(count(CHARGE_CODE, /paymentIntents\.create/g)).toBe(1);
  });

  it("introduces no refunds.create / charges.create / checkout.sessions here", () => {
    expect(count(CHARGE_CODE, /refunds\.create/g)).toBe(0);
    expect(CHARGE).not.toMatch(/charges\.create/);
    expect(CHARGE).not.toMatch(/checkout\.sessions/);
  });

  it("keeps the env-gated live-mode model (PR #323): mode-consistency guard intact, no flag touch in code", () => {
    const chargeCode = CHARGE.split("\n")
      .filter((l) => !/^\s*\/\//.test(l))
      .join("\n");
    expect(chargeCode).not.toMatch(/STRIPE_ALLOW_LIVE_MODE/);
    expect(CHARGE).toMatch(/const livemode = inferStripeLivemode\(\)/);
    expect(CHARGE).toMatch(
      /attemptRow\.stripe_livemode !== livemode[\s\S]{0,200}outcome:\s*"live_mode_blocked"/,
    );
  });

  it("does not introduce a retry of the charge on the persistence-failed path (no double charge)", () => {
    const branches = CHARGE.match(
      /if \(!persistence\.persisted\)\s*\{([\s\S]*?)\}\n/g,
    );
    for (const b of branches ?? []) {
      expect(b).not.toMatch(/paymentIntents\.create/);
    }
  });
});
