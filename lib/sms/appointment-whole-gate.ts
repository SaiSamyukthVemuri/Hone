import type { SmsType } from "@/lib/types/database";
import { passesConsentGate, type ConsentGateInput } from "./consent-gate";
import { purposeForSmsType, type SmsPermissionFacts } from "./consent-ledger";
import { appointmentSendVerdict, type AppointmentSmsPermission } from "./consent-ledger-store";

// HON-93 (Privacy addenda O.1 and P.1): the WHOLE send gate for one appointment text, in ONE place, over facts the caller has read:
//   1. the reminder cron's archived skip (MSG-ARCH-01: an archived client is not texted automatically);
//   2. passesConsentGate: the pilot allowlist, the studio's switch for that text, the row's withdrawal (any stamp that is not a Twilio
//      STOP is terminal), the row's own consent, and a textable phone;
//   3. appointmentSendVerdict: the send path's own verdict on the 0410 facts, and its only legacy-consent grace decision.
// Every practitioner- or client-facing claim that texts "continue" under the grace (the chart card, the Clients roster and its notice,
// the chart header badge, the renewal page) asks graceSendsAppointmentText, so none can say texts continue when the send path would
// refuse. tests/lib/sms/chart-grace-parity.test.ts pins it to passesConsentGate + checkAppointmentSmsPermission for every combination.

export const APPOINTMENT_SMS_TYPES = ["confirmation", "reminder_24h", "reminder_2h"] as const satisfies readonly SmsType[];

export type WholeGateClient = ConsentGateInput["client"] & { archived_at?: string | null };

type WholeGateInput = {
  studio: ConsentGateInput["studio"];
  client: WholeGateClient;
  facts: SmsPermissionFacts;
  /** The studio's own approved sender, as the send path resolves it. */
  sender: string | null;
  now?: Date;
};

export function appointmentWholeGate(input: WholeGateInput & { smsType: SmsType }): AppointmentSmsPermission | { ok: false; reason: string } {
  if (input.client.archived_at) return { ok: false, reason: "client_archived" };
  const gate = passesConsentGate({
    studio: input.studio,
    client: {
      phone: input.client.phone,
      sms_consent_at: input.client.sms_consent_at,
      sms_opted_out_at: input.client.sms_opted_out_at,
      sms_opt_out_source: input.client.sms_opt_out_source ?? null,
    },
    smsType: input.smsType,
  });
  if (!gate.ok) return gate;
  const rowStopAt = input.client.sms_opt_out_source === "twilio_stop" ? (input.client.sms_opted_out_at ?? null) : null;
  return appointmentSendVerdict(input.facts, {
    studioId: input.studio.id,
    purpose: purposeForSmsType(input.smsType),
    sender: input.sender,
    rowStopAt,
    // Codex P2 4820136861: the legacy grace covers only a row consent recorded before the grace started.
    rowConsentAt: input.client.sms_consent_at ?? null,
    now: input.now,
  });
}

/** Whether at least one appointment text to this client would be sent right now, and only because of the legacy-consent grace. */
export function graceSendsAppointmentText(input: WholeGateInput): boolean {
  return APPOINTMENT_SMS_TYPES.some((smsType) => {
    const v = appointmentWholeGate({ ...input, smsType });
    return v.ok && "grace" in v && v.grace === true;
  });
}
