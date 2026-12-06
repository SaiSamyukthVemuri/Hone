import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  EXTERNALLY_COLLECTED_METHODS,
  PRACTITIONER_METHODS,
  SETTLEMENT_ACTION_LABEL,
  SETTLEMENT_BADGE_LABEL,
  SETTLEMENT_METHODS,
  isExternallyCollected,
  isPractitionerMethod,
  isSettlementMethod,
} from "@/lib/billing/settlement-types";
import { settlementIsOutranked } from "@/lib/billing/appointment-settlement";
import {
  SETTLEMENT_STATE_BY_METHOD,
  deriveAppointmentPaymentState,
} from "@/lib/billing/appointment-payment-state";

const ROOT = path.resolve(__dirname, "../../..");
const read = (p: string) => readFileSync(path.join(ROOT, p), "utf8");

const CELL = read("components/appointment-checkout-cell.tsx");
const CONTROLS = read("components/appointment-settlement-controls.tsx");
const ACTIONS = read("app/(app)/appointment-settlement-actions.ts");
const MIGRATION = read("supabase/migrations/0187_appointment_settlement.sql");
const MODAL = read("components/quick-checkout-modal.tsx");
const CARD = read("components/session-payment-prepare-card.tsx");
const QUICK = read("lib/billing/quick-checkout.ts");

describe("the settlement vocabulary", () => {
  it("is the five agreed values and nothing else", () => {
    expect([...SETTLEMENT_METHODS].sort()).toEqual([
      "paid_cash",
      "paid_e_transfer",
      "paid_other_external",
      "still_owes",
      "waived",
    ]);
  });

  it("MATCHES the database CHECK exactly, so the two cannot drift", () => {
    const check = MIGRATION.match(
      /add constraint appointment_settlements_method_check\s+check \(method in \(([^)]*)\)\)/,
    )![1];
    const inSql = [...check.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();
    expect(inSql).toEqual([...SETTLEMENT_METHODS].sort());
  });

  it("contains no card / hone member, which is the whole point", () => {
    for (const forbidden of ["card", "hone", "stripe", "paid_card"]) {
      expect(SETTLEMENT_METHODS as readonly string[]).not.toContain(forbidden);
    }
  });

  it("withholds waived from the practitioner list", () => {
    expect([...PRACTITIONER_METHODS].sort()).toEqual([
      "paid_cash",
      "paid_e_transfer",
      "paid_other_external",
      "still_owes",
    ]);
    expect(isPractitionerMethod("waived")).toBe(false);
    expect(isSettlementMethod("waived")).toBe(true);
  });

  it("counts exactly three methods as externally COLLECTED", () => {
    expect([...EXTERNALLY_COLLECTED_METHODS].sort()).toEqual([
      "paid_cash",
      "paid_e_transfer",
      "paid_other_external",
    ]);
    expect(isExternallyCollected("waived")).toBe(false);
    expect(isExternallyCollected("still_owes")).toBe(false);
  });

  it("rejects unknown values rather than coercing them", () => {
    for (const junk of ["", "PAID_CASH", "unknown", "cash", null, 7, {}]) {
      expect(isSettlementMethod(junk)).toBe(false);
    }
  });

  it("maps every method to a distinct display state", () => {
    const states = SETTLEMENT_METHODS.map((m) => SETTLEMENT_STATE_BY_METHOD[m]);
    expect(new Set(states).size).toBe(SETTLEMENT_METHODS.length);
  });
});

describe("no attested outcome may present itself as verified money", () => {
  it("never labels an attestation with a bare 'Paid'", () => {
    for (const m of SETTLEMENT_METHODS) {
      expect(SETTLEMENT_BADGE_LABEL[m]).not.toBe("Paid");
      if (SETTLEMENT_BADGE_LABEL[m].startsWith("Paid")) {
        expect(SETTLEMENT_BADGE_LABEL[m]).toMatch(/Paid · \w/);
      }
    }
  });

  it("every method has practitioner-facing copy for both the action and the badge", () => {
    for (const m of SETTLEMENT_METHODS) {
      expect(SETTLEMENT_ACTION_LABEL[m].length).toBeGreaterThan(3);
      expect(SETTLEMENT_BADGE_LABEL[m].length).toBeGreaterThan(3);
    }
  });

  it("the controls say out loud that Hone did not verify this", () => {
    expect(CONTROLS).toContain("Hone does not collect or verify them.");
    expect(CONTROLS).toMatch(/not verified by Hone/);
  });
});

describe("the write path touches no Stripe surface", () => {
  it("the actions module issues no Stripe call and reads no Stripe object", () => {
    expect(ACTIONS).not.toMatch(/stripe\.(paymentIntents|charges|refunds|customers)/);
    expect(ACTIONS).not.toMatch(/getStripe|stripeClient|api\.stripe\.com/);
    expect(ACTIONS).not.toMatch(/payment_charge_attempts/);
  });

  it("the actions module never writes the settlement table directly", () => {
    expect(ACTIONS).not.toMatch(/from\("appointment_settlements"\)\s*\.\s*(insert|update|delete)/);
    for (const rpc of [
      "record_appointment_settlement",
      "waive_appointment_fee",
      "supersede_appointment_settlement",
    ]) {
      expect(ACTIONS).toContain(`rpc("${rpc}"`);
    }
  });

  it("livemode comes from the deployment, never from the form", () => {
    expect(ACTIONS).toMatch(/p_livemode: inferStripeLivemode\(\)/);
    expect(ACTIONS).not.toMatch(/formData\.get\("(livemode|p_livemode|is_owner)"\)/);
  });

  it("the owner fact is derived from the authenticated practitioner alone", () => {
    expect(ACTIONS).toMatch(/practitioner\.role === "owner"/);
    expect(ACTIONS).not.toMatch(/formData\.get\("owner/);
  });

  it("the write path does NOT decide the service value at all", () => {
    expect(ACTIONS).not.toMatch(/p_quoted_amount_cents/);
    expect(ACTIONS.match(/resolveAppointmentQuotedAmountCents/g)).toHaveLength(2);
    expect(ACTIONS).toMatch(/\(await resolveAppointmentQuotedAmountCents\(studioId, appointmentId, timezone, isOwner\)\) !== seen/);
    expect(ACTIONS).not.toMatch(/resolveAuthoritativeSessionPaymentAmount/);
  });

  it("the UI may still SUGGEST an amount, which is display and not authority", () => {
    const reader = read("lib/billing/appointment-settlement.ts");
    expect(reader).toMatch(/export async function resolveAppointmentQuotedAmountCents/);
    expect(QUICK).toMatch(/resolveAppointmentQuotedAmountCents/);
    expect(reader).toMatch(/if \(result\.kind === "free"\) return 0;/);
  });
});

describe("Hone-verified money outranks attestation", () => {
  it("only still_owes is outranked by a later verified charge", () => {
    for (const m of SETTLEMENT_METHODS) {
      expect(settlementIsOutranked(m, true)).toBe(m === "still_owes");
    }
  });

  it("nothing is outranked when Hone holds no money", () => {
    for (const m of SETTLEMENT_METHODS) {
      expect(settlementIsOutranked(m, false)).toBe(false);
    }
  });
});

describe("a missing treatment session blocks CARD charging, never settlement", () => {
  it("the quick-checkout context resolves settlement BEFORE the session gate", () => {
    const settlementAt = QUICK.indexOf("const settlement: AppointmentSettlementContext");
    const sessionGate = QUICK.indexOf("if (!sessionRow)");
    expect(settlementAt).toBeGreaterThan(0);
    expect(sessionGate).toBeGreaterThan(settlementAt);
  });

  it("the no-session refusal CARRIES the settlement context", () => {
    const branch = QUICK.slice(
      QUICK.indexOf("if (!sessionRow)"),
      QUICK.indexOf("const sessionId = sessionRow.id"),
    );
    expect(branch).toMatch(/settlement,/);
    expect(branch).toMatch(/card charge is not available/i);
  });

  it("the modal renders the controls on the INELIGIBLE branch too", () => {
    const ineligible = MODAL.slice(
      MODAL.indexOf("ctx.ok === false"),
      MODAL.indexOf("ctx.ok === true"),
    );
    expect(ineligible).toMatch(/<AppointmentSettlementControls/);
    expect(ineligible).toMatch(/ctx\.settlement\?\.canRecord/);
  });

  it("there is exactly ONE settlement control implementation", () => {
    const files = [MODAL, CARD];
    for (const f of files) {
      expect(f).toMatch(/AppointmentSettlementControls/);
    }
    expect(CONTROLS).toMatch(/export function AppointmentSettlementControls/);
  });

  it("no fake session is manufactured to make settlement work", () => {
    expect(ACTIONS).not.toMatch(/from\("sessions"\)/);
    expect(MIGRATION).not.toMatch(/insert\s+into\s+public\.sessions/i);
  });

  it("only a COMPLETED appointment may carry a disposition, in UI and in SQL", () => {
    expect(QUICK).toMatch(/canRecord: apptStatus === "completed"/);
    expect(MIGRATION).toMatch(/v_status is distinct from 'completed'/);
  });
});

describe("retained card money is measured in cents, not inferred from a status", () => {
  it("the card gates on FULL refund, not on the presence of an attempt", () => {
    expect(CARD).toMatch(/const fullyRefunded =/);
    expect(CARD).toMatch(/activeRefund\?\.kind === "refunded" &&\s*activeRefund\.remainingRefundableCents === 0/);
    expect(CARD).not.toMatch(/activeAttempt\.refundStatus === "succeeded" &&\s*\(activeAttempt\.refundAmountCents/);
    expect(CARD).toMatch(/const cardMoneyHeld = activeAttempt !== null && !fullyRefunded/);
    expect(CARD).toMatch(/canRecordSettlement && !cardMoneyHeld/);
  });

  it("ONLY a proven full refund keeps a route to record the replacement payment", () => {
    const branch = CELL.slice(CELL.indexOf('paymentState === "paid" ||'));
    expect(branch).toMatch(/Record outcome/);
    expect(branch).toMatch(/<CheckoutButton/);
    expect(branch).toMatch(/\{badge\}/);
    expect(branch).toMatch(/if \(paymentState !== "refunded_full"\) return badge;/);
  });

  it("the cell makes NO eligibility guess of its own — the row state carries it", () => {
    const branch = CELL.slice(CELL.indexOf('paymentState === "paid" ||'));
    expect(branch).not.toMatch(/refund_amount_cents|refundAmountCents|amount_cents/);
  });

  it("full and partial refunds are DERIVED apart before the row renders", () => {
    const state = read("lib/billing/appointment-payment-state.ts");
    expect(state).toMatch(/function isFullyRefunded/);
    expect(state).toMatch(/if \(a\.refund_status !== "succeeded"\) return false;/);
    expect(state).toMatch(/return refunded >= amount;/);
    expect(state).toMatch(
      /typeof amount !== "number" \|\| typeof refunded !== "number"/,
    );
    expect(state).toMatch(/isFullyRefunded\(a\) \? "refunded_full" : "refunded"/);
  });
});

describe("recording a settlement advances the quick-checkout modal in place", () => {
  const MODAL_SRC = read("components/quick-checkout-modal.tsx");
  const CARD_SRC = read("components/session-payment-prepare-card.tsx");

  it("the controls expose a success hook and AWAIT it while still pending", () => {
    expect(CONTROLS).toMatch(/onRecorded\?: \(\) => void \| Promise<void>/);
    expect(CONTROLS).toMatch(/await onRecorded\(\)/);
    const submit = CONTROLS.slice(CONTROLS.indexOf("startTransition"));
    expect(submit.indexOf("await onRecorded()")).toBeGreaterThan(
      submit.indexOf("router.refresh()"),
    );
  });

  it("a failed refresh is not reported as a failed RECORD", () => {
    expect(CONTROLS).toMatch(/try \{\s*await onRecorded\(\);\s*\} catch/);
  });

  it("BOTH modal render paths supply the silent refetch", () => {
    expect(MODAL_SRC).toMatch(
      /const refetchAfterSettlement = useCallback\(\s*\(\) => fetchContext\(\{ silent: true \}\)/,
    );
    const ineligible = MODAL_SRC.slice(
      MODAL_SRC.indexOf("ctx.ok === false"),
      MODAL_SRC.indexOf("ctx.ok === true"),
    );
    expect(ineligible).toMatch(/onRecorded=\{refetchAfterSettlement\}/);
    const eligible = MODAL_SRC.slice(MODAL_SRC.indexOf("ctx.ok === true"));
    expect(eligible).toMatch(/onSettlementRecorded=\{refetchAfterSettlement\}/);
  });

  it("the card forwards the hook rather than implementing its own refresh", () => {
    expect(CARD_SRC).toMatch(/onRecorded=\{onSettlementRecorded\}/);
    expect(CARD_SRC).not.toMatch(/getQuickCheckoutContextAction|fetchContext/);
  });

  it("once settled, the controls render the outcome and NO action buttons", () => {
    const settledBranch = CONTROLS.slice(
      CONTROLS.indexOf("if (settledMethod) {"),
      CONTROLS.indexOf("const submit ="),
    );
    expect(settledBranch).toMatch(/appointment-settlement-recorded/);
    expect(settledBranch).toMatch(/SETTLEMENT_BADGE_LABEL\[settledMethod\]/);
    expect(settledBranch).not.toMatch(/settlement-open-|settlement-confirm-/);
    expect(settledBranch).toMatch(/return \(/);
  });
});

describe("full and partial refunds are different row states", () => {
  const attempt = (over: Record<string, unknown> = {}) => ({
    status: "succeeded",
    refund_status: null as string | null,
    amount_cents: 12000,
    refund_amount_cents: null as number | null,
    ...over,
  });

  it("A · succeeded, no refund -> paid", () => {
    expect(deriveAppointmentPaymentState(true, [attempt()])).toBe("paid");
  });

  it("B · succeeded + PARTIAL refund -> refunded (no replacement route)", () => {
    expect(
      deriveAppointmentPaymentState(true, [
        attempt({ refund_status: "succeeded", refund_amount_cents: 6000 }),
      ]),
    ).toBe("refunded");
  });

  it("C · succeeded + refund with NULL amount -> refunded, failing closed", () => {
    expect(
      deriveAppointmentPaymentState(true, [
        attempt({ refund_status: "succeeded", refund_amount_cents: null }),
      ]),
    ).toBe("refunded");
  });

  it("D · succeeded + FULL refund -> refunded_full (replacement route)", () => {
    expect(
      deriveAppointmentPaymentState(true, [
        attempt({ refund_status: "succeeded", refund_amount_cents: 12000 }),
      ]),
    ).toBe("refunded_full");
  });

  it("an over-refund still counts as full", () => {
    expect(
      deriveAppointmentPaymentState(true, [
        attempt({ refund_status: "succeeded", refund_amount_cents: 12500 }),
      ]),
    ).toBe("refunded_full");
  });

  it("a caller that omits the cents gets the closed answer, never the open one", () => {
    expect(
      deriveAppointmentPaymentState(true, [
        { status: "succeeded", refund_status: "succeeded" },
      ]),
    ).toBe("refunded");
  });

  it("both refund states still rank above pricing, so neither becomes 'free'", () => {
    for (const refundAmount of [6000, 12000]) {
      const state = deriveAppointmentPaymentState(
        true,
        [attempt({ refund_status: "succeeded", refund_amount_cents: refundAmount })],
        true, // isFree
      );
      expect(["refunded", "refunded_full"]).toContain(state);
    }
  });
});
