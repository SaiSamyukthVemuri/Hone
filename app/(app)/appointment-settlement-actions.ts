"use server";

import { SESSION_PAYMENT_AMOUNT_CEILING_CENTS } from "@/lib/billing/session-payment-types";
import { dbErrorCode } from "@/lib/logging/error-class";
import { revalidatePath } from "next/cache";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { visitCopay } from "@/lib/insurance/visit-copay";
import { createClient } from "@/lib/supabase/server";
import { getAppointmentSettlements, resolveAppointmentQuotedAmountCents } from "@/lib/billing/appointment-settlement";
import { freezeReceiptOnceRecorded } from "@/lib/billing/freeze-receipt";
import { formatMoney, type PaymentCurrency } from "@/lib/billing/payment-jurisdiction";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { safeLog } from "@/lib/logging/safe-log";
import {
  isExternallyCollected,
  isPractitionerMethod,
  isSettlementMethod,
  SETTLEMENT_ACTION_LABEL,
  SETTLEMENT_RESULT_MESSAGE,
  type SettlementMethod,
  type SettlementResultCode,
} from "@/lib/billing/settlement-types";

const NOT_AUTHORIZED = "You are not authorized to do that.";

const VISIT_BILLED =
  "This visit is now paid through the visit bill. Reload to see its payments.";
const JURISDICTION_MISSING =
  "This studio's payment country and currency have not been confirmed yet, so nothing was recorded. The studio owner can set them in Settings, under Country & currency.";

const METHOD_UNAVAILABLE = `E-transfer is not used for a US studio, so nothing was recorded. Choose "${SETTLEMENT_ACTION_LABEL.paid_other_external}" instead.`;

export type SettlementActionResult =
  | { ok: true; code: SettlementResultCode; message: string; settlementId: string | null }
  | {
      ok: false;
      code: SettlementResultCode | "unavailable" | "payment_jurisdiction_missing" | "visit_billed" | "settlement_method_unavailable";
      message: string;
    };

type SettlementAction = "record" | "waive" | "supersede";

function classifyRpcError(error: { code?: string; message?: string }): {
  dbCode: string;
  jurisdictionMissing: boolean;
  visitBilled: boolean;
  methodUnavailable: boolean;
} {
  return {
    dbCode: dbErrorCode(error),
    visitBilled: error.code === "PY004" || (typeof error.message === "string" && error.message.startsWith("visit_is_billed:")),
    methodUnavailable: typeof error.message === "string" && error.message.startsWith("settlement_method_unavailable:"),
    jurisdictionMissing:
      typeof error.message === "string" &&
      error.message.startsWith("payment_jurisdiction_missing:"),
  };
}

function rpcFailure(
  action: SettlementAction,
  failed: { dbCode: string; jurisdictionMissing: boolean; visitBilled: boolean; methodUnavailable: boolean },
): SettlementActionResult {
  if (failed.visitBilled) return { ok: false, code: "visit_billed", message: VISIT_BILLED };
  if (failed.methodUnavailable) return { ok: false, code: "settlement_method_unavailable", message: METHOD_UNAVAILABLE };
  if (failed.jurisdictionMissing) {
    safeLog.error(
      JSON.stringify({
        event: "settlement_payment_jurisdiction_missing",
        action,
        dbCode: failed.dbCode,
      }),
    );
    return { ok: false, code: "payment_jurisdiction_missing", message: JURISDICTION_MISSING };
  }
  return { ok: false, code: "unavailable", message: NOT_AUTHORIZED };
}

function failure(code: SettlementResultCode): SettlementActionResult {
  return { ok: false, code, message: SETTLEMENT_RESULT_MESSAGE[code] };
}

function readCode(rows: unknown): SettlementResultCode | null {
  const row = (Array.isArray(rows) ? rows[0] : rows) as
    | { result?: unknown }
    | null;
  const value = row?.result;
  return typeof value === "string" &&
    value in SETTLEMENT_RESULT_MESSAGE
    ? (value as SettlementResultCode)
    : null;
}

function readId(rows: unknown): string | null {
  const row = (Array.isArray(rows) ? rows[0] : rows) as
    | { settlement_id?: unknown }
    | null;
  return typeof row?.settlement_id === "string" ? row.settlement_id : null;
}

function freezeCollected(studioId: string, method: SettlementMethod, amountCents: number, settlementId: string | null): void {
  if (settlementId && amountCents > 0 && isExternallyCollected(method)) freezeReceiptOnceRecorded(studioId, { source: "settlement", id: settlementId });
}

type SettledEntry = {
  method: SettlementMethod;
  amountCents: number;
  quotedAmountCents: number | null;
  currency: PaymentCurrency | null;
  recordedBy: string | null;
};

async function readSettledEntry(
  supabase: Awaited<ReturnType<typeof createClient>>,
  studioId: string,
  appointmentId: string,
  settlementId: string | null,
): Promise<SettledEntry | null> {
  if (!settlementId) return null;
  try {
    const { data, error } = await supabase
      .from("appointment_settlements")
      .select("method, amount_cents, quoted_amount_cents, currency, recorded_by_practitioner_id")
      .eq("studio_id", studioId)
      .eq("appointment_id", appointmentId)
      .eq("id", settlementId)
      .is("superseded_at", null)
      .maybeSingle();
    if (error || !data || !isSettlementMethod(data.method)) return null;
    return {
      method: data.method,
      amountCents: data.amount_cents,
      quotedAmountCents: data.quoted_amount_cents,
      currency: data.currency === "cad" || data.currency === "usd" ? data.currency : null,
      recordedBy: data.recorded_by_practitioner_id,
    };
  } catch {
    return null;
  }
}

function notSavedMessage(settled: SettledEntry, practitionerId: string): string {
  const money = formatMoney(settled.amountCents, settled.currency);
  if (settled.method === "still_owes") {
    return `This visit is already recorded as still owing ${money}. Your entry was not saved. When the money arrives, record it from Checkout.`;
  }
  if (settled.method === "waived") return `The fee for this visit is already waived (${money}). Your entry was not saved.`;
  const who = settled.recordedBy && settled.recordedBy !== practitionerId
    ? "Someone else already recorded a payment for this visit"
    : "A payment is already recorded for this visit";
  return `${who}: ${SETTLEMENT_ACTION_LABEL[settled.method]}, ${money}. Your entry was not saved.`;
}

function parseAmountCents(raw: FormDataEntryValue | null): number | null {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!/^\d{1,8}$/.test(text)) return null;
  const n = Number.parseInt(text, 10);
  return n <= SESSION_PAYMENT_AMOUNT_CEILING_CENTS ? n : null;
}

function parseNote(raw: FormDataEntryValue | null): string | null {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (text.length === 0) return null;
  return text.length <= 500 ? text : null;
}

type AdjustedFee = {
  p_reference_fee_cents: number;
  p_final_fee_cents: number;
  p_fee_adjustment_reason: string;
};

type SeenFee = { unchanged: number };

function readFeeAdjustment(form: FormData): AdjustedFee | SeenFee | null | "invalid" {
  const keys = ["reference_fee_cents", "final_fee_cents", "fee_adjustment_reason"];
  if (!keys.some((key) => form.has(key))) return null;
  const reference = parseAmountCents(form.get("reference_fee_cents"));
  const final = parseAmountCents(form.get("final_fee_cents"));
  const raw = form.get("fee_adjustment_reason");
  const reason = typeof raw === "string" ? raw.trim() : "";
  if (reference === null || reference <= 0 || final === null) return "invalid";
  if (final === reference) return reason ? "invalid" : { unchanged: reference };
  if (!reason || reason.length > 200) return "invalid";
  return { p_reference_fee_cents: reference, p_final_fee_cents: final, p_fee_adjustment_reason: reason };
}

async function staleSeenFee(seen: number, studioId: string, appointmentId: string, timezone: string, isOwner: boolean): Promise<boolean> {
  return (await resolveAppointmentQuotedAmountCents(studioId, appointmentId, timezone, isOwner)) !== seen;
}

async function refresh(): Promise<void> {
  revalidatePath("/dashboard");
  revalidatePath("/calendar", "layout");
  revalidatePath("/clients", "layout");
}

export async function recordAppointmentSettlementAction(
  formData: FormData,
): Promise<SettlementActionResult> {
  let studioId: string;
  let studioTimezone: string;
  let isOwner: boolean;
  let practitionerId: string;
  try {
    const { practitioner, studio } = await getCurrentPractitionerWithStudio();
    studioId = studio.id;
    studioTimezone = studio.timezone;
    isOwner = practitioner.role === "owner";
    practitionerId = practitioner.id;
  } catch {
    return { ok: false, code: "unavailable", message: NOT_AUTHORIZED };
  }
  if (!isOwner) return failure("not_owner");

  const appointmentId = String(formData.get("appointment_id") ?? "");
  const method = String(formData.get("method") ?? "");
  if (!appointmentId || !isPractitionerMethod(method)) {
    return failure(method === "waived" ? "owner_only" : "invalid_input");
  }

  const amountCents = parseAmountCents(formData.get("amount_cents"));
  if (amountCents === null) return failure("invalid_input");
  const note = formData.get("note") ? parseNote(formData.get("note")) : null;
  if (formData.get("note") && note === null) return failure("invalid_input");

  const adjusted = readFeeAdjustment(formData);
  if (adjusted === "invalid") return failure("invalid_input");
  if (adjusted && "unchanged" in adjusted && await staleSeenFee(adjusted.unchanged, studioId, appointmentId, studioTimezone, isOwner)) {
    return failure("fee_changed");
  }
  if ((await visitCopay(studioId, appointmentId)) === "unreadable") return failure("insurance_unreadable");
  const adjustment = adjusted && "p_final_fee_cents" in adjusted ? adjusted : null;
  const supabase = await createClient();
  const args = {
    p_studio_id: studioId,
    p_appointment_id: appointmentId,
    p_method: method,
    p_amount_cents: amountCents,
    p_note: note,
    p_livemode: inferStripeLivemode(),
  };
  const { data, error } = adjustment
    ? await supabase.rpc("record_adjusted_appointment_settlement", { ...args, ...adjustment })
    : await supabase.rpc("record_appointment_settlement", args);
  if (error) return rpcFailure("record", classifyRpcError(error));

  const code = readCode(data);
  if (!code) return { ok: false, code: "unavailable", message: NOT_AUTHORIZED };
  if (code === "already_settled") {
    const settled = await readSettledEntry(supabase, studioId, appointmentId, readId(data));
    // Constraint: no refresh here, it would close the open checkout before the person reads the answer.
    if (!settled) return failure(code);
    const seenFee = adjusted && ("unchanged" in adjusted ? adjusted.unchanged : adjusted.p_final_fee_cents);
    const samePress = settled.recordedBy === practitionerId && settled.method === method && settled.amountCents === amountCents
      && (seenFee === null || settled.quotedAmountCents === seenFee);
    if (!samePress) return { ok: false, code, message: notSavedMessage(settled, practitionerId) };
  }
  if (code === "recorded" || code === "already_settled") {
    if (code === "recorded") freezeCollected(studioId, method, amountCents, readId(data));
    await refresh();
    return {
      ok: true,
      code,
      message: SETTLEMENT_RESULT_MESSAGE[code],
      settlementId: readId(data),
    };
  }
  return failure(code);
}

export async function waiveAppointmentFeeAction(
  formData: FormData,
): Promise<SettlementActionResult> {
  let studioId: string;
  let studioTimezone: string;
  let isOwner: boolean;
  try {
    const { practitioner, studio } = await getCurrentPractitionerWithStudio();
    studioId = studio.id;
    studioTimezone = studio.timezone;
    isOwner = practitioner.role === "owner";
  } catch {
    return { ok: false, code: "unavailable", message: NOT_AUTHORIZED };
  }
  if (!isOwner) return failure("not_owner");

  const appointmentId = String(formData.get("appointment_id") ?? "");
  if (!appointmentId) return failure("invalid_input");
  const amountCents = parseAmountCents(formData.get("amount_cents"));
  if (amountCents === null) return failure("invalid_input");
  const note = formData.get("note") ? parseNote(formData.get("note")) : null;
  if (formData.get("note") && note === null) return failure("invalid_input");

  const adjusted = readFeeAdjustment(formData);
  if (adjusted === "invalid") return failure("invalid_input");
  if (adjusted && "unchanged" in adjusted && await staleSeenFee(adjusted.unchanged, studioId, appointmentId, studioTimezone, isOwner)) {
    return failure("fee_changed");
  }
  const adjustment = adjusted && "p_final_fee_cents" in adjusted ? adjusted : null;
  const supabase = await createClient();
  const args = {
    p_studio_id: studioId,
    p_appointment_id: appointmentId,
    p_amount_cents: amountCents,
    p_note: note,
    p_livemode: inferStripeLivemode(),
  };
  const { data, error } = adjustment
    ? await supabase.rpc("record_adjusted_appointment_settlement", { ...args, p_method: "waived", ...adjustment })
    : await supabase.rpc("waive_appointment_fee", args);
  if (error) return rpcFailure("waive", classifyRpcError(error));

  const code = readCode(data);
  if (!code) return { ok: false, code: "unavailable", message: NOT_AUTHORIZED };
  if (code === "recorded" || code === "already_settled") {
    if (code === "already_settled") {
      const load = await getAppointmentSettlements(studioId, [appointmentId], isOwner).catch(() => ({ ok: false } as const));
      const existing = load.ok ? load.byAppointmentId.get(appointmentId) : undefined;
      if (!existing || existing.id !== readId(data) || existing.method !== "waived" || existing.amountCents !== amountCents ||
          (adjustment && existing.quotedAmountCents !== adjustment.p_final_fee_cents)) {
        // Constraint: no refresh here either, for the same reason as a second payment entry.
        return failure("already_settled");
      }
    }
    await refresh();
    return {
      ok: true,
      code,
      message: SETTLEMENT_RESULT_MESSAGE[code],
      settlementId: readId(data),
    };
  }
  return failure(code);
}

type FinishVisitAndWaiveResult =
  | { ok: true; message: string }
  | { ok: false; error: string; completed?: boolean };

export async function finishVisitAndWaiveFeeAction(formData: FormData): Promise<FinishVisitAndWaiveResult> {
  let studioId: string;
  let timezone: string;
  let isOwner: boolean;
  try {
    const { practitioner, studio } = await getCurrentPractitionerWithStudio();
    if (!practitioner.active || practitioner.role !== "owner") {
      return { ok: false, error: SETTLEMENT_RESULT_MESSAGE.owner_only };
    }
    isOwner = practitioner.role === "owner";
    studioId = studio.id;
    timezone = studio.timezone;
  } catch {
    return { ok: false, error: NOT_AUTHORIZED };
  }

  const rawId = formData.get("appointment_id");
  const appointmentId = typeof rawId === "string" ? rawId.trim() : "";
  const amountCents = parseAmountCents(formData.get("amount_cents"));
  const adjustment = readFeeAdjustment(formData);
  if (!appointmentId || !adjustment || adjustment === "invalid" || "unchanged" in adjustment ||
      adjustment.p_final_fee_cents !== 0 || amountCents !== adjustment.p_reference_fee_cents ||
      (formData.has("note") && parseNote(formData.get("note")) === null)) {
    return { ok: false, error: "Enter a valid booked fee and a reason for the fee waiver." };
  }

  let completed = false;
  try {
    const supabase = await createClient();
    async function readStatus() {
      const { data, error } = await supabase.from("appointments").select("status")
        .eq("studio_id", studioId).eq("id", appointmentId).maybeSingle();
      return error ? null : data?.status ?? null;
    }
    const status = await readStatus();
    completed = status === "completed";
    if (!completed) {
      if (status !== "confirmed") return { ok: false, error: "This appointment cannot be completed. Refresh checkout and try again." };
      if (await staleSeenFee(adjustment.p_reference_fee_cents, studioId, appointmentId, timezone, isOwner)) {
        return { ok: false, error: SETTLEMENT_RESULT_MESSAGE.fee_changed };
      }
      const { getAppointmentPaymentStates, isBilledVisit } = await import("@/lib/billing/appointment-payment-state");
      const states = await getAppointmentPaymentStates(studioId, [appointmentId], timezone, isOwner);
      const state = states.get(appointmentId);
      if (isBilledVisit(states, appointmentId) || (state !== "chargeable" && state !== "no_session")) {
        return { ok: false, error: "This visit's payment status changed or could not be confirmed. Reopen checkout to review it." };
      }

      const { markAppointmentCompleteAction } = await import("@/app/(app)/calendar/actions");
      const completeForm = new FormData();
      completeForm.set("appointment_id", appointmentId);
      try {
        const result = await markAppointmentCompleteAction(completeForm);
        completed = result.ok || await readStatus() === "completed";
        if (!completed) return { ok: false, error: result.ok ? "Could not confirm completion." : result.error };
      } catch {
        completed = await readStatus() === "completed";
        if (!completed) return { ok: false, error: "Visit completion could not be confirmed. Reopen checkout before trying again." };
      }
    }

    const waiverForm = new FormData();
    waiverForm.set("appointment_id", appointmentId);
    waiverForm.set("amount_cents", String(amountCents));
    waiverForm.set("reference_fee_cents", String(adjustment.p_reference_fee_cents));
    waiverForm.set("final_fee_cents", String(adjustment.p_final_fee_cents));
    waiverForm.set("fee_adjustment_reason", adjustment.p_fee_adjustment_reason);
    const note = parseNote(formData.get("note"));
    if (note !== null) waiverForm.set("note", note);
    const waiver = await waiveAppointmentFeeAction(waiverForm);
    if (!waiver.ok) {
      await refresh();
      return { ok: false, completed: true, error: `Visit completed, but the fee waiver was not recorded. ${waiver.message}` };
    }
    return { ok: true, message: "Visit completed and fee waived." };
  } catch {
    return completed
      ? { ok: false, completed: true, error: "Visit completed, but the fee waiver could not be confirmed. Reopen checkout before trying again." }
      : { ok: false, error: "Visit completion could not be confirmed. Reopen checkout before trying again." };
  }
}

export async function supersedeAppointmentSettlementAction(
  formData: FormData,
): Promise<SettlementActionResult> {
  let studioId: string;
  let isOwner: boolean;
  try {
    const { practitioner, studio } = await getCurrentPractitionerWithStudio();
    studioId = studio.id;
    isOwner = practitioner.role === "owner";
  } catch {
    return { ok: false, code: "unavailable", message: NOT_AUTHORIZED };
  }
  if (!isOwner) return failure("not_owner");

  const settlementId = String(formData.get("settlement_id") ?? "");
  const appointmentId = String(formData.get("appointment_id") ?? "");
  const method = String(formData.get("method") ?? "");
  if (!settlementId || !isSettlementMethod(method)) return failure("invalid_input");

  const amountCents = parseAmountCents(formData.get("amount_cents"));
  if (amountCents === null) return failure("invalid_input");
  const reason = parseNote(formData.get("reason"));
  if (!reason) return failure("invalid_input");
  const note = formData.get("note") ? parseNote(formData.get("note")) : null;
  if (formData.get("note") && note === null) return failure("invalid_input");

  if (method.startsWith("paid_") && appointmentId && (await visitCopay(studioId, appointmentId)) === "unreadable") return failure("insurance_unreadable");
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("supersede_appointment_settlement", {
    p_studio_id: studioId,
    p_expected_settlement_id: settlementId,
    p_method: method as SettlementMethod,
    p_amount_cents: amountCents,
    p_reason: reason,
    p_note: note,
    p_livemode: inferStripeLivemode(),
  });
  if (error?.code === "23514" && error.message === "settlement_adjusted_amount_invalid") {
    return failure("invalid_input");
  }
  if (error) return rpcFailure("supersede", classifyRpcError(error));

  const code = readCode(data);
  if (!code) return { ok: false, code: "unavailable", message: NOT_AUTHORIZED };
  if (code === "corrected") {
    freezeCollected(studioId, method, amountCents, readId(data));
    await refresh();
    return {
      ok: true,
      code,
      message: SETTLEMENT_RESULT_MESSAGE[code],
      settlementId: readId(data),
    };
  }
  return failure(code);
}
