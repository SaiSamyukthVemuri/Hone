import { describe, expect, it } from "vitest";
import { stubEmptyProviderStopHistory } from "@/tests/lib/sms/helpers/twilio-stop-read";
import { readFileSync } from "node:fs";
import type { SupabaseClient } from "@supabase/supabase-js";
import { smsSendVerdict, type SenderKeywordFacts, type SmsPermissionFacts } from "@/lib/sms/consent-ledger";
import { lookupPhoneWideSuppression } from "@/lib/sms/phone-suppression-lookup";
import { pagedSource } from "@/tests/lib/sms/helpers/postgrest-pages";
import { isStartKeyword, isStopKeyword } from "@/lib/sms/twilio";
const A = "+16045550100";
const B = "+16045550200";
const P = "+16475551234";
const T0 = "2026-12-01T10:00:00.000Z";
const T1 = "2026-12-01T10:00:01.000Z";
const STAMP = "2026-12-01T10:00:00.000Z";
const PURPOSE = "appointment_reminders" as const;
const facts = (keywords: SenderKeywordFacts[], over: Partial<SmsPermissionFacts> = {}): SmsPermissionFacts => ({
  phone: P,
  purposes: [PURPOSE],
  unwordedConsent: false,
  keywords,
  ...over,
});
const stop = (sender: string | null): SenderKeywordFacts => ({ sender, lastStopAt: T0, lastStartAt: null });
const started = (sender: string | null): SenderKeywordFacts => ({ sender, lastStopAt: T0, lastStartAt: T1 });
const verdict = (f: SmsPermissionFacts, sender: string | null, rowStopAt: string | null = null) =>
  smsSendVerdict(f, { purpose: PURPOSE, sender, rowStopAt });
describe("HON-93 STOP/START scope: the seven behaviours", () => {
  it("1. STOP to A blocks A's appointment texts, and START to A lifts only A", () => {
    expect(verdict(facts([stop(A)], { stampExplained: true }), A, STAMP)).toEqual({ ok: false, reason: "stopped" });
    expect(verdict(facts([started(A)], { stampExplained: true }), A, STAMP)).toEqual({ ok: true });
    const both = facts([started(A), stop(B)], { stampExplained: true });
    expect(verdict(both, A, STAMP)).toEqual({ ok: true });
    expect(verdict(both, B, STAMP)).toEqual({ ok: false, reason: "stopped" });
  });
  it("2. a STOP to A does not block B (owner decision, 11 Dec 2026: STOP is per number); a START to B lifts nothing on A", () => {
    expect(verdict(facts([stop(A)], { stampExplained: true }), B, STAMP)).toEqual({ ok: true });
    const startedB = facts([stop(A), { sender: B, lastStopAt: null, lastStartAt: T1 }], { stampExplained: true });
    expect(verdict(startedB, B, STAMP)).toEqual({ ok: true });
    expect(verdict(startedB, A, STAMP)).toEqual({ ok: false, reason: "stopped" });
  });
  it("3. a STOP with an unknown destination blocks every studio, and START does not lift it", () => {
    for (const sender of [A, B]) expect(verdict(facts([stop(null)], { stampExplained: true }), sender, STAMP)).toEqual({ ok: false, reason: "stopped" });
    const afterStart = facts([stop(null), { sender: A, lastStopAt: null, lastStartAt: T1 }, { sender: B, lastStopAt: null, lastStartAt: T1 }], {
      stampExplained: true,
    });
    for (const sender of [A, B]) expect(verdict(afterStart, sender, STAMP)).toEqual({ ok: false, reason: "stopped" });
  });
  describe("4. waitlist texts follow the per-number STOP (owner decision, 11 Dec 2026); Verify and the consent screens stay phone-wide", () => {
    stubEmptyProviderStopHistory();

    const admin = (keywords: unknown[], optedOutClient: boolean) => {
      const clients = pagedSource(() =>
        optedOutClient ? [{ id: "c-1", studio_id: "studio-b", phone: P, sms_opted_out_at: T0, sms_opt_out_source: "twilio_stop" }] : [],
      );
      const prospects = pagedSource(() => []);
      return {
        from: () => clients.query(),
        rpc(name: string, args?: Record<string, unknown>) {
          if (name === "sms_send_permission_facts") {
            return Promise.resolve({
              data: { phone: P, purposes: [], unworded_consent: false, stamp_explained: args?.p_row_stop_at === T0, keywords },
              error: null,
            });
          }
          return prospects.query();
        },
      } as unknown as SupabaseClient;
    };
    const ledgerStopA = [{ sender: A, last_stop_at: T0, last_start_at: null, stop_stands: true }];
    const waitlist = (a: SupabaseClient, sender: string) => lookupPhoneWideSuppression(a, P, { scope: "waitlist_send", sender });
    it("a STOP to A does not suppress a waitlist text from B's number, and does suppress one from A's", async () => {
      expect(await waitlist(admin(ledgerStopA, true), B)).toEqual({ ok: true, suppressed: false });
      expect(await waitlist(admin(ledgerStopA, true), A)).toEqual({ ok: true, suppressed: true });
    });
    it("both waitlist texts read with their own sender and the entry's own stamp", () => {
      for (const f of ["lib/waitlist/delivery/sms.ts", "lib/waitlist/delivery/join-ack-sms.ts"]) {
        const src = readFileSync(f, "utf8");
        expect(src).toContain('scope: "waitlist_send"');
        expect(src).toContain("sender: sender.senderE164");
        expect(src).toContain("entryStamp: claim.target.smsOptedOutAt");
      }
    });
    it("a START to A that lifted A's STOP restores waitlist texts from A, even over the row stamp A's STOP wrote", async () => {
      const lifted = [{ sender: A, last_stop_at: T0, last_start_at: T1, stop_stands: false }];
      expect(await waitlist(admin(lifted, true), A)).toEqual({ ok: true, suppressed: false });
    });
    it("no ledger STOP and no stamp: not suppressed", async () => {
      expect(await waitlist(admin([], false), B)).toEqual({ ok: true, suppressed: false });
    });
    it("Verify and the consent action keep the phone-wide read: any STOP ever suppresses them", async () => {
      const lifted = [{ sender: A, last_stop_at: T0, last_start_at: T1, stop_stands: false }];
      expect(await lookupPhoneWideSuppression(admin(lifted, false), P)).toEqual({ ok: true, suppressed: true });
      for (const f of ["lib/waitlist/mobile-verification-server.ts", "app/(app)/settings/waitlist/consent-actions.ts"]) {
        expect(readFileSync(f, "utf8")).not.toContain("waitlist_send");
      }
    });
  });
  it("5. START never creates consent", () => {
    const noConsent = facts([started(A)], { purposes: [], stampExplained: true });
    expect(verdict(noConsent, A, STAMP)).toEqual({ ok: false, reason: "no_consent_for_purpose" });
    expect(isStartKeyword("START")).toBe(true);
  });
  it("6. YES does not resume", () => {
    expect(isStartKeyword("YES")).toBe(false);
    expect(isStopKeyword("YES")).toBe(false);
    expect(isStartKeyword("Yes please")).toBe(false);
  });
  it("7. an unexplained stamp stands", () => {
    expect(verdict(facts([stop(B)], { stampExplained: false }), A, STAMP)).toEqual({ ok: false, reason: "stopped" });
    expect(verdict(facts([], { stampExplained: false }), A, STAMP)).toEqual({ ok: false, reason: "stopped" });
    expect(verdict(facts([started(B)], { stampExplained: false }), A, STAMP)).toEqual({ ok: false, reason: "stopped" });
    expect(verdict(facts([stop(B)]), A, STAMP)).toEqual({ ok: false, reason: "stopped" });
  });
});
