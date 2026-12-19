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

export const SMS_PHONE_AT_LEAST_8_DIGITS_PATTERN = "([0-9][^0-9]*){8}";

export function phonePassesSmsReadPattern(phone: string | null): boolean {
  return phone != null && new RegExp(SMS_PHONE_AT_LEAST_8_DIGITS_PATTERN).test(phone);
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
  return q.filter("client.phone", "match", SMS_PHONE_AT_LEAST_8_DIGITS_PATTERN);
}
