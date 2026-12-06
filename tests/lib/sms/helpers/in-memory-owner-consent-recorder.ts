import type { OwnerConsentRecord, OwnerConsentRecorder } from "@/lib/sms/owner-consent";

/** The durable owner-consent write, in memory: every accepted record, and a switch to make the next write fail. */
export class InMemoryOwnerConsentRecorder implements OwnerConsentRecorder {
  readonly records: OwnerConsentRecord[] = [];
  fail = false;

  async record(input: OwnerConsentRecord) {
    if (this.fail) return { ok: false as const };
    this.records.push(input);
    return { ok: true as const, consentId: `consent-${this.records.length}` };
  }
}
