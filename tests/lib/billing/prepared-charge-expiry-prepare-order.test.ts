import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// A fresh staff confirmation must be able to prepare again once an old
// preparation has expired, so every prepare action records the expiry before
// it checks for an active attempt (the one-active-attempt indexes would refuse otherwise).
const read = (p: string) => readFileSync(path.resolve(__dirname, "../../..", p), "utf8");
function body(source: string, name: string) {
  const start = source.indexOf(`export async function ${name}(`);
  expect(start, name).toBeGreaterThan(-1);
  const next = source.indexOf("\nexport async function ", start + 10);
  return source.slice(start, next === -1 ? undefined : next);
}

describe.each([
  ["app/(app)/clients/[id]/sessions/[sessionId]/payment-actions.ts", "prepareSessionPaymentChargeAction", "getSessionPaymentEligibility(", "sessionId"],
  ["app/(app)/visit-payment-actions.ts", "prepareSplitCardPaymentAction", "getSessionPaymentEligibility(", "appointmentId"],
  ["app/(app)/calendar/[id]/manual-fee-actions.ts", "prepareManualFeeChargeAction", "getManualFeeChargeEligibility(", "appointmentId"],
])("%s %s", (file, name, eligibility, scope) => {
  it("records expired preparations before checking eligibility", () => {
    const fn = body(read(file), name);
    const expire = fn.indexOf("expireStalePreparedCharges(");
    expect(expire, "expiry call").toBeGreaterThan(-1);
    expect(expire).toBeLessThan(fn.indexOf(eligibility));
    expect(fn.slice(expire, expire + 200)).toContain(scope);
  });
});

describe("prepareSessionPaymentChargeAction clears the whole visit's stale preparations before the cross-chart guard", () => {
  it("expires session-payment preparations by appointment before checkAppointmentCardMoney counts them", () => {
    const fn = body(read("app/(app)/clients/[id]/sessions/[sessionId]/payment-actions.ts"), "prepareSessionPaymentChargeAction");
    const guard = fn.indexOf("checkAppointmentCardMoney(");
    expect(guard, "cross-chart guard").toBeGreaterThan(-1);
    const visitExpiry = fn.search(/expireStalePreparedCharges\(createAdminClient\(\), \{[^}]*appointmentId[^}]*chargeReason: "session_payment"[^}]*\}/);
    expect(visitExpiry, "visit-scoped session-payment expiry").toBeGreaterThan(-1);
    expect(visitExpiry).toBeLessThan(guard);
  });
});
