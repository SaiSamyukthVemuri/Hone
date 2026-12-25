import { NextResponse } from "next/server";
import { resolveHelpReplyStudio } from "@/lib/sms/help-reply-studio";
import { readWaitlistStartOutcome } from "@/lib/sms/start-reply-waitlist";
import { formatSmsSenderNumber } from "@/lib/sms/sender-display";
import { createAdminClient } from "@/lib/supabase/admin-server";
import {
  isHelpKeyword,
  isOptOutKeyword,
  isStartKeyword,
  isStopKeyword,
  maskedPhone,
  normalizePhoneForMatch,
  validateTwilioFormRequest,
} from "@/lib/sms/twilio";
import {
  HONE_SUPPRESSION_SCOPE,
  rowIdsForPhone,
  studioIdsForPhone,
  selectHoneSuppressionTargets,
  type SuppressionCandidate,
} from "@/lib/sms/suppression";
import {
  readClientSuppressionCandidates,
  readProspectSuppressionCandidates,
} from "@/lib/sms/suppression-candidates";
import { dbErrorCode, thrownErrorClass } from "@/lib/logging/error-class";
import {
  APPOINTMENT_SMS_HELP_REPLY,
  appointmentSmsHelpReply,
  FREE_TEXT_STOP_EMAIL_REPLY,
  freeTextStopReply,
  START_RESUMED_REPLY,
  START_STILL_BLOCKED_REPLY,
  startBothResumedReply,
  startEmailOnlyKeptReply,
  startWaitlistResumedReply,
} from "@/lib/sms/appointment-sms-copy";
import {
  readSmsPermissionFacts,
  readStopEventState,
  readTextingResumes,
  recordSmsKeyword,
  recordSmsStopHolds,
} from "@/lib/sms/consent-ledger-store";
import { chooseFreeTextStopReply, chooseStartReply, unknownSenderStopStands } from "@/lib/sms/consent-ledger";
import { normalizePhoneForSms } from "@/lib/sms/phone";
import { lookupPhoneWideSuppression } from "@/lib/sms/phone-suppression-lookup";
import { recordOpsAlert } from "@/lib/ops/alerts";
import { startHasNoEffectYet } from "@/lib/sms/shared-number-hold";
import { checkSenderAccount, type SenderAccountCheck } from "@/lib/sms/sender-account";
import { isSharedNumber, numberIsOnOtherAccount, webhookAccount, type TwilioAccount } from "@/lib/sms/twilio-account";


export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function messageTwiml(text: string): string {
  const escaped = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return '<?xml version="1.0" encoding="UTF-8"?>' + "<Response><Message>" + escaped + "</Message></Response>";
}


const EMPTY_TWIML =
  '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';

function twimlResponse(body: string): NextResponse {
  return new NextResponse(body, {
    status: 200,
    headers: { "Content-Type": "text/xml; charset=utf-8" },
  });
}

function logEvent(event: string, fields: Record<string, unknown>): void {
  console.log(
    JSON.stringify({
      event,
      ...fields,
      timestamp: new Date().toISOString(),
    }),
  );
}

function logError(event: string, fields: Record<string, unknown>): void {
  console.error(
    JSON.stringify({
      event,
      ...fields,
      timestamp: new Date().toISOString(),
    }),
  );
}

async function alertCrossedNumber(account: TwilioAccount, messageSid: string | null): Promise<void> {
  logError("twilio_inbound_number_on_other_account", { account, messageSid });
  try {
    await recordOpsAlert({
      severity: "warning",
      event: "twilio_inbound_number_on_other_account",
      message: "A text arrived from one Twilio account for a number that belongs to the other. Check which account holds the number.",
      route: "/api/twilio/inbound-sms",
      safeDetails: { account, twilio_message_sid: messageSid },
    });
  } catch {
    logError("twilio_inbound_crossed_alert_failed", { messageSid });
  }
}

async function storedAccountCheck(to: string | null, account: TwilioAccount): Promise<SenderAccountCheck> {
  if (!to || isSharedNumber(to)) return "no_sender";
  try {
    return await checkSenderAccount(createAdminClient(), account, { phoneNumber: to });
  } catch {
    return "unreadable";
  }
}

// Security: unauthenticated route; the Twilio signature check below is the only gate.
export async function POST(req: Request): Promise<Response> {
  let rawBody: string;
  try {
    rawBody = await req.text();
  } catch (err) {
    logError("twilio_inbound_body_read_failed", {
      errorClass: thrownErrorClass(err),
    });
    return NextResponse.json({ ok: false }, { status: 400 });
  }

  const signature = req.headers.get("x-twilio-signature");
  if (!signature) {
    logError("twilio_inbound_missing_signature", {});
    return NextResponse.json({ ok: false }, { status: 403 });
  }

  const formParams: Record<string, string> = {};
  try {
    const params = new URLSearchParams(rawBody);
    for (const [key, value] of params.entries()) {
      formParams[key] = value;
    }
  } catch {
    logError("twilio_inbound_body_parse_failed", {});
    return NextResponse.json({ ok: false }, { status: 400 });
  }

  const { account, authToken } = webhookAccount(formParams.AccountSid);
  if (!authToken) {
    logError("twilio_inbound_missing_auth_token", { account });
    return NextResponse.json({ ok: false }, { status: 500 });
  }

  const requestUrlParsed = new URL(req.url);
  const baseOverride = process.env.TWILIO_WEBHOOK_BASE_URL;
  const signedUrl = baseOverride
    ? `${baseOverride.replace(/\/+$/, "")}${requestUrlParsed.pathname}${requestUrlParsed.search}`
    : req.url;

  const validSignature = validateTwilioFormRequest({
    authToken,
    signature,
    url: signedUrl,
    formParams,
  });
  if (!validSignature) {
    logError("twilio_inbound_invalid_signature", {
    });
    return NextResponse.json({ ok: false }, { status: 403 });
  }

  const from = typeof formParams.From === "string" ? formParams.From : "";
  const to = typeof formParams.To === "string" ? formParams.To : "";
  const body = typeof formParams.Body === "string" ? formParams.Body : "";
  const messageSid =
    typeof formParams.MessageSid === "string" ? formParams.MessageSid : null;

  // Security: a number on the other account names no studio and accepts no START; a STOP always counts.
  const receiver = normalizePhoneForSms(to);
  const stored = isHelpKeyword(body) || isStartKeyword(body) ? await storedAccountCheck(receiver, account) : "no_sender";
  const crossed = numberIsOnOtherAccount(receiver, account) || stored === "different";
  if (crossed) await alertCrossedNumber(account, messageSid);

  if (isHelpKeyword(body)) {
    logEvent("twilio_inbound_help", { messageSid });
    let studio: Awaited<ReturnType<typeof resolveHelpReplyStudio>> = null;
    try {
      studio = crossed || stored === "unreadable" ? null : await resolveHelpReplyStudio(createAdminClient(), to);
    } catch {
      studio = null;
    }
    return twimlResponse(messageTwiml(studio ? appointmentSmsHelpReply(studio) : APPOINTMENT_SMS_HELP_REPLY));
  }

  if (isStartKeyword(body)) {
    if (crossed) return twimlResponse(EMPTY_TWIML);
    if (startHasNoEffectYet(to)) {
      logEvent("twilio_inbound_start_shared_hold", { messageSid });
      return twimlResponse(EMPTY_TWIML);
    }
    const startAdmin = createAdminClient();
    const recorded = stored === "unreadable" ? "error" : await recordSmsKeyword(startAdmin, { sender: to, phone: from, kind: "start", messageSid });
    // Constraint: before 0410 is applied START changes nothing, as in production today.
    if (recorded === "not_applied") {
      logEvent("twilio_inbound_start_not_applied", { messageSid });
      return twimlResponse(EMPTY_TWIML);
    }
    if (recorded === "error") {
      logError("twilio_inbound_start_record_failed", { messageSid });
      try {
        await recordOpsAlert({
          severity: "warning",
          event: "twilio_inbound_start_record_failed",
          message: "An inbound START could not be recorded; the sender stays stopped until they send START again.",
          route: "/api/twilio/inbound-sms",
          safeDetails: { twilio_message_sid: messageSid },
        });
      } catch {
        logError("twilio_inbound_start_alert_failed", { messageSid });
      }
      return twimlResponse(EMPTY_TWIML);
    }
    const readBack = recorded === "restored" || recorded === "noop" ? await readTextingResumes(startAdmin, from, normalizePhoneForSms(to)) : null;
    const phoneWide =
      readBack && readBack.ok
        ? await lookupPhoneWideSuppression(startAdmin, from, { scope: "appointment", sender: normalizePhoneForSms(to) })
        : null;
    const waitlist = recorded === "restored" ? await readWaitlistStartOutcome(startAdmin, from, to) : null;
    const reply = chooseStartReply({
      outcome: recorded === "restored" ? "restored" : recorded === "duplicate" ? "duplicate" : "noop",
      readBack:
        readBack && readBack.ok && phoneWide && phoneWide.ok
          ? { resumes: readBack.resumes && !phoneWide.suppressed, stillBlocked: readBack.stillBlocked || phoneWide.suppressed }
          : null,
      waitlist: waitlist && waitlist.ok ? { resumed: waitlist.resumed, emailOnly: waitlist.emailOnly } : null,
    });
    logEvent("twilio_inbound_start", { messageSid, outcome: recorded, reply });
    const studio = waitlist && waitlist.ok ? waitlist.studioName ?? "" : "";
    const text =
      reply === "resumed"
        ? START_RESUMED_REPLY
        : reply === "waitlist"
          ? startWaitlistResumedReply(studio)
          : reply === "both"
            ? startBothResumedReply(studio)
            : reply === "email_only"
              ? startEmailOnlyKeptReply(studio)
              : reply === "resumed_email_only"
                ? `${START_RESUMED_REPLY} ${startEmailOnlyKeptReply(studio)}`
                : reply === "still_blocked"
                  ? START_STILL_BLOCKED_REPLY
                  : null;
    return twimlResponse(text === null ? EMPTY_TWIML : messageTwiml(text));
  }

  if (!isStopKeyword(body)) {
    logEvent("twilio_inbound_non_stop", { messageSid });
    return twimlResponse(EMPTY_TWIML);
  }
  const freeText = !isOptOutKeyword(body);
  let stopDoneTwiml = EMPTY_TWIML;

  const fromDigits = normalizePhoneForMatch(from);
  if (fromDigits.length === 0) {
    logEvent("twilio_inbound_stop_no_digits", { messageSid });
    return twimlResponse(EMPTY_TWIML);
  }

  const admin = createAdminClient();

  const stopRecorded = await recordSmsKeyword(admin, { sender: to, phone: from, kind: "stop", messageSid });
  if (freeText && stopRecorded === "not_applied") {
    stopDoneTwiml = messageTwiml(FREE_TEXT_STOP_EMAIL_REPLY);
  } else if (freeText && stopRecorded !== "error") {
    const stopOnKnownSender =
      (stopRecorded === "recorded" || stopRecorded === "duplicate") && normalizePhoneForSms(to) !== null;
    const keywords = await readSmsPermissionFacts(admin, null, from);
    const choice = chooseFreeTextStopReply({
      stopOnKnownSender,
      unknownSenderStopStands: keywords.ok ? unknownSenderStopStands(keywords.facts.keywords) : null,
    });
    stopDoneTwiml = messageTwiml(
      choice === "start_can_lift" ? freeTextStopReply(formatSmsSenderNumber(normalizePhoneForSms(to) ?? "")) : FREE_TEXT_STOP_EMAIL_REPLY,
    );
  }
  // Constraint: a ledger failure still stamps the client and waitlist rows below, then answers 500 so Twilio retries.
  const stopLedgerFailed = stopRecorded === "error";
  if (stopLedgerFailed) logError("twilio_inbound_stop_record_failed", { messageSid });
  if (stopRecorded === "not_applied") logEvent("twilio_inbound_stop_ledger_not_applied", { messageSid });

  let matchedClients: Array<{ id: string; studio_id: string }> = [];
  let alreadyOptedOutCount = 0;
  let clientScanFailed = false;
  let clientCandidates: SuppressionCandidate[] = [];
  try {
    const scan = await readClientSuppressionCandidates(admin, { optedOutOnly: false });
    if (!scan.ok) throw new Error("client scan failed or incomplete");
    const candidates = scan.candidates;
    clientCandidates = candidates ?? [];
    const selection = selectHoneSuppressionTargets({
      candidates: candidates ?? [],
      fromPhone: from,
    });
    matchedClients = selection.targets;
    alreadyOptedOutCount = selection.alreadyOptedOutCount;
  } catch (err) {
    clientScanFailed = true;
    logError("twilio_inbound_client_scan_failed", {
      errorClass: thrownErrorClass(err),
      messageSid,
    });
  }

  let optedAt = new Date().toISOString();
  let stopLifted = false;
  if (messageSid && (stopRecorded === "recorded" || stopRecorded === "duplicate")) {
    const event = await readStopEventState(admin, messageSid, from);
    if (!event.ok) {
      logError("twilio_inbound_stop_state_read_failed", { messageSid });
      return NextResponse.json({ ok: false }, { status: 500 });
    }
    if (event.state?.lifted) {
      logEvent("twilio_inbound_stop_already_lifted", { messageSid });
      stopLifted = true;
    }
    if (event.state) optedAt = new Date(event.state.occurredAt).toISOString();
  }

  // Constraint: a partial opt-out failure must not return 200, or Twilio will not retry.
  const successfullyOptedOutClients: Array<{ id: string; studio_id: string }> = [];
  let optOutErrors = 0;
  for (const matched of stopLifted ? [] : matchedClients) {
    const { error: updateErr } = await admin
      .from("clients")
      .update({
        sms_opted_out_at: optedAt,
        sms_opt_out_source: "twilio_stop",
      })
      .eq("id", matched.id)
      .is("sms_opted_out_at", null);
    if (updateErr) {
      optOutErrors += 1;
      logError("twilio_inbound_client_optout_failed", {
        clientId: matched.id,
        code: dbErrorCode(updateErr),
        messageSid,
      });
    } else {
      successfullyOptedOutClients.push(matched);
    }
  }

  let matchedProspects: Array<{ id: string; studio_id: string }> = [];
  let prospectsAlreadyOptedOutCount = 0;
  let prospectScanFailed = false;
  let prospectCandidates: SuppressionCandidate[] = [];
  try {
    const scan = await readProspectSuppressionCandidates(admin, { optedOutOnly: false });
    if (!scan.ok) throw new Error("prospect scan failed or incomplete");
    prospectCandidates = scan.candidates;
    const prospectSelection = selectHoneSuppressionTargets({
      candidates: scan.candidates,
      fromPhone: from,
    });
    matchedProspects = prospectSelection.targets;
    prospectsAlreadyOptedOutCount = prospectSelection.alreadyOptedOutCount;
  } catch (err) {
    prospectScanFailed = true;
    logError("twilio_inbound_prospect_scan_failed", {
      errorClass: thrownErrorClass(err),
      messageSid,
    });
  }

  // Security: a stamped row cannot be re-stamped (0211), so an unrecorded STOP holds its rows instead.
  if (stopLedgerFailed) {
    const hold = await recordSmsStopHolds(admin, {
      messageSid,
      heldAt: optedAt,
      clientIds: rowIdsForPhone(clientCandidates, from),
      entryIds: rowIdsForPhone(prospectCandidates, from),
    });
    if (!hold.ok) logError("twilio_inbound_stop_hold_failed", { messageSid });
    // Security: a failed hold or scan may leave a row textable, so page the operator.
    const holdIncomplete = !hold.ok || clientScanFailed || prospectScanFailed;
    try {
      await recordOpsAlert({
        severity: holdIncomplete ? "critical" : "warning",
        event: "twilio_inbound_stop_record_failed",
        message: holdIncomplete
          ? "An inbound STOP could not be recorded, and not every row with its number could be held. Record it by hand from the MessageSid (runbook §6)."
          : "An inbound STOP could not be recorded; its rows are held stopped until a retry records it.",
        route: "/api/twilio/inbound-sms",
        safeDetails: {
          twilio_message_sid: messageSid,
          held: hold.ok ? hold.held : null,
          ...(holdIncomplete ? { fallback_stamp_at: optedAt } : {}),
          studio_ids: [...new Set([...studioIdsForPhone(clientCandidates, from), ...studioIdsForPhone(prospectCandidates, from)])].sort(),
          ...(clientScanFailed ? { client_scan_failed: true } : {}),
          ...(prospectScanFailed ? { prospect_scan_failed: true } : {}),
        },
      });
    } catch {
      logError("twilio_inbound_stop_alert_failed", { messageSid });
    }
  }

  const successfullyOptedOutProspects: Array<{ id: string; studio_id: string }> = [];
  let prospectOptOutErrors = 0;
  if (matchedProspects.length > 0) {
    const { data: stamped, error: suppressErr } = await admin.rpc(
      "suppress_waitlist_prospects",
      {
        p_entry_ids: matchedProspects.map((m) => m.id),
        p_opted_at: optedAt,
      },
    );
    if (suppressErr) {
      prospectOptOutErrors += 1;
      logError("twilio_inbound_prospect_optout_failed", {
        matchedCount: matchedProspects.length,
        code: dbErrorCode(suppressErr),
        messageSid,
      });
    } else {
      const byId = new Map(matchedProspects.map((m) => [m.id, m.studio_id]));
      for (const row of (stamped ?? []) as Array<{ stamped_id: string }>) {
        const studioId = byId.get(row.stamped_id);
        if (studioId) {
          successfullyOptedOutProspects.push({ id: row.stamped_id, studio_id: studioId });
        }
      }
    }
  }


  if (successfullyOptedOutClients.length > 0) {
    const auditRows = successfullyOptedOutClients.map((m) => ({
      studio_id: m.studio_id,
      actor_id: null,
      action: "sms_opt_out",
      entity_type: "client",
      entity_id: m.id,
      metadata: {
        source: "twilio_stop",
        suppression_scope: HONE_SUPPRESSION_SCOPE,
        twilio_message_sid: messageSid,
        to: maskedPhone(to),
      },
    }));
    const { error: auditErr } = await admin
      .from("audit_logs")
      .insert(auditRows);
    if (auditErr) {
      logError("twilio_inbound_audit_insert_failed", {
        successfulCount: successfullyOptedOutClients.length,
        code: dbErrorCode(auditErr),
        messageSid,
      });
    }
  }

  if (successfullyOptedOutProspects.length > 0) {
    const prospectAuditRows = successfullyOptedOutProspects.map((m) => ({
      studio_id: m.studio_id,
      actor_id: null,
      action: "sms_opt_out",
      entity_type: "new_client_waitlist_entry",
      entity_id: m.id,
      metadata: {
        source: "twilio_stop",
        suppression_scope: HONE_SUPPRESSION_SCOPE,
        twilio_message_sid: messageSid,
        to: maskedPhone(to),
      },
    }));
    const { error: prospectAuditErr } = await admin
      .from("audit_logs")
      .insert(prospectAuditRows);
    if (prospectAuditErr) {
      // Constraint: an audit failure never undoes the opt-out.
      logError("twilio_inbound_prospect_audit_insert_failed", {
        successfulCount: successfullyOptedOutProspects.length,
        code: dbErrorCode(prospectAuditErr),
        messageSid,
      });
    }
  }

  if (stopLedgerFailed) return NextResponse.json({ ok: false }, { status: 500 });

  if (
    (!stopLifted && clientScanFailed) ||
    optOutErrors > 0 ||
    prospectOptOutErrors > 0 ||
    prospectScanFailed
  ) {
    logError("twilio_inbound_stop_partial_optout_failed", {
      matchedCount: matchedClients.length,
      successfulCount: successfullyOptedOutClients.length,
      optOutErrors,
      clientScanFailed,
      prospectMatchedCount: matchedProspects.length,
      prospectSuccessfulCount: successfullyOptedOutProspects.length,
      prospectOptOutErrors,
      prospectScanFailed,
      messageSid,
    });
    return NextResponse.json({ ok: false }, { status: 500 });
  }

  logEvent("twilio_inbound_stop_processed", {
    matchedCount: matchedClients.length,
    alreadyOptedOutCount,
    successfulCount: successfullyOptedOutClients.length,
    prospectMatchedCount: matchedProspects.length,
    prospectAlreadyOptedOutCount: prospectsAlreadyOptedOutCount,
    prospectSuccessfulCount: successfullyOptedOutProspects.length,
    stopLifted,
    messageSid,
  });

  return twimlResponse(stopLifted ? EMPTY_TWIML : stopDoneTwiml);
}
