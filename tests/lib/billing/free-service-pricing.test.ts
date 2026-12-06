import { describe, expect, it } from "vitest";
import { decideExecutionPricingPermission } from "@/lib/billing/execution-pricing-permission";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  resolveAuthoritativeSessionPaymentAmount as resolve,
} from "@/lib/billing/session-payment-amount";
import { deriveAppointmentPaymentState } from "@/lib/billing/appointment-payment-state";

function codeOnly(src: string): string {
  return src
    .split("\n")
    .filter((l) => !/^\s*\/\//.test(l))
    .join("\n");
}

const svc = (price_cents: number | null) => ({ name: "Consultation", price_cents });
const base = { appointmentDurationMinutes: 30, today: "2026-08-13" };

describe("FREE-01 price matrix", () => {
  it("F1 service price = 0, no overriding custom price => FREE", () => {
    const r = resolve({ ...base, service: svc(0), customPricing: [] });
    expect(r.kind).toBe("free");
    if (r.kind === "free") expect(r.serviceName).toBe("Consultation");
  });

  it("F2 service price = null => missing/unconfigured, NOT free", () => {
    const r = resolve({ ...base, service: svc(null), customPricing: [] });
    expect(r.kind).toBe("missing_price");
    expect(r.kind).not.toBe("free");
  });

  it("F3 service price > 0 => normal resolved amount", () => {
    const r = resolve({ ...base, service: svc(14500), customPricing: [] });
    expect(r.kind).toBe("resolved");
    if (r.kind === "resolved") {
      expect(r.amountCents).toBe(14500);
      expect(r.source).toBe("service_price");
    }
  });

  it("F4 zero menu price + current positive custom price => CUSTOM amount, not free", () => {
    const r = resolve({
      ...base,
      service: svc(0),
      customPricing: [
        { service_name: "Consultation", price_cents: 5000, notes: null, effective_from: "2026-01-01" },
      ],
    });
    expect(r.kind).toBe("resolved");
    if (r.kind === "resolved") {
      expect(r.amountCents).toBe(5000);
      expect(r.source).toBe("custom_pricing");
    }
  });

  it("F5 ambiguous custom pricing still fails closed, never silently free", () => {
    const r = resolve({
      ...base,
      service: svc(0),
      customPricing: [
        { service_name: "Consultation", price_cents: 5000, notes: null, effective_from: "2026-01-01" },
        { service_name: "Consultation", price_cents: 7000, notes: null, effective_from: "2026-01-01" },
      ],
    });
    expect(r.kind).toBe("ambiguous_custom_pricing");
    expect(r.kind).not.toBe("free");
  });

  it("a future-dated custom price does not suppress FREE", () => {
    const r = resolve({
      ...base,
      service: svc(0),
      customPricing: [
        { service_name: "Consultation", price_cents: 5000, notes: null, effective_from: "2099-01-01" },
      ],
    });
    expect(r.kind).toBe("free");
  });

  it("a zero custom price on a positive menu service is FREE (explicit client $0 beats the menu)", () => {
    const r = resolve({
      ...base,
      service: svc(14500),
      customPricing: [
        { service_name: "Consultation", price_cents: 0, notes: null, effective_from: "2026-01-01" },
      ],
    });
    expect(r.kind).toBe("free");
  });

  it("missing service is still missing_service, not free", () => {
    expect(resolve({ ...base, service: null, customPricing: [] }).kind).toBe("missing_service");
  });
});

describe("FREE-01 appointment payment state", () => {
  it("free outranks chargeable so Checkout is never offered", () => {
    expect(deriveAppointmentPaymentState(true, [], true)).toBe("free");
    expect(deriveAppointmentPaymentState(true, [], false)).toBe("chargeable");
  });

  it("free applies before a session exists too", () => {
    expect(deriveAppointmentPaymentState(false, [], true)).toBe("free");
    expect(deriveAppointmentPaymentState(false, [], false)).toBe("no_session");
  });

  it("R5/R6/R7 terminal money states still win over free", () => {
    expect(deriveAppointmentPaymentState(true, [{ status: "succeeded", refund_status: null }], true)).toBe("paid");
    expect(deriveAppointmentPaymentState(true, [{ status: "succeeded", refund_status: "succeeded" }], true)).toBe("refunded");
    expect(deriveAppointmentPaymentState(true, [{ status: "pending_stripe", refund_status: null }], true)).toBe("processing");
  });

  it("R5-R8 non-free behaviour is unchanged", () => {
    expect(deriveAppointmentPaymentState(true, [{ status: "succeeded", refund_status: null }])).toBe("paid");
    expect(deriveAppointmentPaymentState(true, [{ status: "failed", refund_status: null }])).toBe("chargeable");
    expect(deriveAppointmentPaymentState(false, [])).toBe("no_session");
  });
});

const read = (rel: string) => readFileSync(path.resolve(__dirname, "../../..", rel), "utf8");
const CELL = read("components/appointment-checkout-cell.tsx");
const CARD = read("components/session-payment-prepare-card.tsx");
const ACTIONS = read("app/(app)/clients/[id]/sessions/[sessionId]/payment-actions.ts");

describe("FREE-01 no money-moving path", () => {
  it("F6 the dashboard/calendar cell renders No payment required, not Checkout", () => {
    expect(CELL).toMatch(/paymentState === "free"/);
    expect(CELL).toMatch(/No payment required/);
    const freeIdx = CELL.indexOf('paymentState === "free"');
    expect(freeIdx).toBeGreaterThan(-1);

    const freeBranch = CELL.slice(freeIdx, CELL.indexOf('paymentState === "unavailable"'));
    expect(freeBranch).toMatch(/return \(/);
    expect(freeBranch).not.toMatch(/<CheckoutButton/);

    const terminalCheckoutIdx = CELL.lastIndexOf("<CheckoutButton");
    expect(terminalCheckoutIdx).toBeGreaterThan(freeIdx);

    const earlier = CELL.slice(0, freeIdx);
    for (const idx of [...earlier.matchAll(/<CheckoutButton/g)].map((m) => m.index!)) {
      const guard = earlier.slice(0, idx);
      expect(guard).toMatch(/paymentState === "refunded"/);
    }
  });

  it("F7 the session prepare card shows a calm free state, never Prepare", () => {
    expect(CARD).toMatch(/data-testid="payment-not-required"/);
    expect(CARD).toMatch(/\{presentation\.freeNoticeServiceName !== null && \(/);
    const PERM_F7 = read("lib/billing/ready-control-permission.ts");
    expect(PERM_F7).toMatch(
      /freeNoticeServiceName:\s*\n?\s*amountResult\?\.kind === "free" && !settledOrInFlight/,
    );
    const PERM_F7b = read("lib/billing/ready-control-permission.ts");
    expect(PERM_F7b).toMatch(
      /showPrepareForm && amountResult\?\.kind === "resolved" \? amountResult : null/,
    );
  });

  it("F8 free is not shown as a pricing error", () => {
    const PERM_F8 = read("lib/billing/ready-control-permission.ts");
    expect(PERM_F8).toMatch(/amountResult\.kind !== "free"/);
  });

  it("F9 the prepare action returns before any payment attempt is written", () => {
    const freeIdx = ACTIONS.indexOf('priced.result.kind === "free"');
    const writeIdx = ACTIONS.indexOf(".insert(");
    expect(freeIdx).toBeGreaterThan(-1);
    expect(writeIdx).toBeGreaterThan(-1);
    expect(writeIdx).toBeGreaterThan(freeIdx);
    expect(ACTIONS).toMatch(/is free\. No payment is required/);
  });

  it("F9b there is exactly one write in the prepare action, and free returns first", () => {
    expect(ACTIONS.match(/\.insert\(/g) ?? []).toHaveLength(1);
    const branch = ACTIONS.slice(
      ACTIONS.indexOf('priced.result.kind === "free"'),
      ACTIONS.indexOf(".insert("),
    );
    expect(branch).toMatch(/return \{\s*ok: false/);
  });

  it("F10 only a READY attempt is suppressed by freeness; in-flight and settled survive", () => {
    expect(CARD).toMatch(/decideSessionPaymentPresentation\(/);
    const PERM = read("lib/billing/ready-control-permission.ts");
    expect(PERM).toMatch(/const isReady = attemptStatus === "ready"/);
    expect(PERM).toMatch(
      /const runChargeVisible = isReady && amountResult\?\.kind === "resolved"/,
    );
    expect(codeOnly(PERM)).not.toMatch(/panelVisible/);
    expect(PERM).toMatch(/const settledOrInFlight = attemptStatus !== null && !isReady/);
    expect(codeOnly(CARD)).not.toMatch(/\{activeAttempt && !isFreeNow && \(/);
    expect(codeOnly(CARD)).not.toMatch(/\{activeAttempt && !readyAttemptBlocked && \(/);
    expect(CARD).toMatch(/\{presentation\.freeNoticeServiceName !== null && \(/);
  });

  it("F11 permission is granted ONLY by a currently resolved price", () => {
    const allow = decideExecutionPricingPermission({
      ok: true,
      result: {
        kind: "resolved",
        amountCents: 12_000,
        source: "service_price",
        serviceName: "E",
        durationMinutes: 30,
        customPricingNote: null,
      },
      appointmentId: "a1",
    });
    expect(allow.allow).toBe(true);

    const blocked: Array<[string, ReturnType<typeof decideExecutionPricingPermission>]> = [
      ["no context at all", decideExecutionPricingPermission(null)],
      [
        "load failure",
        decideExecutionPricingPermission({
          ok: false,
          failure: { kind: "session_not_found" },
        }),
      ],
      [
        "free",
        decideExecutionPricingPermission({
          ok: true,
          result: { kind: "free", serviceName: "Consultation", durationMinutes: 30 },
          appointmentId: "a1",
        }),
      ],
      [
        "missing_service",
        decideExecutionPricingPermission({
          ok: true,
          result: { kind: "missing_service" },
          appointmentId: null,
        }),
      ],
      [
        "missing_price",
        decideExecutionPricingPermission({
          ok: true,
          result: { kind: "missing_price", serviceName: "E" },
          appointmentId: "a1",
        }),
      ],
      [
        "ambiguous_custom_pricing",
        decideExecutionPricingPermission({
          ok: true,
          result: {
            kind: "ambiguous_custom_pricing",
            serviceName: "E",
            candidateCents: [1, 2],
          },
          appointmentId: "a1",
        }),
      ],
    ];
    for (const [label, decision] of blocked) {
      expect(decision.allow, label).toBe(false);
      expect(!decision.allow && decision.error.length, label).toBeGreaterThan(20);
    }
    const free = blocked.find(([l]) => l === "free")![1];
    expect(!free.allow && free.error).toMatch(/is free\. No payment is required/);
  });

  it("F11b the permission module is exhaustive and is NOT an amount source", () => {
    const MOD = read("lib/billing/execution-pricing-permission.ts");
    expect(codeOnly(MOD)).not.toMatch(/default:/);
    expect(codeOnly(MOD)).toMatch(/case "resolved":/);
    expect(codeOnly(MOD)).toMatch(/case "free":/);
    expect(codeOnly(MOD)).toMatch(/case "missing_service":/);
    expect(codeOnly(MOD)).toMatch(/case "missing_price":/);
    expect(codeOnly(MOD)).toMatch(/case "ambiguous_custom_pricing":/);
    expect(codeOnly(MOD)).not.toMatch(/amountCents|amount_cents/);
  });

  it("F11c execution has exactly ONE path to the charge runner", () => {
    const exec = ACTIONS.slice(
      ACTIONS.indexOf("export async function executeSessionPaymentChargeAction"),
    );
    expect(exec).toMatch(/decideExecutionPricingPermission\(/);
    expect(exec).toMatch(/if \(!permission\.allow\)/);
    expect(codeOnly(exec).match(/await runSessionPaymentCharge\(/g) ?? []).toHaveLength(1);
    expect(exec.indexOf("runSessionPaymentCharge({")).toBeGreaterThan(
      exec.indexOf("decideExecutionPricingPermission("),
    );
    expect(codeOnly(exec)).not.toMatch(/amountCents|amount_cents/);
  });

  it("no Stripe call was introduced by this change", () => {
    for (const src of [CELL, CARD]) {
      expect(src).not.toMatch(/stripe\.|paymentIntents|charges\.create|refunds\.create/);
    }
  });
});
