import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

// HON-93: the one-studio pilot gate, proved on the REAL module at every call site that can reach the shared sender. The other unit
// files run with the gate open (tests/setup/sms-studio-allowlist-open.ts); this file un-mocks it.
vi.unmock("@/lib/sms/studio-allowlist");

const sends: Array<{ to: string }> = [];
const settles: Array<{ messageId: string; outcome: Record<string, unknown> }> = [];

vi.mock("@/lib/sms/twilio", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/sms/twilio")>();
  return {
    ...real,
    sendSmsSafely: (p: { to: string }) => {
      sends.push({ to: p.to });
      return Promise.resolve({ ok: true, messageSid: `SM${"ab".repeat(16)}` });
    },
  };
});
vi.mock("@/lib/sms/delivery-ledger", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/sms/delivery-ledger")>();
  const target = {
    phone: "+16045550199",
    smsConsentAt: "2026-09-01T00:00:00Z",
    smsOptedOutAt: null,
    mobileVerifiedAt: "2026-09-01T00:05:00Z",
  };
  return {
    ...real,
    claimWaitlistInvitationSms: () =>
      Promise.resolve({ result: "claimed", messageId: "row-inv", target: { ...target, expiresAt: "2026-10-09T17:00:00.000Z" } }),
    claimWaitlistJoinAckSms: () => Promise.resolve({ result: "claimed", messageId: "row-ack", target }),
    settleSmsMessage: (_a: unknown, messageId: string, outcome: Record<string, unknown>) => {
      settles.push({ messageId, outcome });
      return Promise.resolve();
    },
    smsStatusCallbackUrl: () => null,
  };
});
vi.mock("@/lib/sms/consent-ledger-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sms/consent-ledger-store")>()),
  noteProviderOptOut: () => Promise.resolve(),
}));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: () => Promise.resolve() }));
// 0423: an allowlisted studio still texts only from its own approved sender; this suite is about the allowlist, so it has one.
vi.mock("@/lib/sms/studio-sender", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sms/studio-sender")>()),
  resolveStudioSmsSender: () => Promise.resolve({ ok: true, senderE164: "+15550001111", messagingServiceSid: `MG${"7".repeat(32)}` }),
}));

import {
  SMS_STUDIO_ALLOWLIST_ENV,
  STUDIO_NOT_ALLOWLISTED,
  parseSmsStudioAllowlist,
  studioMaySendSms,
} from "@/lib/sms/studio-allowlist";
import { SMS_SKIP_REASONS } from "@/lib/sms/delivery-ledger";
import { passesConsentGate, type ConsentGateInput } from "@/lib/sms/consent-gate";
import { sendWaitlistInvitationSms } from "@/lib/waitlist/delivery/sms";
import { sendWaitlistJoinAckSms } from "@/lib/waitlist/delivery/join-ack-sms";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const admin = {} as SupabaseClient;
const notSuppressed = () => Promise.resolve({ ok: true as const, suppressed: false });

const saved = process.env[SMS_STUDIO_ALLOWLIST_ENV];
beforeEach(() => {
  sends.length = 0;
  settles.length = 0;
  delete process.env[SMS_STUDIO_ALLOWLIST_ENV];
});
afterEach(() => {
  if (saved === undefined) delete process.env[SMS_STUDIO_ALLOWLIST_ENV];
  else process.env[SMS_STUDIO_ALLOWLIST_ENV] = saved;
});

function gate(studioId: string) {
  const input: ConsentGateInput = {
    studio: { id: studioId, send_confirmation_sms: true, send_24h_sms_reminders: true, send_2h_sms_reminders: true },
    client: { phone: "+16045550199", sms_consent_at: "2026-09-01T00:00:00Z", sms_opted_out_at: null },
    smsType: "confirmation",
  };
  return {
    confirmation: passesConsentGate(input),
    reminder24h: passesConsentGate({ ...input, smsType: "reminder_24h" }),
    reminder2h: passesConsentGate({ ...input, smsType: "reminder_2h" }),
  };
}

async function waitlist(studioId: string) {
  const invitation = await sendWaitlistInvitationSms({
    admin,
    studio: { id: studioId, name: "Synthetic Studio", timezone: "America/Vancouver" },
    invitationId: "inv-1",
    invitationUrl: "https://example.test/invitation/x",
    sleep: () => Promise.resolve(),
    phoneSuppression: notSuppressed,
  });
  const joinAck = await sendWaitlistJoinAckSms({
    admin,
    studio: { id: studioId, name: "Synthetic Studio" },
    entryId: "entry-1",
    sleep: () => Promise.resolve(),
    phoneSuppression: notSuppressed,
  });
  return { invitation, joinAck };
}

describe("parseSmsStudioAllowlist: strict, fail closed", () => {
  it("unset or blank is unset; a UUID list parses; any bad entry makes the whole value malformed", () => {
    expect(parseSmsStudioAllowlist(undefined)).toEqual({ ok: false, reason: "unset" });
    expect(parseSmsStudioAllowlist("  ")).toEqual({ ok: false, reason: "unset" });
    const ok = parseSmsStudioAllowlist(` ${A.toUpperCase()} , ${B}`);
    expect(ok.ok && [...ok.studioIds].sort()).toEqual([A, B]);
    for (const bad of ["*", "all", `${A},`, `${A},,${B}`, `${A};${B}`, "studio-1", `${A} ${B}`, `{${A}}`]) {
      expect(parseSmsStudioAllowlist(bad), bad).toEqual({ ok: false, reason: "malformed" });
    }
  });
  it("studioMaySendSms is false for anything but a listed string id", () => {
    const env = { [SMS_STUDIO_ALLOWLIST_ENV]: A };
    expect(studioMaySendSms(A, env)).toBe(true);
    expect(studioMaySendSms(A.toUpperCase(), env)).toBe(true);
    for (const id of [B, "", null, undefined, 7]) expect(studioMaySendSms(id, env), String(id)).toBe(false);
    expect(studioMaySendSms(A, {})).toBe(false);
  });
  it("the skip reason is in the ledger's closed vocabulary", () => {
    expect(SMS_SKIP_REASONS).toContain(STUDIO_NOT_ALLOWLISTED);
  });
});

describe("unset: nothing sends", () => {
  it("appointment confirmations and both reminders are refused by the gate", () => {
    for (const r of Object.values(gate(A))) expect(r).toEqual({ ok: false, reason: STUDIO_NOT_ALLOWLISTED });
  });
  it("waitlist invitation and join texts are settled as skipped and never reach the provider", async () => {
    const r = await waitlist(A);
    expect(r.invitation).toEqual({ state: "skipped", reason: STUDIO_NOT_ALLOWLISTED });
    expect(r.joinAck).toEqual({ state: "skipped", reason: STUDIO_NOT_ALLOWLISTED });
    expect(sends).toEqual([]);
    expect(settles.map((s) => s.outcome)).toEqual([
      { outcome: "skipped", skipReason: STUDIO_NOT_ALLOWLISTED },
      { outcome: "skipped", skipReason: STUDIO_NOT_ALLOWLISTED },
    ]);
  });
});

describe("studio A allowlisted: A sends, B does not", () => {
  beforeEach(() => {
    process.env[SMS_STUDIO_ALLOWLIST_ENV] = A;
  });
  it("appointment texts", () => {
    for (const r of Object.values(gate(A))) expect(r).toEqual({ ok: true, normalizedPhone: "+16045550199" });
    for (const r of Object.values(gate(B))) expect(r).toEqual({ ok: false, reason: STUDIO_NOT_ALLOWLISTED });
  });
  it("waitlist texts", async () => {
    const a = await waitlist(A);
    expect(a.invitation.state).toBe("accepted");
    expect(a.joinAck.state).toBe("accepted");
    expect(sends).toHaveLength(2);
    sends.length = 0;
    const b = await waitlist(B);
    expect(b.invitation).toEqual({ state: "skipped", reason: STUDIO_NOT_ALLOWLISTED });
    expect(b.joinAck).toEqual({ state: "skipped", reason: STUDIO_NOT_ALLOWLISTED });
    expect(sends).toEqual([]);
  });
});

describe("a malformed value: nothing sends", () => {
  for (const bad of [`${A},`, "*", `${A};${B}`]) {
    it(JSON.stringify(bad), async () => {
      process.env[SMS_STUDIO_ALLOWLIST_ENV] = bad;
      for (const r of Object.values(gate(A))) expect(r).toEqual({ ok: false, reason: STUDIO_NOT_ALLOWLISTED });
      const w = await waitlist(A);
      expect(w.invitation).toEqual({ state: "skipped", reason: STUDIO_NOT_ALLOWLISTED });
      expect(w.joinAck).toEqual({ state: "skipped", reason: STUDIO_NOT_ALLOWLISTED });
      expect(sends).toEqual([]);
    });
  }
});
