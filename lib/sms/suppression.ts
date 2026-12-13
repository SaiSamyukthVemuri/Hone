import { normalizePhoneForMatch } from "./twilio";



export const CARRIER_SUPPRESSION_SCOPE = "sender_scoped" as const;

export const HONE_SUPPRESSION_SCOPE = "phone_wide" as const;

export type SuppressionScope =
  | typeof CARRIER_SUPPRESSION_SCOPE
  | typeof HONE_SUPPRESSION_SCOPE;


export type SuppressionCandidate = {
  id: string;
  studio_id: string;
  phone: string | null;
  sms_opted_out_at: string | null;
  sms_opt_out_source?: string | null;
};

export type SuppressionTarget = { id: string; studio_id: string };

export type SuppressionSelection = {
  targets: SuppressionTarget[];
  alreadyOptedOutCount: number;
};

export function selectHoneSuppressionTargets(input: {
  candidates: readonly SuppressionCandidate[];
  fromPhone: string;
}): SuppressionSelection {
  const fromDigits = normalizePhoneForMatch(input.fromPhone);
  if (fromDigits.length === 0) {
    return { targets: [], alreadyOptedOutCount: 0 };
  }

  const targets: SuppressionTarget[] = [];
  let alreadyOptedOutCount = 0;

  for (const row of input.candidates) {
    const digits = normalizePhoneForMatch(row.phone);
    if (digits.length === 0 || digits !== fromDigits) continue;
    if (row.sms_opted_out_at) {
      alreadyOptedOutCount += 1;
      continue;
    }
    targets.push({ id: row.id, studio_id: row.studio_id });
  }

  return { targets, alreadyOptedOutCount };
}

export function honeSuppressionAllowsSend(client: {
  sms_consent_at: string | null;
  sms_opted_out_at: string | null;
}): boolean {
  if (client.sms_opted_out_at) return false;
  return Boolean(client.sms_consent_at);
}

export function optedOutRowsForPhone(input: {
  candidates: readonly SuppressionCandidate[];
  phone: string;
}): SuppressionCandidate[] {
  const digits = normalizePhoneForMatch(input.phone);
  if (digits.length === 0) return [];
  return input.candidates.filter((row) => row.sms_opted_out_at && normalizePhoneForMatch(row.phone) === digits);
}

export function isPhoneSuppressedPhoneWide(input: {
  candidates: readonly SuppressionCandidate[];
  phone: string;
}): boolean {
  return (
    selectHoneSuppressionTargets({ candidates: input.candidates, fromPhone: input.phone })
      .alreadyOptedOutCount > 0
  );
}

function rowsForPhone(candidates: readonly SuppressionCandidate[], phone: string): SuppressionCandidate[] {
  const digits = normalizePhoneForMatch(phone);
  if (digits.length === 0) return [];
  return candidates.filter((row) => normalizePhoneForMatch(row.phone) === digits);
}

export function rowIdsForPhone(candidates: readonly SuppressionCandidate[], phone: string): string[] {
  return rowsForPhone(candidates, phone).map((row) => row.id);
}

export function studioIdsForPhone(candidates: readonly SuppressionCandidate[], phone: string): string[] {
  return [...new Set(rowsForPhone(candidates, phone).map((row) => row.studio_id))].sort();
}
