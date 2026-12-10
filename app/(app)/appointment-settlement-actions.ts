"use server";

import { dbErrorCode } from "@/lib/logging/error-class";
import { revalidatePath } from "next/cache";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";
import { resolveAppointmentQuotedAmountCents } from "@/lib/billing/appointment-settlement";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { safeLog } from "@/lib/logging/safe-log";
import {
  isPractitionerMethod,
  isSettlementMethod,
  SETTLEMENT_RESULT_MESSAGE,
  type SettlementMethod,
  type SettlementResultCode,
} from "@/lib/billing/settlement-types";

const NOT_AUTHORIZED = "You are not authorized to do that.";

const VISIT_BILLED =
  "This visit is now paid through the visit bill. Reload to see its payments.";
const JURISDICTION_MISSING =
  "This studio's payment country and currency have not been confirmed yet, so nothing was recorded. Contact Hone support to finish payment setup.";

export type SettlementActionResult =
  | { ok: true; code: SettlementResultCode; message: string; settlementId: string | null }
  | {
      ok: false;
      code: SettlementResultCode | "unavailable" | "payment_jurisdiction_missing" | "visit_billed";
      message: string;
    };

type SettlementAction = "record" | "waive" | "supersede" | "undo";

function classifyRpcError(error: { code?: string; message?: string }): {
  dbCode: string;
  jurisdictionMissing: boolean;
  visitBilled: boolean;
} {
  return {
    dbCode: dbErrorCode(error),
    visitBilled: error.code === "PY004" || (typeof error.message === "string" && error.message.startsWith("visit_is_billed:")),
    jurisdictionMissing:
      typeof error.message === "string" &&
      error.message.startsWith("payment_jurisdiction_missing:"),
  };
}

function rpcFailure(
  action: SettlementAction,
  failed: { dbCode: string; jurisdictionMissing: boolean; visitBilled: boolean },
): SettlementActionResult {
  if (failed.visitBilled) return { ok: false, code: "visit_billed", message: VISIT_BILLED };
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

function parseAmountCents(raw: FormDataEntryValue | null): number | null {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!/^\d{1,7}$/.test(text)) return null;
  const n = Number.parseInt(text, 10);
  return Number.isSafeInteger(n) && n >= 0 && n <= 200000 ? n : null;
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
  if (code === "recorded" || code === "already_settled") {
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

export async function undoSettlementForCardAction(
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
  const reason = parseNote(formData.get("reason"));
  if (!settlementId || !reason) return failure("invalid_input");

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("undo_appointment_settlement_for_card", {
    p_studio_id: studioId,
    p_expected_settlement_id: settlementId,
    p_reason: reason,
    p_livemode: inferStripeLivemode(),
  });
  if (error) return rpcFailure("undo", classifyRpcError(error));

  const code = readCode(data);
  if (!code) return { ok: false, code: "unavailable", message: NOT_AUTHORIZED };
  if (code === "undone") {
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
