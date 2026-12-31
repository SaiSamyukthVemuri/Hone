import { NextResponse } from "next/server";
import { resolveHelpReplyStudio } from "@/lib/sms/help-reply-studio";
import { readWaitlistStartOutcome } from "@/lib/sms/start-reply-waitlist";
import { formatSmsSenderNumber } from "@/lib/sms/sender-display";
import { createAdminClient } from "@/lib/supabase/admin-server";
import {
  isFrenchHelpKeyword,
  maskedPhone,
  normalizePhoneForMatch,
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
  FRENCH_SMS_HELP_REPLY,
  appointmentSmsHelpReply,
  FREE_TEXT_STOP_EMAIL_REPLY,
  OLDER_ACCOUNT_HELP_REPLY,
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
  recordSignedSmsKeyword,
  recordSmsStopHolds,
} from "@/lib/sms/consent-ledger-store";
import { chooseFreeTextStopReply, chooseStartReply, unknownSenderStopStands } from "@/lib/sms/consent-ledger";
import { isSmsDestinationInScope, normalizePhoneForSms } from "@/lib/sms/phone";
import { smsDestinationScope } from "@/lib/sms/studio-sender";
import { lookupPhoneWideSuppression } from "@/lib/sms/phone-suppression-lookup";
import { recordOpsAlert, recordOpsAlertDurably } from "@/lib/ops/alerts";
import { sharedNumberStaysSilent } from "@/lib/sms/shared-number-hold";
import { noteUncheckedInbound } from "@/lib/sms/inbound-recovery";
import { isSharedNumber, sendingOpen, type TwilioAccount } from "@/lib/sms/twilio-account";
import { wordForAccount } from "@/lib/sms/inbound-word";
import { webhookNumberOwner, webhookSigner } from "@/lib/sms/webhook-account";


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
  logError("twilio_inbound_number_on_other_account", { account: account.owner, messageSid });
  try {
    await recordOpsAlert({
      severity: "warning",
      event: "twilio_inbound_number_on_other_account",
      message: "A text arrived from one Twilio account for a number that belongs to another one. Check which account holds the number.",
      route: "/api/twilio/inbound-sms",
      safeDetails: { account: account.owner, twilio_message_sid: messageSid },
    });
  } catch {
    logError("twilio_inbound_crossed_alert_failed", { messageSid });
  }
}

async function numberOwner(to: string | null, account: TwilioAccount, current: boolean) {
  try {
    return await webhookNumberOwner(createAdminClient(), account, to, current ? "current" : "historical");
  } catch {
    return "unreadable" as const;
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

  const requestUrlParsed = new URL(req.url);
  const baseOverride = process.env.TWILIO_WEBHOOK_BASE_URL;
  const signedUrl = baseOverride
    ? `${baseOverride.replace(/\/+$/, "")}${requestUrlParsed.pathname}${requestUrlParsed.search}`
    : req.url;

  const signer = await webhookSigner({ signature, url: signedUrl, formParams });
  if (!signer.ok) {
    logError(`twilio_inbound_${signer.reason}`, {});
    if (signer.reason === "key_not_read") await noteUncheckedInbound(formParams.AccountSid);
    return NextResponse.json({ ok: false }, { status: signer.status });
  }
  const { account } = signer;
  // Constraint: while a studio's own number may not send, it answers nobody; what came in is still recorded.
  const say = (text: string) => (account.owner === "legacy" || sendingOpen(account) ? messageTwiml(text) : EMPTY_TWIML);

  const from = typeof formParams.From === "string" ? formParams.From : "";
  const to = typeof formParams.To === "string" ? formParams.To : "";
  const body = typeof formParams.Body === "string" ? formParams.Body : "";
  const messageSid =
    typeof formParams.MessageSid === "string" ? formParams.MessageSid : null;

  // Security: a number on the other account names no studio and accepts no START; a STOP always counts.
  const receiver = normalizePhoneForSms(to);
  // Constraint: Twilio has already handled the reply when a signed webhook includes OptOutType.
  const word = wordForAccount(body, account, formParams.OptOutType);
  const freeText = word === "plain_stop";
  const owner = word === null ? "same" : await numberOwner(receiver, account, word === "start" || freeText);
  const crossed = owner === "different";
  if (crossed) await alertCrossedNumber(account, messageSid);

  if (word === "help") {
    logEvent("twilio_inbound_help", { messageSid });
    const french = isFrenchHelpKeyword(body);
    if (account.owner === "legacy") return twimlResponse(messageTwiml(french ? FRENCH_SMS_HELP_REPLY : OLDER_ACCOUNT_HELP_REPLY));
    let studio: Awaited<ReturnType<typeof resolveHelpReplyStudio>> = null;
    try {
      studio = owner !== "same" ? null : await resolveHelpReplyStudio(createAdminClient(), to);
    } catch {
      studio = null;
    }
    const fallback = french ? FRENCH_SMS_HELP_REPLY : APPOINTMENT_SMS_HELP_REPLY;
    return twimlResponse(say(studio ? appointmentSmsHelpReply(studio, french ? "fr" : "en") : fallback));
  }

  if (word === "start") {
    // Security: consume ignored restarts by MessageSid so a retry after reassignment cannot lift a newer STOP.
    const ignored = owner !== "same" || !receiver;
    const startAdmin = createAdminClient();
    const start = { sender: ignored ? null : to, phone: from, kind: "start" as const, messageSid };
    const signed = await recordSignedSmsKeyword(startAdmin, { ...start, account });
    let recorded = signed.result === "legacy"
      ? ignored && !messageSid ? "error" : await recordSmsKeyword(startAdmin, start)
      : signed.result === "ignored" ? "noop" : signed.result;
    // Security: only retry a receipt without a sender. Retrying a real START could lift a newer STOP.
    if (recorded === "error" && messageSid && (ignored || signed.result !== "legacy")) {
      if (signed.result === "legacy") {
        recorded = await recordSmsKeyword(startAdmin, { ...start, sender: null });
        if (recorded === "error" && account.owner === "hone") await noteUncheckedInbound(account.accountSid);
      } else {
        const receipt = await recordSignedSmsKeyword(startAdmin, { ...start, sender: null, account });
        if (receipt.result === "ignored" || receipt.result === "duplicate") {
          if (ignored) recorded = "noop";
        } else if (account.owner === "hone") {
          await noteUncheckedInbound(account.accountSid);
        }
      }
    }
    // Constraint: before 0410 is applied START changes nothing, as in production today.
    if (recorded === "not_applied") {
      logEvent("twilio_inbound_start_not_applied", { messageSid });
      return twimlResponse(EMPTY_TWIML);
    }
    if (recorded === "error" || owner === "unreadable") {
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
    if (ignored || signed.result === "ignored" || formParams.OptOutType !== undefined) return twimlResponse(EMPTY_TWIML);
    const destination = normalizePhoneForSms(from);
    const scope = smsDestinationScope({ source: isSharedNumber(receiver) ? "shared" : "studio" });
    if (!destination || !isSmsDestinationInScope(destination, scope)) return twimlResponse(EMPTY_TWIML);
    if (recorded === "noop" && sharedNumberStaysSilent(to)) {
      logEvent("twilio_inbound_start_shared_noop", { messageSid });
      return twimlResponse(EMPTY_TWIML);
    }
    const readBack = recorded === "restored" || recorded === "noop" ? await readTextingResumes(startAdmin, from, normalizePhoneForSms(to)) : null;
    const phoneWide =
      readBack && readBack.ok
        ? await lookupPhoneWideSuppression(startAdmin, from, { scope: "appointment", sender: normalizePhoneForSms(to), account })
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
                : reply === "still_blocked" && !sharedNumberStaysSilent(to)
                  ? START_STILL_BLOCKED_REPLY
                  : null;
    return twimlResponse(text === null ? EMPTY_TWIML : say(text));
  }

  if (word === null) {
    logEvent("twilio_inbound_non_stop", { messageSid });
    return twimlResponse(EMPTY_TWIML);
  }
  const replyToStop = freeText && owner === "same";
  let stopDoneTwiml = EMPTY_TWIML;

  const fromDigits = normalizePhoneForMatch(from);
  if (fromDigits.length === 0) {
    logEvent("twilio_inbound_stop_no_digits", { messageSid });
    // Constraint: the legacy sender has no recovery scanner. Persist an operator alert for either account.
    const queued = account.owner === "legacy" || await noteUncheckedInbound(account.accountSid);
    try {
      const saved = await recordOpsAlertDurably({
        severity: "critical",
        event: "twilio_inbound_stop_record_failed",
        message: "A signed opt-out arrived without a phone number. Reconcile the original request before resuming delivery.",
        dedupeKey: messageSid ? "no-origin:" + messageSid : undefined,
        route: "/api/twilio/inbound-sms",
        safeDetails: {},
      });
      if (saved && queued) return twimlResponse(EMPTY_TWIML);
    } catch {
      logError("twilio_inbound_stop_alert_failed", { messageSid });
    }
    return NextResponse.json({ ok: false }, { status: 500 });
  }

  const admin = createAdminClient();

  const stop = { sender: to, phone: from, kind: "stop" as const, messageSid };
  const signed = await recordSignedSmsKeyword(admin, { ...stop, account });
  if (signed.result === "error") {
    const incomplete = signed.phoneHeld !== true;
    if (incomplete && account.owner === "hone") await noteUncheckedInbound(account.accountSid);
    logError("twilio_inbound_stop_record_failed", { messageSid, held: signed.held });
    try {
      await recordOpsAlert({
        severity: incomplete ? "critical" : "warning",
        event: "twilio_inbound_stop_record_failed",
        message: incomplete
          ? "The hold on the original phone could not be confirmed. Verify the inbound STOP before any further texts."
          : "An inbound STOP is held. A verified retry must match the original number, sender and contacts.",
        route: "/api/twilio/inbound-sms",
        safeDetails: { twilio_message_sid: messageSid, held: signed.held },
      });
    } catch {
      logError("twilio_inbound_stop_alert_failed", { messageSid });
    }
    return NextResponse.json({ ok: false }, { status: 500 });
  }
  if (signed.result === "duplicate") return twimlResponse(EMPTY_TWIML);
  const stopRecorded = signed.result === "legacy" ? await recordSmsKeyword(admin, stop) : signed.result;
  if (replyToStop && stopRecorded === "not_applied") {
    stopDoneTwiml = say(FREE_TEXT_STOP_EMAIL_REPLY);
  } else if (replyToStop && stopRecorded !== "error") {
    const stopOnKnownSender =
      (stopRecorded === "recorded" || stopRecorded === "duplicate") && normalizePhoneForSms(to) !== null;
    const keywords = await readSmsPermissionFacts(admin, null, from);
    const choice = chooseFreeTextStopReply({
      stopOnKnownSender,
      unknownSenderStopStands: keywords.ok ? unknownSenderStopStands(keywords.facts.keywords) : null,
    });
    stopDoneTwiml = say(
      choice === "start_can_lift" ? freeTextStopReply(formatSmsSenderNumber(normalizePhoneForSms(to) ?? "")) : FREE_TEXT_STOP_EMAIL_REPLY,
    );
  }
  if (signed.result === "recorded") {
    if (signed.auditFailed) logError("twilio_inbound_audit_insert_failed", { messageSid });
    logEvent("twilio_inbound_stop_processed", {
      successfulCount: signed.clients,
      prospectSuccessfulCount: signed.prospects,
      messageSid,
    });
    return twimlResponse(signed.assigned ? stopDoneTwiml : EMPTY_TWIML);
  }
  if (signed.result !== "legacy") return NextResponse.json({ ok: false }, { status: 500 });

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

  // Constraint: a partial opt-out failure must not return 200; lookupPhoneWideSuppression still holds texts.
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
