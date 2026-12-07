import { after } from "next/server";
import {
  sendPaymentChargeReceipt,
  type SendPaymentChargeReceiptResult,
} from "@/lib/billing/payment-receipt";
import type { SessionPaymentChargeResult } from "@/lib/billing/session-payment-charge";
import { recordOpsAlert, type OpsAlertInput } from "@/lib/ops/alerts";
import { thrownErrorClass, type ThrownErrorClass } from "@/lib/logging/error-class";

function logInternal(event: string, detail: unknown): void {
  try {
    console.error(
      JSON.stringify({ event, detail, timestamp: new Date().toISOString() }),
    );
  } catch {
    // Logging must never be the thing that breaks a committed charge.
  }
}

function safeStringify(err: unknown): string {
  let raw: string;
  try {
    raw = String(err);
  } catch {
    raw = "unstringifiable error";
  }
  return raw.replace(/\s+/g, " ").trim().slice(0, 200);
}

export type AutoReceiptOutcome =
  | {
      attempted: false;
      reason: "charge_not_definitive" | "replay_not_a_new_charge";
    }
  /** The receipt helper ran and settled within the wait. Result carried verbatim. */
  | { attempted: true; result: SendPaymentChargeReceiptResult }
  /**
   * The helper threw. Delivery is UNKNOWN, exactly like an ambiguous provider
   * result, so it is reported and never retried.
   */
  | { attempted: true; threw: true; message: string }
  /**
   * The send outran the response's wait. The send itself was NOT cancelled and
   * is still running under the managed continuation, which will observe its
   * settlement. Delivery is UNKNOWN at the moment of reporting, so this reads
   * exactly like an ambiguous provider result and is never retried.
   *
   * `continuationManaged` is false when `after()` was unavailable — the send
   * still runs, but nothing guarantees the runtime stays alive to see it end.
   */
  | {
      attempted: true;
      timedOut: true;
      waitedMs: number;
      continuationManaged: boolean;
    };

export const AUTO_RECEIPT_BUDGET_MS = 5_000;

export type ReceiptSender = typeof sendPaymentChargeReceipt;

export type ContinuationScheduler = (work: Promise<unknown>) => void;

function safeAlert(input: OpsAlertInput): Promise<void> {
  return (async () => {
    try {
      await recordOpsAlert(input);
    } catch {
      // recordOpsAlert is documented never to throw; belt and braces.
    }
  })();
}

function tryRegister(
  register: ContinuationScheduler,
  work: Promise<unknown>,
): boolean {
  try {
    register(work);
    return true;
  } catch {
    return false;
  }
}

type Settled =
  | { kind: "result"; result: SendPaymentChargeReceiptResult }
  | { kind: "threw"; message: string; errorClass: ThrownErrorClass };

const TIMEOUT = Symbol("auto-receipt-wait-exceeded");

const STRANDED_ADVICE =
  "Delivery is UNKNOWN and the charge row may be stranded at " +
  "receipt_status='sending'. Reconcile with the email provider before " +
  "sending again -- the client may already have it.";

export async function autoSendReceiptAfterCharge(args: {
  charge: SessionPaymentChargeResult;
  attemptId: string;
  studioId: string;
  practitionerId: string;
  send?: ReceiptSender;
  timeoutMs?: number;
  register?: ContinuationScheduler;
}): Promise<AutoReceiptOutcome> {
  const { charge } = args;

  if (!(charge.ok === true && charge.outcome === "succeeded")) {
    return { attempted: false, reason: "charge_not_definitive" };
  }

  const eligibleToAttempt =
    charge.committedNow === true || charge.concurrentlyReconciled === true;
  if (!eligibleToAttempt) {
    return { attempted: false, reason: "replay_not_a_new_charge" };
  }

  const send = args.send ?? sendPaymentChargeReceipt;
  const register = args.register ?? after;
  const budgetMs = args.timeoutMs ?? AUTO_RECEIPT_BUDGET_MS;
  const ctx = {
    attemptId: args.attemptId,
    studioId: args.studioId,
    practitionerId: args.practitionerId,
  };

  let inFlight: Promise<SendPaymentChargeReceiptResult>;
  try {
    inFlight = send({ ...ctx, claimPolicy: "automatic" });
  } catch (err) {
    const message = safeStringify(err);
    const alert = safeAlert({
      severity: "critical",
      event: "auto_payment_receipt_threw",
      message:
        "The automatic receipt send threw before reaching the provider. " +
        "No receipt was sent for a committed charge.",
      studioId: args.studioId,
      route: "lib/billing/auto-payment-receipt:autoSendReceiptAfterCharge",
      safeDetails: { attempt_id: args.attemptId, thrown: message },
    });
    if (!tryRegister(register, alert)) await alert;
    logInternal("auto_payment_receipt_threw", { ...ctx, errorClass: thrownErrorClass(err) });
    return { attempted: true, threw: true, message };
  }

  const observed: Promise<Settled> = inFlight.then(
    (result) => ({ kind: "result", result }) as const,
    (err) => ({ kind: "threw", message: safeStringify(err), errorClass: thrownErrorClass(err) }) as const,
  );

  let decide!: (d: "inline" | "late") => void;
  const decision = new Promise<"inline" | "late">((resolve) => {
    decide = resolve;
  });

  const continuation = decision
    .then(async (d) => {
      if (d === "inline") return;
      await reportLateSettlement(await observed, ctx);
    })
    .catch(() => {
      // The continuation is the last observer. It swallows rather than
      // rejecting into the runtime.
    });

  const continuationManaged = tryRegister(register, continuation);

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // Constraint: bounded wait; the charge is already committed and must not be delayed by email.
    const timeout = new Promise<typeof TIMEOUT>((resolve) => {
      timer = setTimeout(() => resolve(TIMEOUT), budgetMs);
    });
    const raced = await Promise.race([observed, timeout]);

    if (raced === TIMEOUT) {
      decide("late");
      logInternal("auto_payment_receipt_wait_exceeded", {
        ...ctx,
        waitedMs: budgetMs,
        continuationManaged,
      });
      return {
        attempted: true,
        timedOut: true,
        waitedMs: budgetMs,
        continuationManaged,
      };
    }

    decide("inline");

    if (raced.kind === "threw") {
      const alert = safeAlert({
        severity: "critical",
        event: "auto_payment_receipt_threw",
        message: `The automatic receipt send threw. ${STRANDED_ADVICE}`,
        studioId: args.studioId,
        route: "lib/billing/auto-payment-receipt:autoSendReceiptAfterCharge",
        safeDetails: {
          attempt_id: args.attemptId,
          thrown: raced.message,
        },
      });
      if (!tryRegister(register, alert)) await alert;
      logInternal("auto_payment_receipt_threw", { ...ctx, errorClass: raced.errorClass });
      return { attempted: true, threw: true, message: raced.message };
    }

    if (!raced.result.ok && raced.result.reason === "blocked_by_refund") {
      const alert = safeAlert({
        severity: "warning",
        event: "auto_payment_receipt_blocked_by_refund",
        message:
          "Automatic receipt delivery was skipped because refund activity " +
          "exists for this charge. The charge itself is unaffected. No " +
          "automatic retry will follow, including if the refund later fails; " +
          "send the receipt manually if it is still appropriate.",
        studioId: args.studioId,
        route: "lib/billing/auto-payment-receipt:autoSendReceiptAfterCharge",
        safeDetails: { attempt_id: args.attemptId, reason: raced.result.reason },
      });
      if (!tryRegister(register, alert)) await alert;
    }

    return { attempted: true, result: raced.result };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    decide("inline");
  }
}

async function reportLateSettlement(
  late: Settled,
  ctx: { attemptId: string; studioId: string; practitionerId: string },
): Promise<void> {
  if (late.kind === "threw") {
    logInternal("auto_payment_receipt_late_threw", {
      ...ctx,
      errorClass: late.errorClass,
    });
    await safeAlert({
      severity: "critical",
      event: "auto_payment_receipt_late_threw",
      message:
        `The automatic receipt send threw after the response was released. ${STRANDED_ADVICE}`,
      studioId: ctx.studioId,
      route: "lib/billing/auto-payment-receipt:reportLateSettlement",
      safeDetails: { attempt_id: ctx.attemptId, thrown: late.message },
    });
    return;
  }

  const r = late.result;
  logInternal("auto_payment_receipt_late_settled", {
    ...ctx,
    ok: r.ok,
    reason: r.ok ? null : r.reason,
  });

  if (r.ok) return;

  if (r.reason === "already_sent" || r.reason === "in_flight") return;

  if (r.reason === "blocked_by_refund") {
    await safeAlert({
      severity: "warning",
      event: "auto_payment_receipt_blocked_by_refund",
      message:
        "Automatic receipt delivery was skipped because refund activity exists " +
        "for this charge. The charge itself is unaffected. No automatic retry " +
        "will follow, including if the refund later fails; send the receipt " +
        "manually if it is still appropriate.",
      studioId: ctx.studioId,
      route: "lib/billing/auto-payment-receipt:reportLateSettlement",
      safeDetails: { attempt_id: ctx.attemptId, reason: r.reason },
    });
    return;
  }

  const stateUnknown =
    r.reason === "send_ambiguous_state_not_recorded" ||
    r.reason === "send_failed_state_not_recorded" ||
    r.reason === "sent_but_record_update_failed";

  await safeAlert({
    severity: stateUnknown ? "critical" : "warning",
    event: "auto_payment_receipt_late_failed",
    message: stateUnknown
      ? `A slow automatic receipt ended in an unrecorded state. ${STRANDED_ADVICE}`
      : "A slow automatic receipt failed after the response was released. " +
        "The charge is unaffected; the receipt can be sent manually.",
    studioId: ctx.studioId,
    route: "lib/billing/auto-payment-receipt:reportLateSettlement",
    safeDetails: { attempt_id: ctx.attemptId, reason: r.reason },
  });
}

export function describeAutoReceipt(
  outcome: AutoReceiptOutcome,
): "not_attempted" | "sent" | "pending" | "needs_attention" {
  if (!outcome.attempted) return "not_attempted";
  if ("threw" in outcome) return "pending";
  if ("timedOut" in outcome) return "pending";
  const r = outcome.result;
  if (r.ok) return "sent";
  switch (r.reason) {
    case "already_sent":
      return "sent";
    case "in_flight":
    case "send_ambiguous_state_not_recorded":
    case "sent_but_record_update_failed":
      return "pending";
    case "blocked_by_refund":
      return "needs_attention";
    default:
      return "needs_attention";
  }
}
