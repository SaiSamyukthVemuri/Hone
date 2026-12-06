import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { WaitlistEntryLift } from "@/lib/sms/waitlist-reconsent-store";

// HON-93 / 0428 (Privacy addendum D.3.5.5): the entry's OWN Twilio-STOP stamp on both waitlist send paths. A verified re-consent at this
// studio outranks it only when SQL names the entry among the stamps it clears; otherwise the text is skipped as opted_out, exactly as
// before. The phone-wide read is proved in tests/lib/sms/waitlist-reconsent-lift.test.ts; the SQL in tests/db/waitlist-sms-reconsent-0428.db.test.ts.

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
  resolveStudioSmsSender: () => Promise.resolve({ ok: true, senderE164: "+15550001111", messagingServiceSid: `MG${"7".repeat(32)}` }),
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

const admin = {} as SupabaseClient;
const notSuppressed = () => Promise.resolve({ ok: true as const, suppressed: false });
const STUDIO = "11111111-1111-4111-8111-111111111111";

async function both(lift: () => Promise<WaitlistEntryLift>) {
  const common = { admin, sleep: () => Promise.resolve(), phoneSuppression: notSuppressed, reconsentLift: lift };
  return [
    await sendWaitlistInvitationSms({
      ...common,
      studio: { id: STUDIO, name: "Synthetic Studio", timezone: "America/Vancouver" },
      invitationId: "inv-1",
      invitationUrl: "https://example.test/invitation/x",
    }),
    await sendWaitlistJoinAckSms({ ...common, studio: { id: STUDIO, name: "Synthetic Studio" }, entryId: "entry-1" }),
  ];
}

beforeEach(() => {
  sends.length = 0;
  settles.length = 0;
  stampedAt = "2026-11-01T00:00:00.000Z";
});

describe("the entry's own STOP stamp", () => {
  it("is outranked only when SQL names the entry among the stamps the re-consent clears: both texts go", async () => {
    const out = await both(async () => ({ ok: true, lifted: true, clearedRowIds: ["entry-1"], entryStampCleared: true }));
    expect(out.map((o) => o.state)).toEqual(["accepted", "accepted"]);
    expect(sends).toHaveLength(2);
  });

  it("not lifted, lifted without the entry, or a failed read: opted_out, nothing sent", async () => {
    for (const answer of [
      { ok: true, lifted: false, clearedRowIds: [], entryStampCleared: false },
      { ok: true, lifted: true, clearedRowIds: ["someone-else"], entryStampCleared: false },
      { ok: false, entryStampCleared: false },
    ] as WaitlistEntryLift[]) {
      sends.length = 0;
      expect((await both(async () => answer)).map((o) => ("reason" in o ? o.reason : o.state))).toEqual(["opted_out", "opted_out"]);
      expect(sends).toHaveLength(0);
    }
  });

  it("an unstamped entry never reads the lift", async () => {
    stampedAt = null;
    const lift = vi.fn(async (): Promise<WaitlistEntryLift> => ({ ok: false, entryStampCleared: false }));
    await both(lift);
    expect(lift).not.toHaveBeenCalled();
    expect(sends).toHaveLength(2);
  });
});
