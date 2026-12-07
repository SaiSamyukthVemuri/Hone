import { NextResponse } from "next/server";
import { resolveHelpReplyStudio } from "@/lib/sms/help-reply-studio";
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
  selectHoneSuppressionTargets,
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
  FREE_TEXT_STOP_REPLY,
  START_RESUMED_REPLY,
  START_STILL_BLOCKED_REPLY,
} from "@/lib/sms/appointment-sms-copy";
import {
  readSmsPermissionFacts,
  readStopEventState,
  readTextingResumes,
  recordSmsKeyword,
} from "@/lib/sms/consent-ledger-store";
import { chooseFreeTextStopReply, chooseStartReply, unknownSenderStopStands } from "@/lib/sms/consent-ledger";
import { normalizePhoneForSms } from "@/lib/sms/phone";
import { recordOpsAlert } from "@/lib/ops/alerts";

// Twilio inbound SMS webhook (PR Twilio v1).
//
// This route is the ONLY entry point for STOP opt-outs. It is wired
// directly to Twilio's Messaging webhook (configure in the Twilio
// Console -> Messaging Service -> Inbound Settings). The middleware
// allows this path unauthenticated; the route authenticates via the
// X-Twilio-Signature header before touching any DB row.
//
// Security model:
//   1. Read the raw request body as text BEFORE parsing. We must
//      validate the signature against the exact bytes Twilio sent.
//   2. Parse the body as application/x-www-form-urlencoded.
//   3. Build the canonical signed URL: TWILIO_WEBHOOK_BASE_URL +
//      pathname + search if the env var is set; otherwise request.url.
//      The env var path is preferred because the request URL the
//      runtime sees can be the internal Vercel deployment URL rather
//      than the public hone.care URL Twilio actually signed.
//   4. HMAC-SHA1 over the URL plus sorted POST fields; timing-safe
//      compare. validateTwilioFormRequest does this.
//   5. Invalid signature -> 403 and zero DB writes.
//   6. Valid signature: if Body is a STOP keyword, mark every client
//      whose phone (normalized to digits only) matches the From digits
//      as opted out. Audit one row per matched client; STOP failure on
//      the audit insert does not roll back the opt-out (the opt-out
//      is the critical safety action).
//   7. START / UNSTOP (0410): lift a standing STOP for (To, From) in the
//      keyword ledger and nothing else. It touches no client or waitlist
//      row and creates no consent; the send-time verdict decides what it
//      restores (lib/sms/consent-ledger.ts). A ledger failure answers 200
//      and is logged: a retried START could land after a newer STOP and
//      lift it, so a lost START fails closed (the person re-sends it).
//   8. Any other body: empty <Response/>. We do NOT store the body or
//      try to interpret it.
//
// STOP (0410) is recorded in the keyword ledger keyed (To, From) FIRST,
// then the existing row stamps run unchanged. The ledger is what the
// appointment send path reads, and what START can lift.
//
// Logging discipline:
//   * Never log From or To numbers, masked or not, in a log line (MSG-007:
//     a masked number still discloses its last two digits). The audit rows
//     below keep the masked form; they are first-party records, not logs.
//   * Never log Body for non-STOP messages (could contain PII).
//   * Never log Auth Token.

// Force Node runtime so node:crypto is available for the HMAC. The
// middleware exception is by exact path, matching this file's route.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The reply texts live in lib/sms/appointment-sms-copy.ts (the one source the booking checkbox and /sms-consent also print).
function messageTwiml(text: string): string {
  const escaped = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return '<?xml version="1.0" encoding="UTF-8"?>' + "<Response><Message>" + escaped + "</Message></Response>";
}

// STOP-family keywords get an EMPTY response. The opt-out confirmation a person receives is the carrier's / Twilio's own (on a toll-free
// number the carrier answers STOP itself and Twilio blocks the number, so a <Message> from here would be a duplicate or fail 21610).
// HELP/INFO get the studio's reply (HON-93: the studio whose number was texted, else no studio named). START/UNSTOP also get an EMPTY
// response: the provider's own opt-in confirmation is the reply.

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

export async function POST(req: Request): Promise<Response> {
  const authToken = process.env.TWILIO_AUTH_TOKEN;
  if (!authToken) {
    // No Auth Token configured: we cannot validate the signature, so
    // we must refuse rather than silently accept STOP requests. This
    // is the same posture the Stripe webhook takes when its secret
    // is missing.
    logError("twilio_inbound_missing_auth_token", {});
    return NextResponse.json({ ok: false }, { status: 500 });
  }

  // Read raw bytes BEFORE parsing so the signature comparison sees
  // the exact body Twilio signed.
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

  // Parse the form body once. The signature validator needs a flat
  // Record<string,string>; the route logic also needs to read named
  // fields below.
  const formParams: Record<string, string> = {};
  try {
    const params = new URLSearchParams(rawBody);
    for (const [key, value] of params.entries()) {
      // URLSearchParams preserves last-occurrence on duplicate keys,
      // which matches Twilio's documented behaviour.
      formParams[key] = value;
    }
  } catch {
    logError("twilio_inbound_body_parse_failed", {});
    return NextResponse.json({ ok: false }, { status: 400 });
  }

  // Build the canonical signed URL. Twilio signs the public URL it
  // was configured with; the request URL the route sees from inside
  // Vercel may be the internal deployment hostname, which would fail
  // validation. Operators set TWILIO_WEBHOOK_BASE_URL=https://hone.care
  // to make this deterministic.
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
      // Do not log the signature or any body field; the From/Body in
      // formParams cannot be trusted yet.
    });
    return NextResponse.json({ ok: false }, { status: 403 });
  }

  // Signature OK. Now we can trust formParams.
  const from = typeof formParams.From === "string" ? formParams.From : "";
  const to = typeof formParams.To === "string" ? formParams.To : "";
  const body = typeof formParams.Body === "string" ? formParams.Body : "";
  const messageSid =
    typeof formParams.MessageSid === "string" ? formParams.MessageSid : null;

  if (isHelpKeyword(body)) {
    // HELP / INFO: a reply to the sender, nothing proactive, nothing written, the body is not logged. The only read is the studio
    // configuration behind the number texted (HON-93), never a client; an uncertain answer gives the reply that names no studio.
    logEvent("twilio_inbound_help", { messageSid });
    let studio: Awaited<ReturnType<typeof resolveHelpReplyStudio>> = null;
    try {
      studio = await resolveHelpReplyStudio(createAdminClient(), to);
    } catch {
      studio = null; // no database: the reply that names no studio, never an error
    }
    return twimlResponse(messageTwiml(studio ? appointmentSmsHelpReply(studio) : APPOINTMENT_SMS_HELP_REPLY));
  }

  if (isStartKeyword(body)) {
    // START lifts the block on To only (Sam, 7 Dec 2026: START restores only the number that received it); it writes nothing otherwise. No row is touched and no consent is created.
    const startAdmin = createAdminClient();
    const recorded = await recordSmsKeyword(startAdmin, { sender: to, phone: from, kind: "start", messageSid });
    if (recorded === "error") {
      // 200, NOT 500, on purpose: a Twilio retry could arrive after a newer STOP and lift it (events are ordered by receipt; Twilio sends
      // no message time). A START that is not recorded fails closed: the person stays stopped and can send START again.
      logError("twilio_inbound_start_record_failed", { messageSid });
      // Seen, not just logged: the person asked to resume and is still stopped. No number, no body (MSG-007). Contained: an alert that
      // throws must not change the answer.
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
    // THE REPLY TELLS ONLY WHAT IS TRUE (Sam, 4 Dec 2026): "back on" only after the send verdict is read back ok for an agreed purpose;
    // "can't turn texts back on" while another block stands; nothing when nothing was stopped or the read-back failed.
    const readBack = recorded === "restored" || recorded === "noop" ? await readTextingResumes(startAdmin, from, normalizePhoneForSms(to)) : null;
    const reply = chooseStartReply({
      outcome: recorded === "restored" ? "restored" : recorded === "duplicate" ? "duplicate" : "noop",
      readBack: readBack && readBack.ok ? { resumes: readBack.resumes, stillBlocked: readBack.stillBlocked } : null,
    });
    logEvent("twilio_inbound_start", { messageSid, outcome: recorded, reply });
    if (reply === "resumed") return twimlResponse(messageTwiml(START_RESUMED_REPLY));
    if (reply === "still_blocked") return twimlResponse(messageTwiml(START_STILL_BLOCKED_REPLY));
    return twimlResponse(EMPTY_TWIML);
  }

  if (!isStopKeyword(body)) {
    // Any other inbound message is acknowledged with an empty TwiML and
    // not persisted. We do not log the body (could be PII).
    logEvent("twilio_inbound_non_stop", { messageSid });
    return twimlResponse(EMPTY_TWIML);
  }
  // A free-text opt-out ("stop texting me") gets Hone's own one-line confirmation: Twilio sends none for free text. A STOP keyword is
  // confirmed by the carrier / Twilio, so it keeps the empty response. Decided after the ledger write, below.
  const freeText = !isOptOutKeyword(body);
  let stopDoneTwiml = EMPTY_TWIML;

  const fromDigits = normalizePhoneForMatch(from);
  if (fromDigits.length === 0) {
    // No digits to match against; nothing to opt out. Still ack with an
    // empty response: the carrier's own STOP confirmation is the reply.
    logEvent("twilio_inbound_stop_no_digits", { messageSid });
    return twimlResponse(EMPTY_TWIML);
  }

  const admin = createAdminClient();

  // 0410: the STOP is a fact about (To, From) first. Recorded BEFORE the row stamps; a failure is a 500 so Twilio retries (the MessageSid
  // makes the retry one event). An unusable To is still recorded (sender unknown) and blocks every sender.
  const stopRecorded = await recordSmsKeyword(admin, { sender: to, phone: from, kind: "stop", messageSid });
  if (freeText && stopRecorded !== "error") {
    // "Reply START to resubscribe" only when a START to this same number could lift it (Sam, 4 Dec 2026).
    const stopOnKnownSender =
      (stopRecorded === "recorded" || stopRecorded === "duplicate") && normalizePhoneForSms(to) !== null;
    const keywords = await readSmsPermissionFacts(admin, null, from);
    const choice = chooseFreeTextStopReply({
      stopOnKnownSender,
      unknownSenderStopStands: keywords.ok ? unknownSenderStopStands(keywords.facts.keywords) : null,
    });
    stopDoneTwiml = messageTwiml(choice === "start_can_lift" ? FREE_TEXT_STOP_REPLY : FREE_TEXT_STOP_EMAIL_REPLY);
  }
  if (stopRecorded === "error") {
    logError("twilio_inbound_stop_record_failed", { messageSid });
    return NextResponse.json({ ok: false }, { status: 500 });
  }

  // Find every client whose stored phone (normalized to digits only)
  // matches the inbound From. STOP applies phone-wide: if the same
  // number is used across studios (e.g. one client at two clinics),
  // all matching client rows get opted out. This is intentional;
  // phone-number ownership is per-person, not per-studio.
  //
  // We scan every row with a phone and filter in-app because the schema
  // stores phone as free text without a normalized index. The scan reads
  // in keyset pages until it is complete (lib/sms/suppression-candidates),
  // because a single PostgREST response stops at the API's row limit
  // without an error. A future indexed normalized_phone column can replace
  // the scan without touching the route.
  //
  // Retry-dedup: we also select sms_opted_out_at and skip rows that
  // are already opted out. If Twilio retries this webhook (which it
  // will on the 500 path below when a partial opt-out failure
  // occurred), the second attempt only touches rows that were missed,
  // never re-stamping or double-auditing already-opted-out clients.
  let matchedClients: Array<{ id: string; studio_id: string }> = [];
  let alreadyOptedOutCount = 0;
  let clientScanFailed = false;
  try {
    // Read COMPLETELY (Codex P1 4234615485): one PostgREST response stops at
    // the API's row limit with no error, so a single read would silently miss
    // every match past it. A failed or incomplete read is a scan failure.
    const scan = await readClientSuppressionCandidates(admin, { optedOutOnly: false });
    if (!scan.ok) throw new Error("client scan failed or incomplete");
    const candidates = scan.candidates;
    // COMMS-01B: the phone-wide rule is now a NAMED, TESTED concept in
    // lib/sms/suppression.ts rather than a loop here. Behaviour is unchanged;
    // what changed is that per-studio senders cannot quietly narrow it. Note
    // that `to` is NOT passed: the number a STOP arrived on must never scope
    // who gets opted out. See tests/lib/sms/suppression.test.ts.
    const selection = selectHoneSuppressionTargets({
      candidates: candidates ?? [],
      fromPhone: from,
    });
    matchedClients = selection.targets;
    alreadyOptedOutCount = selection.alreadyOptedOutCount;
  } catch (err) {
    // RECORDED, NOT RETURNED. This used to return 500 here, which was correct
    // while clients were the only record type — but it now sits ABOVE the
    // prospect pass, so a persistent `clients` read failure would stop a
    // perfectly healthy waitlist prospect from ever being suppressed, on every
    // retry. That is the opposite of the isolation this route claims between
    // record types. The 500 still happens; it is just decided once, after both
    // passes have had their turn.
    clientScanFailed = true;
    logError("twilio_inbound_client_scan_failed", {
      errorClass: thrownErrorClass(err),
      messageSid,
    });
  }

  // 0410: the row stamps carry the ledger STOP's OWN time, so a Twilio retry never moves them later; and when that STOP has already been
  // lifted by a later START on its sender (a retry arriving after the person's START), no row is stamped at all. A STOP with no ledger
  // event (no usable number, no MessageSid) keeps the request time.
  let optedAt = new Date().toISOString();
  // Codex P2 4817943154: a LIFTED STOP is a retry that arrived after the person's START (its first attempt recorded the ledger, then a
  // stamp failed and answered 500). START restores appointment texts only, never waitlist texts, so the waitlist suppression below must
  // still be finished at the STOP's own time; only the client (appointment) stamps are skipped.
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

  // Stamp opt-out on every newly-matched client. Tracking successful
  // rows separately from failed ones is the heart of the P1 fix: a
  // partial failure must NOT be reported to Twilio as 200 (Twilio
  // would not retry, and Hone would be left with an opted-in client
  // who tried to STOP). We attempt every row first so a single bad
  // row does not deny the protection to the others, then decide the
  // HTTP status from the aggregate result.
  //
  // The update filter also adds `is("sms_opted_out_at", null)` as a
  // belt-and-suspenders: if two retries race after the scan but
  // before the updates, the second update is a no-op rather than a
  // double stamp. We treat row-count == 0 in that case as a benign
  // skip (the row was opted out between scan and update), not as an
  // error.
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
      // No driver error and we filtered to non-opted-out rows; the
      // stamp either landed on this attempt or this row had been
      // opted out concurrently (benign). Either way, only audit rows
      // that we actually attempted to opt out so a retry that finds
      // everything already opted out produces zero new audit rows.
      successfullyOptedOutClients.push(matched);
    }
  }

  // -------------------------------------------------------------------------
  // WAITLIST PROSPECTS — THE SAME RULE, A SECOND RECORD TYPE
  // -------------------------------------------------------------------------
  //
  // 0202 gave waitlist entries the six SMS columns, which made it possible to
  // RECORD a prospect's consent while nothing could honour their STOP. That is
  // the half-promise `ProfileAdapterCapabilities.recordsSmsConsent` exists to
  // refuse, and closing it is this slice.
  //
  // THIS IS NOT A SECOND SUPPRESSION SYSTEM. It calls the same
  // `selectHoneSuppressionTargets` with the same `from`, for the same reason:
  // the phone-wide rule is a statement by a PERSON about their PHONE. A client
  // row and a prospect row that carry the same number are the same human, and
  // one STOP must reach both.
  //
  // `to` is not passed here either. Neither the studio nor the sender the
  // message arrived on may narrow who is opted out.
  //
  // WHY COMMANDS RATHER THAN A TABLE WRITE: 0185 revoked ALL privileges on
  // new_client_waitlist_entries from every role including service_role, so this
  // route holds no DML on those rows. 0202's two commands are the only path,
  // and the stamping one is idempotent (`and e.sms_opted_out_at is null`) and
  // returns the rows it actually stamped — so retry-dedup is the database's
  // answer rather than a count this route infers.
  let matchedProspects: Array<{ id: string; studio_id: string }> = [];
  let prospectsAlreadyOptedOutCount = 0;
  let prospectScanFailed = false;
  try {
    // Read COMPLETELY, as the client scan above is.
    const scan = await readProspectSuppressionCandidates(admin, { optedOutOnly: false });
    if (!scan.ok) throw new Error("prospect scan failed or incomplete");
    const prospectSelection = selectHoneSuppressionTargets({
      candidates: scan.candidates,
      fromPhone: from,
    });
    matchedProspects = prospectSelection.targets;
    prospectsAlreadyOptedOutCount = prospectSelection.alreadyOptedOutCount;
  } catch (err) {
    // Same posture as the client scan: if we cannot read, we cannot suppress,
    // and a 500 lets Twilio retry. Recorded rather than returned immediately so
    // the client rows already stamped above are not re-attempted needlessly.
    prospectScanFailed = true;
    logError("twilio_inbound_prospect_scan_failed", {
      errorClass: thrownErrorClass(err),
      messageSid,
    });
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
      // The command returns only rows it stamped on THIS call, so a retry that
      // finds everything already opted out produces zero audit rows. studio_id
      // comes from the scan, which is the only place it is known.
      const byId = new Map(matchedProspects.map((m) => [m.id, m.studio_id]));
      for (const row of (stamped ?? []) as Array<{ stamped_id: string }>) {
        const studioId = byId.get(row.stamped_id);
        if (studioId) {
          successfullyOptedOutProspects.push({ id: row.stamped_id, studio_id: studioId });
        }
      }
    }
  }

  // If ANY matched-client update failed, return 500 so Twilio retries.
  // The successful subset is already persisted and will not be retried
  // (the scan above skips already-opted-out rows). The next attempt
  // only sees the failed subset and either succeeds or 500s again.

  // Audit only successfully-opted-out clients. studio_id is required
  // by the audit_logs table; we set it from the matched client's row.
  // STOP success is NOT contingent on audit success; an audit failure
  // logs but does not roll back the opt-out and does not change the
  // response status. Twilio still receives the STOP TwiML.
  if (successfullyOptedOutClients.length > 0) {
    const auditRows = successfullyOptedOutClients.map((m) => ({
      studio_id: m.studio_id,
      actor_id: null,
      action: "sms_opt_out",
      entity_type: "client",
      entity_id: m.id,
      metadata: {
        source: "twilio_stop",
        // The opt-out is phone-wide across studios, not scoped to the sender
        // the message arrived on. Recorded so the record says which rule ran.
        suppression_scope: HONE_SUPPRESSION_SCOPE,
        twilio_message_sid: messageSid,
        from: maskedPhone(from),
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

  // Prospect opt-outs are audited on the same terms as client ones: same
  // action, same phone-wide scope recorded, masked numbers only. The entity
  // type differs because the row does, and a reader should be able to tell a
  // suppressed prospect from a suppressed client without joining anything.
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
        from: maskedPhone(from),
        to: maskedPhone(to),
      },
    }));
    const { error: prospectAuditErr } = await admin
      .from("audit_logs")
      .insert(prospectAuditRows);
    if (prospectAuditErr) {
      // Same posture as the client audit: the opt-out stands, the audit failure
      // is logged, and Twilio still gets its TwiML. An audit row is a record of
      // a suppression that already happened; losing it must not un-suppress.
      logError("twilio_inbound_prospect_audit_insert_failed", {
        successfulCount: successfullyOptedOutProspects.length,
        code: dbErrorCode(prospectAuditErr),
        messageSid,
      });
    }
  }

  // DECIDED AFTER THE AUDITS, DELIBERATELY. This block used to sit above them,
  // so a partial failure returned before either audit ran — and because a retry
  // skips rows already stamped, the audit row for a suppression that DID land
  // was lost for good. A suppression with no record of it is the one outcome
  // neither a person nor an operator can reconstruct later.
  // ONE STATUS FOR BOTH RECORD TYPES. A prospect that could not be read or
  // stamped is exactly as unprotected as a client that could not be, so it
  // earns the same retry. Reporting 200 here would leave a person who texted
  // STOP still opted in, with Twilio never asking again.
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

  // A lifted STOP was already answered on its first attempt; the retry adds no reply.
  return twimlResponse(stopLifted ? EMPTY_TWIML : stopDoneTwiml);
}
