import type { SmsType } from "@/lib/types/database";
import { passesConsentGate, type ConsentGateInput } from "./consent-gate";
import { purposeForSmsType, type SmsPermissionFacts } from "./consent-ledger";
import { appointmentSendVerdict, type AppointmentSmsPermission } from "./consent-ledger-store";


export const APPOINTMENT_SMS_TYPES = ["confirmation", "reminder_24h", "reminder_2h"] as const satisfies readonly SmsType[];

export type WholeGateClient = ConsentGateInput["client"] & { archived_at?: string | null };

type WholeGateInput = {
  studio: ConsentGateInput["studio"];
  client: WholeGateClient;
  facts: SmsPermissionFacts;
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
    rowConsentAt: input.client.sms_consent_at ?? null,
    now: input.now,
  });
}

export function graceSendsAppointmentText(input: WholeGateInput): boolean {
  return APPOINTMENT_SMS_TYPES.some((smsType) => {
    const v = appointmentWholeGate({ ...input, smsType });
    return v.ok && "grace" in v && v.grace === true;
  });
}
