import type { OwnerConsentRecord, OwnerConsentRecorder } from "@/lib/sms/owner-consent";
export class InMemoryOwnerConsentRecorder implements OwnerConsentRecorder {
  readonly records: OwnerConsentRecord[] = [];
  fail = false;
  async record(input: OwnerConsentRecord) {
    if (this.fail) return { ok: false as const };
    this.records.push(input);
    return { ok: true as const, consentId: `consent-${this.records.length}` };
  }
}
