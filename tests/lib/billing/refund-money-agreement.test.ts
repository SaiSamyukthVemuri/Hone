import { describe, expect, it } from "vitest";
import { refundDisplayState, type RefundDisplayInput } from "@/lib/billing/refund-display-state";
import { outstandingForAppointment, type OutstandingInput } from "@/lib/billing/outstanding-balance";

const CHARGE = 5000;
const QUOTE = 10000;

const ours = [null, "pending_stripe", "succeeded", "failed", "unrecognised"] as const;
const provider = [null, "pending", "requires_action", "succeeded", "failed", "canceled", "unrecognised"] as const;
const amounts = [null, 0, 2000, CHARGE, -1] as const;
const refundIds = [null, "re_1"] as const;

function bothViews(o: {
  refundStatus: string | null;
  providerRefundStatus: string | null;
  refundAmountCents: number | null;
  stripeRefundId: string | null;
}) {
  const display = refundDisplayState({
    chargeStatus: "succeeded",
    amountCents: CHARGE,
    refundStatus: o.refundStatus,
    refundAmountCents: o.refundAmountCents,
    providerRefundStatus: o.providerRefundStatus,
    stripeRefundId: o.stripeRefundId,
    cumulativeFullRefundVerified: false,
  } satisfies RefundDisplayInput);
  const input: OutstandingInput = {
    status: "completed",
    endsAt: "2026-10-01T15:00:00Z",
    now: "2026-11-03T12:00:00Z",
    quoteCents: QUOTE,
    studioCurrency: "CAD",
    settlements: [],
    cards: [{
      status: "succeeded",
      amountCents: CHARGE,
      refundStatus: o.refundStatus,
      refundAmountCents: o.refundAmountCents,
      providerRefundStatus: o.providerRefundStatus,
      currency: "cad",
    }],
  };
  const balance = outstandingForAppointment(input);
  return { display, balance };
}

describe("the refund panel and the owner's balance agree on every refund-column combination", () => {
  const cases: Array<[string, Parameters<typeof bothViews>[0]]> = [];
  for (const refundStatus of ours)
    for (const providerRefundStatus of provider)
      for (const refundAmountCents of amounts)
        for (const stripeRefundId of refundIds)
          cases.push([
            `ours=${refundStatus} provider=${providerRefundStatus} amount=${refundAmountCents} refundId=${stripeRefundId}`,
            { refundStatus, providerRefundStatus, refundAmountCents, stripeRefundId },
          ]);

  it("the sweep covers every combination (a changed list must be deliberate)", () => {
    expect(cases).toHaveLength(ours.length * provider.length * amounts.length * refundIds.length);
    expect(cases.length).toBe(350);
  });

  it("no combination lets the panel and the balance disagree about what the card kept", () => {
    const disagreements: string[] = [];
    for (const [label, o] of cases) {
      const { display, balance } = bothViews(o);
      const panelRemaining = display.remainingRefundableCents;
      const kept =
        balance.kind === "owed" ? balance.cardKeptCents
        : balance.kind === "paid" ? null
        : null;
      if (balance.kind === "paid" || balance.kind === "not_applicable") {
        disagreements.push(`${label}: balance ${balance.kind} (unexpected for a ${QUOTE} quote and a ${CHARGE} charge)`);
        continue;
      }
      if (panelRemaining === null) {
        if (balance.kind !== "amount_unavailable") {
          disagreements.push(`${label}: panel cannot state a remaining amount but balance says ${balance.kind} (kept ${kept})`);
        }
      } else if (balance.kind !== "owed" || kept !== panelRemaining) {
        disagreements.push(`${label}: panel says ${panelRemaining} still refundable (kept), balance says ${balance.kind} kept=${kept}`);
      }
    }
    expect(disagreements, disagreements.slice(0, 12).join("\n")).toEqual([]);
  });

  it("PINNED TODAY (input the database CHECK forbids): a refund recorded above the charge reads 'cannot state' on the panel but 'kept 0' on the balance", () => {
    const { display, balance } = bothViews({ refundStatus: "succeeded", providerRefundStatus: null, refundAmountCents: CHARGE + 1, stripeRefundId: null });
    expect(display.remainingRefundableCents).toBeNull();
    expect(balance).toMatchObject({ kind: "owed", cardKeptCents: 0 });
  });

  it("a recorded refund of 2000 leaves 3000 refundable on the panel and 3000 kept on the balance", () => {
    const { display, balance } = bothViews({ refundStatus: "succeeded", providerRefundStatus: null, refundAmountCents: 2000, stripeRefundId: "re_1" });
    expect(display.remainingRefundableCents).toBe(3000);
    expect(balance).toMatchObject({ kind: "owed", cardKeptCents: 3000 });
  });
});
