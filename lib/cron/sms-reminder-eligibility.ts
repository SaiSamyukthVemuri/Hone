import areaCodes from "@/lib/sms/ca-us-area-codes.json";
import { normalizePhoneForSms } from "@/lib/sms/phone";

export type SmsClientFields = {
  phone: string | null;
  sms_consent_at: string | null;
  sms_opted_out_at: string | null;
  sms_opt_out_source: string | null;
  archived_at: string | null;
};

export const SMS_CLIENT_REQUIREMENTS: ReadonlyArray<{ column: keyof SmsClientFields; present: boolean }> = [
  { column: "phone", present: true },
  { column: "sms_consent_at", present: true },
  { column: "archived_at", present: false },
];

// Constraint: only a Twilio STOP is left to the per-number ledger (#1941); every other opt-out source blocks here.
export const SMS_LEDGER_DECIDED_OPT_OUT_SOURCE = "twilio_stop";

export const SMS_OPT_OUT_CLIENT_FILTER = `sms_opted_out_at.is.null,sms_opt_out_source.eq.${SMS_LEDGER_DECIDED_OPT_OUT_SOURCE}`;

export function clientMayReceiveSmsReminder(client: SmsClientFields): boolean {
  return (
    SMS_CLIENT_REQUIREMENTS.every((r) => (r.present ? Boolean(client[r.column]) : client[r.column] == null)) &&
    (client.sms_opted_out_at == null || client.sms_opt_out_source === SMS_LEDGER_DECIDED_OPT_OUT_SOURCE)
  );
}

// Constraint: filter on the normalized 0199 number before paging so invalid numbers spend no attempts.
function smsDestinationPattern(): string {
  const prefixes = new Map<string, string>();
  for (const code of [...areaCodes.canada, ...areaCodes.unitedStates]) {
    const prefix = code.slice(0, 2);
    prefixes.set(prefix, (prefixes.get(prefix) ?? "") + code.slice(2));
  }
  const areas = [...prefixes].map(([prefix, ends]) => prefix + (ends.length === 1 ? ends : "[" + ends + "]"));
  return "^[+]1(" + areas.join("|") + ")[2-9][0-9]{6}$";
}
export const SMS_REMINDER_PHONE_PATTERN = smsDestinationPattern();
const supported = new RegExp(SMS_REMINDER_PHONE_PATTERN);

export function phonePassesSmsReadPattern(phone: string | null): boolean {
  const destination = normalizePhoneForSms(phone);
  return destination !== null && supported.test(destination);
}

type FilterableQuery<Q> = {
  is(column: string, value: null): Q;
  not(column: string, operator: string, value: null): Q;
  filter(column: string, operator: string, value: string): Q;
  or(filters: string, options: { referencedTable: "client" }): Q;
};

export function applySmsClientPrefilter<Q extends FilterableQuery<Q>>(query: Q): Q {
  let q = query;
  for (const r of SMS_CLIENT_REQUIREMENTS) q = r.present ? q.not(`client.${r.column}`, "is", null) : q.is(`client.${r.column}`, null);
  q = q.or(SMS_OPT_OUT_CLIENT_FILTER, { referencedTable: "client" });
  return q.filter("client.sms_phone", "match", SMS_REMINDER_PHONE_PATTERN);
}
