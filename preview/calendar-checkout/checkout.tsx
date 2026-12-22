import { useState, type ReactNode } from "react";

import { ManualFeeChargeCard } from "@/app/(app)/calendar/[id]/ManualFeeChargeCard";
import { AppointmentCheckoutCell } from "@/components/appointment-checkout-cell";
import { MarkAppointmentCompleteControl } from "@/components/appointment/mark-complete-control";
import { QuickCheckoutModal } from "@/components/quick-checkout-modal";
import { SplitVisitPayments } from "@/components/split-visit-payments";
import { VisitMoneyBlock } from "@/components/visit-money-block";
import type { AppointmentPaymentState } from "@/lib/billing/appointment-payment-state";
import type { FeeCardAttempt, FeeCardEligibility } from "@/lib/billing/manual-fee-card-view";
import { visitMoneySummary } from "@/lib/billing/visit-money";
import { visitBalance, type LedgerCard, type LedgerExternal, type LedgerRefund, type VisitLedger } from "@/lib/billing/visit-payments-core";

const AT = "2026-11-17T15:00:00.000Z";
const APPOINTMENT = "22222222-2222-4222-8222-222222222222";
const HST = { kind: "taxed", label: "HST", rateMilliPct: 13000 } as const;
const UNSETTLED = { settledMethod: null, settledId: null, settledAmountCents: null, settledSubtotalCents: null, settledQuotedCents: null };
const SETTLEMENT = { appointmentId: APPOINTMENT, canRecord: true, quotedAmountCents: 9000, currency: "cad", saleTax: HST, ...UNSETTLED };
const READY = {
  ok: true, isOwner: true, sessionId: "s-1", clientId: "c-0", clientName: "Avery Sample",
  appointment: { id: APPOINTMENT, status: "completed", startsAt: AT, serviceName: "Electrolysis 60 min" },
  eligibility: {
    eligible: true, blockingReasons: [], session: { id: "s-1", clientId: "c-0", appointmentId: APPOINTMENT, startedAt: AT }, appointment: { id: APPOINTMENT, startsAt: AT, status: "completed", serviceName: "Electrolysis 60 min" },
    client: { id: "c-0", name: "Avery Sample" }, card: { id: "pm", brand: "visa", last4: "4242", expMonth: 4, expYear: 2030 },
    cardAuthorization: { signatureId: "g", templateVersion: 2, signedAt: AT }, stripeAccountId: "x", stripeCustomerId: "x", stripePaymentMethodId: "x", existingAttempts: [], jurisdiction: { country: "CA", currency: "cad" },
  },
  amountResult: { kind: "resolved", amountCents: 9000, source: "service_price", serviceName: "Electrolysis 60 min", durationMinutes: 60, customPricingNote: null },
  settlement: SETTLEMENT,
};
const CONTEXTS: Record<string, unknown> = {
  card: READY,
  nochart: { ok: false, isOwner: true, noChart: false, reason: "A treatment chart is needed for card checkout.", clientId: "c-0", settlement: SETTLEMENT },
  nothing: { ok: false, isOwner: true, noChart: false, reason: "No payment due for this visit.", clientId: "c-0", settlement: { ...SETTLEMENT, quotedAmountCents: 0, saleTax: { kind: "off" } } },
  owes: { ...READY, settlement: { ...SETTLEMENT, settledMethod: "still_owes", settledId: "x", settledAmountCents: 10170, settledSubtotalCents: 9000, settledQuotedCents: 9000 } },
  settled: { ...READY, settlement: { ...SETTLEMENT, settledMethod: "paid_cash", settledId: "x", settledAmountCents: 10170, settledSubtotalCents: 9000, settledQuotedCents: 9000 } },
};

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
(globalThis as Record<string, unknown>).__previewAction = async (name: string) => {
  const scene = location.hash.split(/[/?]/)[2] ?? "";
  if (name === "getQuickCheckoutContextAction") return CONTEXTS[scene] ?? READY;
  if (name === "getSplitStateAction") return { enabled: true, state: null };
  if (name === "getDashboardCheckoutStateAction" || name === "getDashboardCheckoutQuoteAction") return null;
  await wait(900);
  if (name === "recordAppointmentSettlementAction") return { ok: true, code: "recorded", message: "Recorded." };
  if (name === "markAppointmentCompleteAction") return { ok: true };
  return { ok: false, code: "preview", error: "Nothing is sent from this preview.", note: { tone: "blocked", message: "Nothing is sent from this preview." }, state: null };
};

const card = (id: string, amountCents: number, status = "succeeded"): LedgerCard => ({ kind: "card", id, amountCents, status, at: AT, platformFeeCents: null, receiptSent: true });
const outside = (id: string, method: LedgerExternal["method"], amountCents: number, state: LedgerExternal["state"] = "confirmed"): LedgerExternal => ({ kind: "external", id, method, amountCents, state, at: AT, note: null });
const refund = (id: string, amountCents: number, attemptId: string, status: LedgerRefund["status"] = "succeeded"): LedgerRefund => ({ id, amountCents, kind: "payment_reversal", status, attemptId, externalPaymentId: null, reason: "Visit cut short", at: AT, platformFeeReturnedCents: null });
const ledger = (part: Partial<VisitLedger>): VisitLedger => ({ bill: { id: "b", totalCents: 10170, currency: "cad", referenceFeeCents: 9000, feeAdjustmentReason: null, createdAt: AT }, cards: [], externals: [], refunds: [], studioLive: true, cardAssumesLive: true, ...part });

const LEDGERS: Record<string, [title: string, ledger: VisitLedger]> = {
  unpaid: ["Nothing paid yet", ledger({})],
  part: ["Part paid", ledger({ cards: [card("a1", 6000)] })],
  waiting: ["Transfer to confirm", ledger({ externals: [outside("e1", "paid_cash", 4000), outside("e2", "paid_e_transfer", 6170, "pending_confirmation")] })],
  paid: ["Paid in full", ledger({ cards: [card("a1", 6000)], externals: [outside("e1", "paid_cash", 4170)] })],
  declined: ["Card declined", ledger({ cards: [card("a1", 10170, "failed")] })],
  refunded: ["Refunded", ledger({ cards: [card("a1", 10170)], refunds: [refund("r1", 10170, "a1")] })],
};

function Block({ title, children, wide = false }: { title: string; children: ReactNode; wide?: boolean }) {
  return (
    <section className={wide ? "min-w-0 lg:col-span-full" : "min-w-0"}>
      <h2 className="pb-2 text-sm font-medium text-neutral-600">{title}</h2>
      <div className="rounded-2xl bg-white p-5 shadow-xl">{children}</div>
    </section>
  );
}

function Split({ id }: { id: string }) {
  const [title, l] = LEDGERS[id]!;
  return (
    <Block title={title}>
      <form onSubmit={(e) => e.preventDefault()}><SplitVisitPayments appointmentId={APPOINTMENT} currency="cad" country="CA" state={{ ledger: l, balance: visitBalance(l) }} clientId="c-0" onChanged={() => undefined} /></form>
    </Block>
  );
}

const STATES: AppointmentPaymentState[] = ["paid", "settled_cash", "settled_e_transfer", "settled_cash_part", "settled_owing", "settled_waived", "refunded", "refunded_full", "refund_pending", "refund_action", "refund_needs_review", "processing", "free", "unavailable", "chargeable"];

const attempt = (kind: string, label: string, over: Partial<FeeCardAttempt> = {}): FeeCardAttempt => ({
  id: kind, charge_type: "late_cancel", amount_cents: 4500, currency: "cad", calc: { mode: "fixed", basisCents: null, percentBp: null }, created_at: AT,
  state: { kind: kind as FeeCardAttempt["state"]["kind"], label, blocksNewCharge: kind !== "failed" && kind !== "cancelled", mayRefreshCharge: kind === "pending", mayCloseDeclined: false },
  refund: { kind: "none", line: null, mayStartRefund: kind === "succeeded" }, charged_at: AT, failed_at: AT, failure_code: "card_declined", failure_message: "The card was declined.", cancelled_at: null, cancelled_reason: null, refunded_at: null, receipt_sent: false, ...over,
});
const fee = (attempts: FeeCardAttempt[]): FeeCardEligibility => ({
  eligible: true, blockingReasons: [], amountCents: 4500, feeBasis: { calcMode: "fixed", basisCents: null, percentBp: null }, currency: "cad", clientName: "Avery Sample", serviceName: "Electrolysis 60 min", startsAt: AT,
  card: { brand: "visa", last4: "4242" }, cardAuthorizationSignedAt: AT, policyAcknowledgedAt: AT, attempts,
});
const FEES: [string, FeeCardAttempt[]][] = [["Fee to prepare", []], ["Ready to charge", [attempt("ready", "Ready to charge")]], ["Charged", [attempt("succeeded", "Charged")]], ["Declined", [attempt("failed", "Failed")]], ["Being checked", [attempt("pending", "Pending")]]];

function Modal() {
  const [open, setOpen] = useState(true);
  return (
    <div className="p-6">
      <button type="button" className="min-h-[44px] underline" onClick={() => setOpen(true)}>Open checkout</button>
      <QuickCheckoutModal appointmentId={APPOINTMENT} open={open} onClose={() => setOpen(false)} />
    </div>
  );
}

export const CHECKOUT_SCENES = [["card", "Card on file"], ["nochart", "No chart yet"], ["nothing", "Nothing owed"], ["owes", "Still owes"], ["settled", "Recorded as paid"], ["split", "Split payments"], ["fees", "Fee cards"], ["status", "Payment status"], ["finish", "Finish visit"]] as const;

export function Checkout({ scene }: { scene: string }) {
  const grid = "mx-auto grid max-w-6xl gap-6 bg-neutral-50 p-4 md:grid-cols-2 md:p-6 lg:grid-cols-3";
  if (scene === "split") return <div className={grid}>{Object.keys(LEDGERS).map((id) => <Split key={id} id={id} />)}</div>;
  if (scene === "fees") {
    return (
      <div className="mx-auto grid max-w-6xl gap-6 p-4 md:p-6 lg:grid-cols-2">
        {FEES.map(([title, attempts]) => (
          <section key={title} className="min-w-0"><h2 className="pb-2 text-sm font-medium text-neutral-600">{title}</h2><ManualFeeChargeCard appointmentId={APPOINTMENT} lateCancel={fee(attempts)} noShow={fee([])} /></section>
        ))}
      </div>
    );
  }
  if (scene === "status") {
    return (
      <div className={grid}>
        <Block title="Appointment row" wide><ul className="flex flex-wrap items-center gap-3">{STATES.map((s) => <li key={s}><AppointmentCheckoutCell appointmentId={APPOINTMENT} status="completed" paymentState={s} /></li>)}</ul></Block>
        {["part", "paid", "refunded"].map((id) => {
          const l = LEDGERS[id]![1];
          const b = visitBalance(l)!;
          return <Block key={id} title={LEDGERS[id]![0]}><VisitMoneyBlock summary={visitMoneySummary(l)!} currency="cad" stillToCollectCents={b.owedCents} /></Block>;
        })}
      </div>
    );
  }
  if (scene === "finish") return <div className={grid}><Block title="Finish the visit"><MarkAppointmentCompleteControl appointmentId={APPOINTMENT} startsAt={AT} /></Block></div>;
  return <Modal key={scene} />;
}
