// HON-311 email 2: every place a refund settles asks for the client confirmation, and only after it settles.
// The sender itself (claim-once, settled rows only) is proved in refund-confirmation-email.test.ts.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(path.resolve(__dirname, "../../..", p), "utf8");

describe("refund confirmation wiring", () => {
  it("the Stripe webhook asks after refund.* and charge.refunded are handled (a thrown handler asks nothing)", () => {
    const src = read("app/api/stripe/webhook/route.ts");
    for (const handler of ["handleRefundStatusEvent", "handleChargeRefunded"]) {
      const at = src.indexOf(`const handled = await withPlatformFee(event, ctx, (ctx) => ${handler}(event, ctx));`);
      expect(at).toBeGreaterThan(0);
      const next = src.slice(at, at + 200);
      expect(next).toMatch(/\n\s*await confirmRefundToClient\(event, ctx\.studioId\);\n\s*return handled;/);
    }
  });

  it("a card partial refund asks only after finish_payment_refund recorded the success", () => {
    const src = read("lib/billing/payment-partial-refund.ts");
    expect(src).toMatch(/const f = await finish\("succeeded"[^\n]*\n\s*if \(f\.ok\) \{\n\s*await notifyClientOfRefundSafely\(\{ studioId: row\.studioId, refundId: row\.id \}\);/);
    expect(src.match(/notifyClientOfRefundSafely\(/g)).toHaveLength(1);
  });

  it("the full-refund path on a charge attempt asks only at its verified success return", () => {
    const src = read("lib/billing/payment-refund.ts");
    expect(src).toMatch(/await notifyClientsOfStripeRefundIdsSafely\(attempt\.studio_id, \[refund\.id\]\);\n\s*return \{\n\s*ok: true,\n\s*outcome: "succeeded",/);
    expect(src.match(/notifyClientsOfStripeRefundIdsSafely\(/g)).toHaveLength(1);
  });
});
