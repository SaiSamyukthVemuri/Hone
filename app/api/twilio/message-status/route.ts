import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { validateTwilioFormRequest } from "@/lib/sms/twilio";
import {
  isFailedDeliveryStatus,
  isLedgerMessageId,
  isProviderMessageSid,
  normalizeTwilioMessageStatus,
  recordSmsDeliveryStatus,
} from "@/lib/sms/delivery-ledger";
import { recordOpsAlert } from "@/lib/ops/alerts";
import {
  US_CARRIER_BLOCK_ERROR_CODE,
  recordSmsDestinationBlock,
} from "@/lib/sms/destination-block";
import { checkSenderAccount } from "@/lib/sms/sender-account";
import { isSharedNumber, numberIsOnOtherAccount, webhookAccount } from "@/lib/sms/twilio-account";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function logEvent(event: string, fields: Record<string, unknown>): void {
  console.log(JSON.stringify({ event, ...fields, timestamp: new Date().toISOString() }));
}

function logError(event: string, fields: Record<string, unknown>): void {
  console.error(JSON.stringify({ event, ...fields, timestamp: new Date().toISOString() }));
}

function acknowledged(): Response {
  return new NextResponse(null, { status: 200 });
}

function errorCodeOf(raw: string | undefined): number | null {
  if (typeof raw !== "string" || !/^\d{1,8}$/.test(raw)) return null;
  const n = Number(raw);
  return n > 0 ? n : null;
}

export async function POST(req: Request): Promise<Response> {
  let rawBody: string;
  try {
    rawBody = await req.text();
  } catch {
    logError("twilio_status_body_read_failed", {});
    return NextResponse.json({ ok: false }, { status: 400 });
  }

  const signature = req.headers.get("x-twilio-signature");
  if (!signature) {
    logError("twilio_status_missing_signature", {});
    return NextResponse.json({ ok: false }, { status: 403 });
  }

  const formParams: Record<string, string> = {};
  for (const [key, value] of new URLSearchParams(rawBody).entries()) {
    formParams[key] = value;
  }

  const { account, authToken } = webhookAccount(formParams.AccountSid);
  if (!authToken) {
    logError("twilio_status_missing_auth_token", { account });
    return NextResponse.json({ ok: false }, { status: 500 });
  }

  const requestUrl = new URL(req.url);
  const baseOverride = process.env.TWILIO_WEBHOOK_BASE_URL;
  const signedUrl = baseOverride
    ? `${baseOverride.replace(/\/+$/, "")}${requestUrl.pathname}${requestUrl.search}`
    : req.url;

  if (!validateTwilioFormRequest({ authToken, signature, url: signedUrl, formParams })) {
    logError("twilio_status_invalid_signature", {});
    return NextResponse.json({ ok: false }, { status: 403 });
  }

  // Security: one account's report never changes a text that the other account's number sent.
  const from = formParams.From ?? null;
  if (numberIsOnOtherAccount(from, account)) {
    logError("twilio_status_number_on_other_account", { account });
    return acknowledged();
  }

  const messageId = requestUrl.searchParams.get("m");
  if (!isLedgerMessageId(messageId)) {
    logEvent("twilio_status_unaddressed", {});
    return acknowledged();
  }

  const sid = formParams.MessageSid;
  if (!isProviderMessageSid(sid)) {
    logEvent("twilio_status_malformed_sid", {});
    return acknowledged();
  }

  const status = normalizeTwilioMessageStatus(formParams.MessageStatus);
  if (!status) {
    logEvent("twilio_status_ignored", {});
    return acknowledged();
  }

  const admin = createAdminClient();
  const stored = from && !isSharedNumber(from) ? await checkSenderAccount(admin, account, { phoneNumber: from }) : "no_sender";
  if (stored === "different") {
    logError("twilio_status_number_on_other_account", { account });
    return acknowledged();
  }
  if (stored === "unreadable") return NextResponse.json({ ok: false }, { status: 500 });

  const providerErrorCode = errorCodeOf(formParams.ErrorCode);
  const recorded = await recordSmsDeliveryStatus(admin, {
    messageId,
    providerMessageSid: sid,
    status,
    providerErrorCode,
  });
  if (!recorded) {
    return NextResponse.json({ ok: false }, { status: 500 });
  }

  logEvent("twilio_status_recorded", {
    status,
    result: recorded.result,
    providerErrorCode,
  });

  if (
    providerErrorCode === US_CARRIER_BLOCK_ERROR_CODE &&
    isFailedDeliveryStatus(status) &&
    (recorded.result === "updated" || recorded.result === "stale")
  ) {
    const block = await recordSmsDestinationBlock(createAdminClient(), { messageId });
    logEvent("twilio_status_destination_block", { result: block ?? "unavailable" });
  }

  if (recorded.result === "updated" && isFailedDeliveryStatus(status)) {
    await recordOpsAlert({
      severity: "warning",
      event: "sms_delivery_failed",
      message: `An SMS (${recorded.purpose ?? "unknown purpose"}) was not delivered: ${status}${
        providerErrorCode ? `, provider error ${providerErrorCode}` : ""
      }.`,
      studioId: recorded.studioId,
      appointmentId: recorded.appointmentId,
      route: "/api/twilio/message-status",
      safeDetails: {
        sms_message_id: messageId,
        purpose: recorded.purpose,
        provider_status: status,
        provider_error_code: providerErrorCode,
      },
    });
  }

  return acknowledged();
}
