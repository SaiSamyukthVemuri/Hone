import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { WaitlistTextChoice } from "@/lib/sms/waitlist-reconsent-store";
import type { PhoneSuppressionAnswer } from "@/lib/sms/phone-suppression-lookup";
const sends: Array<{ to: string }> = [];
const settles: Array<{ messageId: string; outcome: Record<string, unknown> }> = [];
let stampedAt: string | null = null;
vi.mock("@/lib/sms/twilio", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sms/twilio")>()),
  sendSmsSafely: (p: { to: string }) => {
    sends.push({ to: p.to });
    return Promise.resolve({ ok: true, messageSid: `SM${"ab".repeat(16)}` });
  },
}));
vi.mock("@/lib/sms/delivery-ledger", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/sms/delivery-ledger")>();
  const target = () => ({ phone: "+16045550199", smsConsentAt: "2026-09-01T00:00:00Z", smsOptedOutAt: stampedAt, mobileVerifiedAt: null });
  return {
    ...real,
    claimWaitlistInvitationSms: () =>
      Promise.resolve({ result: "claimed", messageId: "row-inv", target: { ...target(), expiresAt: "2026-10-09T17:00:00.000Z" } }),
    claimWaitlistJoinAckSms: () => Promise.resolve({ result: "claimed", messageId: "row-ack", target: target() }),
    settleSmsMessage: (_a: unknown, messageId: string, outcome: Record<string, unknown>) => {
      settles.push({ messageId, outcome });
      return Promise.resolve();
    },
    smsStatusCallbackUrl: () => null,
  };
});
vi.mock("@/lib/sms/studio-sender", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sms/studio-sender")>()),
  resolveStudioSmsSender: () => Promise.resolve({ ok: true, account: { owner: "legacy" }, senderE164: "+15550001111", messagingServiceSid: `MG${"7".repeat(32)}` }),
}));
vi.mock("@/lib/sms/studio-display-name", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sms/studio-display-name")>()),
  resolveStudioSmsName: () => Promise.resolve("Synthetic Studio"),
}));
vi.mock("@/lib/sms/consent-ledger-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sms/consent-ledger-store")>()),
  noteProviderOptOut: () => Promise.resolve(),
}));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: () => Promise.resolve() }));
import { sendWaitlistInvitationSms } from "@/lib/waitlist/delivery/sms";
import { sendWaitlistJoinAckSms } from "@/lib/waitlist/delivery/join-ack-sms";
const SENDER = "+15550001111";
let keywords: Array<Record<string, unknown>> = [];
const admin = {
  rpc: (fn: string, args: Record<string, unknown>) =>
    Promise.resolve(
      fn === "sms_send_permission_facts"
        ? { data: { phone: args.p_phone, purposes: [], unworded_consent: false, keywords }, error: null }
        : { data: null, error: { message: fn } },
    ),
} as unknown as SupabaseClient;
const STUDIO = "11111111-1111-4111-8111-111111111111";
const answer = (suppressed: boolean) => async (): Promise<PhoneSuppressionAnswer> => ({ ok: true, suppressed });
async function both(opts: { suppressed: boolean; choice?: WaitlistTextChoice; seen?: unknown[] }) {
  const common = {
    admin,
    sleep: () => Promise.resolve(),
    phoneSuppression: async (phone: string, sender?: string) => (opts.seen?.push(sender), answer(opts.suppressed)()),
    textChoice: async (): Promise<WaitlistTextChoice> => opts.choice ?? { ok: true, emailOnly: false },
  };
  return [
    await sendWaitlistInvitationSms({
      ...common,
      studio: { id: STUDIO, name: "Synthetic Studio", timezone: "America/Vancouver" },
      invitationId: "inv-1",
      invitationUrl: "https://example.test/invitation/x",
      nowMs: Date.parse("2026-10-08T19:00:00.000Z"),
    }),
    await sendWaitlistJoinAckSms({ ...common, studio: { id: STUDIO, name: "Synthetic Studio" }, entryId: "entry-1" }),
  ];
}
const outcomes = (out: Array<{ state: string; reason?: unknown }>) => out.map((o) => ("reason" in o ? o.reason : o.state));
beforeEach(() => {
  process.env.HONE_SMS_STUDIO_ALLOWLIST = STUDIO;
  sends.length = 0;
  settles.length = 0;
  stampedAt = "2026-11-01T00:00:00.000Z";
  keywords = [{ sender: SENDER, last_stop_at: stampedAt, last_start_at: "2026-11-02T00:00:00.000Z", stop_stands: false }];
});
describe("a STOP that still stands (the entry's own stamp is read inside the per-number lookup: tests/lib/sms/stop-scope-behaviours.test.ts)", () => {
  it("a recorded texts agreement with the STOP still standing: opted_out, nothing sent", async () => {
    stampedAt = null;
    expect(outcomes(await both({ suppressed: true }))).toEqual(["opted_out", "opted_out"]);
    expect(sends).toHaveLength(0);
  });
});
describe("email only (owner decision, 7 Dec)", () => {
  it("an entry whose latest choice is email only gets no text; the invitation goes by email", async () => {
    stampedAt = null;
    expect(outcomes(await both({ suppressed: false, choice: { ok: true, emailOnly: true } }))).toEqual(["no_consent", "no_consent"]);
    expect(sends).toHaveLength(0);
    expect(settles.map((s) => s.outcome)).toEqual([
      { outcome: "skipped", skipReason: "no_consent" },
      { outcome: "skipped", skipReason: "no_consent" },
    ]);
  });
  it("an unreadable choice fails closed", async () => {
    stampedAt = null;
    expect(outcomes(await both({ suppressed: false, choice: { ok: false } }))).toEqual(["suppression_check_failed", "suppression_check_failed"]);
    expect(sends).toHaveLength(0);
  });
  it("texts chosen (or never chosen): texts go", async () => {
    stampedAt = null;
    expect(outcomes(await both({ suppressed: false }))).toEqual(["accepted", "accepted"]);
  });
  it("the invitation email does not depend on the text choice", async () => {
    const { readFileSync } = await import("node:fs");
    const adapter = readFileSync("lib/waitlist/invite-to-book-adapter.ts", "utf8");
    const deliver = adapter.slice(adapter.indexOf("export async function deliverInvitation"), adapter.indexOf("async function deliverInvitationSms"));
    expect(deliver).toContain("sendWaitlistInvitationEmail(");
    expect(deliver).not.toMatch(/emailOnly|textChoice|sms_consent/);
  });
});
