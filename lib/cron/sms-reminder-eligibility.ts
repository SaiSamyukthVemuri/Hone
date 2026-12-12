export type SmsClientFields = { phone: string | null; sms_consent_at: string | null; sms_opted_out_at: string | null; archived_at: string | null };

export const SMS_CLIENT_REQUIREMENTS: ReadonlyArray<{ column: keyof SmsClientFields; present: boolean }> = [
  { column: "phone", present: true },
  { column: "sms_consent_at", present: true },
  { column: "sms_opted_out_at", present: false },
  { column: "archived_at", present: false },
];

export function clientMayReceiveSmsReminder(client: SmsClientFields): boolean {
  return SMS_CLIENT_REQUIREMENTS.every((r) => (r.present ? Boolean(client[r.column]) : client[r.column] == null));
}

type FilterableQuery<Q> = { is(column: string, value: null): Q; not(column: string, operator: string, value: null): Q };

export function applySmsClientPrefilter<Q extends FilterableQuery<Q>>(query: Q): Q {
  let q = query;
  for (const r of SMS_CLIENT_REQUIREMENTS) q = r.present ? q.not(`client.${r.column}`, "is", null) : q.is(`client.${r.column}`, null);
  return q;
}
