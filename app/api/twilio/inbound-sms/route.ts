import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import {
  isHelpKeyword,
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
import { APPOINTMENT_SMS_HELP_REPLY } from "@/lib/sms/appointment-sms-copy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function messageTwiml(text: string): string {
  const escaped = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return '<?xml version="1.0" encoding="UTF-8"?>' + "<Response><Message>" + escaped + "</Message></Response>";
}

const HELP_TWIML = messageTwiml(APPOINTMENT_SMS_HELP_REPLY);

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

// Security: unauthenticated route; the Twilio signature check below is the only gate.
export async function POST(req: Request): Promise<Response> {
  const authToken = process.env.TWILIO_AUTH_TOKEN;
  if (!authToken) {
    logError("twilio_inbound_missing_auth_token", {});
    return NextResponse.json({ ok: false }, { status: 500 });
  }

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

  const from = typeof formParams.From === "string" ? formParams.From : "";
  const to = typeof formParams.To === "string" ? formParams.To : "";
  const body = typeof formParams.Body === "string" ? formParams.Body : "";
  const messageSid =
    typeof formParams.MessageSid === "string" ? formParams.MessageSid : null;

  if (isHelpKeyword(body)) {
    logEvent("twilio_inbound_help", { messageSid });
    return twimlResponse(HELP_TWIML);
  }

  if (!isStopKeyword(body)) {
    logEvent("twilio_inbound_non_stop", { messageSid });
    return twimlResponse(EMPTY_TWIML);
  }

  const fromDigits = normalizePhoneForMatch(from);
  if (fromDigits.length === 0) {
    logEvent("twilio_inbound_stop_no_digits", { messageSid });
    return twimlResponse(EMPTY_TWIML);
  }

  const admin = createAdminClient();

  let matchedClients: Array<{ id: string; studio_id: string }> = [];
  let alreadyOptedOutCount = 0;
  let clientScanFailed = false;
  try {
    const scan = await readClientSuppressionCandidates(admin, { optedOutOnly: false });
    if (!scan.ok) throw new Error("client scan failed or incomplete");
    const candidates = scan.candidates;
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

  const optedAt = new Date().toISOString();

  // Constraint: a partial opt-out failure must not return 200, or Twilio will not retry.
  const successfullyOptedOutClients: Array<{ id: string; studio_id: string }> = [];
  let optOutErrors = 0;
  for (const matched of matchedClients) {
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
  try {
    const scan = await readProspectSuppressionCandidates(admin, { optedOutOnly: false });
    if (!scan.ok) throw new Error("prospect scan failed or incomplete");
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
      // Constraint: an audit failure never undoes the opt-out.
      logError("twilio_inbound_prospect_audit_insert_failed", {
        successfulCount: successfullyOptedOutProspects.length,
        code: dbErrorCode(prospectAuditErr),
        messageSid,
      });
    }
  }

  if (
    clientScanFailed ||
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
    messageSid,
  });

  return twimlResponse(EMPTY_TWIML);
}
