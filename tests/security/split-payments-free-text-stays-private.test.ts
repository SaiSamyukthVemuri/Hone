import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

// The free-text fields of the split-payments ledger are owner-written and can hold anything:
//   payment_refunds.reason, visit_external_payments.note, visit_bills.fee_adjustment_reason (and the void reason stored with a transfer).
// They are shown to the owner only. This pins, over the source, that none reaches a log line, an ops alert, Stripe metadata, a receipt or an email, and that the
// set of files allowed to read these tables is exactly the reviewed one, so a new reader must be reviewed on purpose.

const ROOT = process.cwd();
const FREE_TEXT = /\b(reason|note|notes|feeAdjustmentReason|fee_adjustment_reason|failureReason)\b/;
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(join(ROOT, dir))) {
    const rel = join(dir, e);
    const st = statSync(join(ROOT, rel));
    if (st.isDirectory()) { if (e !== "node_modules" && e !== ".next") walk(rel, out); }
    else if (/\.(ts|tsx)$/.test(e)) out.push(rel);
  }
  return out;
}

/** Every call whose callee looks like a log, alert or notification, and every object literal key named metadata: the argument text. */
function sinks(file: string): Array<{ kind: string; text: string }> {
  const sf = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true);
  const found: Array<{ kind: string; text: string }> = [];
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n)) {
      const callee = n.expression.getText(sf);
      if (/^(console\.|logger\.|log[A-Z_]\w*|logInternal|logError|logEvent|captureException|captureMessage|Sentry\.|\w*[Aa]lert\w*|notify\w*|sendEmail\w*|sendMail\w*)/.test(callee))
        found.push({ kind: `call ${callee}`, text: n.arguments.map((a) => a.getText(sf)).join(", ") });
    }
    if (ts.isPropertyAssignment(n) && n.name.getText(sf) === "metadata") found.push({ kind: "metadata", text: n.initializer.getText(sf) });
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return found;
}

const SESSION_TIMELINE_DATA = "app/(app)/clients/[id]/_profile/tabs/session-timeline-data.ts";
const HANDLERS = [
  "lib/billing/payment-partial-refund.ts",
  "lib/billing/visit-payments.ts",
  "app/(app)/visit-payment-actions.ts",
  "lib/billing/billed-visits.ts",
  "lib/billing/deposit-read.ts",
  "lib/billing/owner-recorded-payment-receipts.ts",
  "lib/billing/payment-receipt-view.ts",
  "lib/finance/statement-money-read.ts",
  "lib/billing/refund-confirmation-email.ts",
  "lib/portal/receipts.ts",
  "lib/portal/part-paid.ts",
  SESSION_TIMELINE_DATA,
];

describe("owner-written free text on money records stays private", () => {
  it("no log, alert, notification, email call or Stripe metadata in the ledger code mentions a reason or note", () => {
    // Not vacuous: the refund runner has several log calls and a Stripe metadata object, and the scan must see them.
    expect(sinks("lib/billing/payment-partial-refund.ts").length).toBeGreaterThanOrEqual(4);
    for (const f of HANDLERS) for (const s of sinks(f)) expect(FREE_TEXT.test(s.text), `${f}: ${s.kind}(${s.text.slice(0, 120)})`).toBe(false);
  });

  it("the pending refund handed to the Stripe step carries no reason, and its read does not select one", () => {
    const refund = read("lib/billing/payment-partial-refund.ts");
    const type = refund.slice(refund.indexOf("export type PendingRefundRow"), refund.indexOf("}", refund.indexOf("export type PendingRefundRow")));
    expect(FREE_TEXT.test(type)).toBe(false);
    const src = read("lib/billing/visit-payments.ts");
    const fn = src.slice(src.indexOf("export async function readRefundRow"));
    const sel = /\.select\("([^"]+)"\)/.exec(fn)?.[1] ?? "";
    expect(sel.length).toBeGreaterThan(0);
    expect(sel.split(",").map((c) => c.trim()).filter((c) => FREE_TEXT.test(c))).toEqual([]);
  });

  it("the Stripe refund call sends only the ledger's own ids and the charge reason, never free text", () => {
    const refund = read("lib/billing/payment-partial-refund.ts");
    const at = refund.indexOf("metadata: {", refund.indexOf("createStripeRefund("));
    const block = refund.slice(at, refund.indexOf("}", at));
    expect(block).toContain("hone_charge_reason");
    expect(block.replace(/hone_charge_reason|String\(attempt\.charge_reason\)/g, "")).not.toMatch(FREE_TEXT);
  });

  it("no receipt, receipt document, receipt PDF or email builder reads these tables or columns", () => {
    const files = ["lib/billing/payment-receipt.ts", "lib/billing/auto-payment-receipt.ts", "lib/billing/receipt-document.ts", "lib/billing/receipt-pdf.ts"];
    for (const f of files) expect(/payment_refunds|visit_external_payments|visit_bills|fee_adjustment_reason/.test(read(f)), f).toBe(false);
    for (const f of walk("lib/email")) expect(/payment_refunds|visit_external_payments|visit_bills/.test(read(f)), f).toBe(false);
  });

  it("only the reviewed files read the three ledger tables (a new reader is a review decision)", () => {
    const readers = [...walk("app"), ...walk("lib"), ...walk("components")]
      .filter((f) => !/\.test\./.test(f))
      .filter((f) => /["'`](payment_refunds|visit_external_payments|visit_bills)["'`]/.test(read(f)))
      .map((f) => relative(".", f))
      .sort();
    expect(readers).toEqual([
      SESSION_TIMELINE_DATA,
      "lib/billing/billed-visits.ts",
      "lib/billing/deposit-read.ts",
      "lib/billing/opening-payment.ts",
      "lib/billing/owner-recorded-payment-receipts.ts",
      "lib/billing/visit-payments.ts",
      "lib/dashboard/other-money-forms.ts",
      "lib/finance/practice-money.ts",
      "lib/finance/statement-money-read.ts",
      "lib/practice-finance/repository.ts",
      "lib/practice-finance/service-book-read.ts",
    ]);
  });

  it("Books' tax reader selects only amounts, tax columns and the refunded charge's id from the ledger tables, never owner-written text", () => {
    const books = read("lib/practice-finance/repository.ts");
    const selects = [...books.matchAll(/from\("(payment_refunds|visit_external_payments|visit_bills)"\)\.select\("([^"]*)"/g)].map((m) => m[2] ?? "");
    expect(selects).toEqual(["appointment_id, state, amount_cents", "appointment_id, attempt_id, status, legacy, amount_cents, reversed_tax_cents"]);
    for (const cols of selects) expect(cols).not.toMatch(FREE_TEXT);
  });

  it("Books' price reader selects only the bill's amounts and its link to the first payment, after the owner check", () => {
    const prices = read("lib/practice-finance/service-book-read.ts");
    const reads = [...prices.matchAll(/from\("(payment_refunds|visit_external_payments|visit_bills)"\)\s*\.select\("([^"]*)"\)/g)].map((m) => [m[1], m[2]]);
    expect(reads).toEqual([["visit_bills", "appointment_id, currency, total_cents, tax_cents, opening_settlement_id"]]);
    expect(prices.indexOf('who.practitioner.role !== "owner"')).toBeGreaterThan(-1);
    expect(prices.indexOf('who.practitioner.role !== "owner"')).toBeLessThan(prices.indexOf("createClient())"));
  });

  it("the refund count beside service value reads only the payment each refund belongs to, after the owner check", () => {
    const figures = read("lib/finance/practice-money.ts");
    const reads = [...figures.matchAll(/from\("(payment_refunds|visit_external_payments|visit_bills)"\)\s*\.select\("([^"]*)"\)/g)].map((m) => [m[1], m[2]]);
    expect(reads).toEqual([["payment_refunds", "id, attempt_id"]]);
    expect(figures.indexOf("viewer.viewerIsOwner !== true")).toBeGreaterThan(-1);
    expect(figures.indexOf("viewer.viewerIsOwner !== true")).toBeLessThan(figures.indexOf('.from("'));
  });

  it("the deposit reader selects only ids, amounts and states from the refund ledger", () => {
    const selects = [...read("lib/billing/deposit-read.ts").matchAll(/from\("payment_refunds"\)\.select\("([^"]*)"/g)].map((m) => m[1] ?? "");
    expect(selects).toEqual(["attempt_id, amount_cents, currency, status, stripe_refund_status, stripe_refund_id"]);
    for (const cols of selects) expect(cols).not.toMatch(FREE_TEXT);
  });

  it("the owner receipt readers project payment evidence without owner-written text", () => {
    const recorded = read("lib/billing/owner-recorded-payment-receipts.ts");
    const card = read("lib/billing/payment-receipt-view.ts");
    expect(recorded).toContain('"id, currency, status, amount_cents, reversed_tax_cents, confirmed_at"');
    for (const source of [recorded, card]) expect(source).not.toMatch(/fee_adjustment_reason|void_reason|\bnote\b/);
    expect(card).toMatch(/receipt_refunds:payment_refunds![^(]+\(id,currency,amount_cents,status\)/);
    expect(card).toMatch(/open_refund_reviews:payment_refund_reviews![^(]+\(id\)/);
  });

  it("the free-text columns stay out of the CSV export until the field review says otherwise", () => {
    const reg = read("lib/export/resource-registry.ts");
    for (const t of ["visit_bills", "visit_external_payments", "payment_refunds", "payment_refund_reviews"]) {
      const at = reg.indexOf(`${t}: {`);
      expect(at, t).toBeGreaterThan(-1);
      expect(reg.slice(at, at + 900), t).toMatch(/NOT included in this CSV export yet/);
    }
  });
});
