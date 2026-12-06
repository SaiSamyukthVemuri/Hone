import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  sendWaitlistInvitationEmail,
  sendWaitlistRecipientProofEmail,
} from "@/lib/waitlist/delivery/send";
import {
  classifyDelivery,
  challengeMailability,
  invitationExpiryLabel,
  invitationIsLive,
  invitationSendWindow,
  PROVIDER_KEY_BOUND_TO_OTHER_BYTES,
  terminalRefusal,
  retryableRefusal,
  recoveryForKind,
  terminalScopeForKind,
  type DeliveryKind,
  type SendOutcomeShape,
  PROVIDER_IDEMPOTENCY_RETENTION_HOURS,
  PROOF_SEND_MAX_DELAY_AFTER_MINT_SECONDS,
  proofWindowMinutes,
  PROOF_CHALLENGE_TTL_TARGET_MINUTES,
  MUTATION_CAPABILITY_TTL_CEILING_MINUTES,
  PROOF_REQUEST_LIMITS,
} from "@/lib/waitlist/delivery/policy";
import {
  LOCAL_REFUSAL_CODES,
  PROVIDER_REFUSAL_CODES,
  isLocalRefusalCode,
  localRefusal,
  normalizeProviderRefusalCode,
} from "@/lib/email/send-refusals";
import type {
  IdempotentEmailTransport,
  ProviderPayload,
  WaitlistSendOutcome,
} from "@/lib/email/new-client-waitlist-send";
const SUBJECT_REF = / · Ref [2-9A-HJKMNP-Z]{6}$/;
function withoutRef(subject: string): string {
  expect(subject).toMatch(SUBJECT_REF);
  return subject.replace(SUBJECT_REF, "");
}
type SendResult = Awaited<ReturnType<IdempotentEmailTransport["emails"]["send"]>>;
type Recorded = { payload: ProviderPayload; idempotencyKey?: string };
function recordingTransport(
  result: SendResult,
): { transport: IdempotentEmailTransport; calls: Recorded[] } {
  const calls: Recorded[] = [];
  return {
    calls,
    transport: {
      emails: {
        send: async (payload, options) => {
          calls.push({ payload, idempotencyKey: options?.idempotencyKey });
          return result;
        },
      },
    },
  };
}
const ACCEPTED = { data: { id: "msg_123" }, error: null };
const REJECTED = { data: null, error: { name: "validation_error" } };
const CONCURRENT = { data: null, error: { name: "concurrent_idempotent_requests" } };
const STUDIO = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Willow Electrolysis",
  postcare_contact_email: "hello@willow.test",
  owner_email: "owner@willow.test",
};
const INVITATION_ID = "22222222-2222-4222-8222-222222222222";
const CHALLENGE_ID = "33333333-3333-4333-8333-333333333333";
const RECIPIENT = "prospect@example.test";
const URL = "https://hone.care/waitlist/invitation/RAWTOKEN";
const INV_ISSUED = new Date("2026-09-07T12:00:00.000Z");
const INV_EXPIRES = new Date(INV_ISSUED.getTime() + 72 * 3_600_000);
const INV_NOW = new Date(INV_ISSUED.getTime() + 60_000);
const afterIssue = (ms: number) => new Date(INV_ISSUED.getTime() + ms);
const INVITATION = {
  studio: STUDIO,
  invitationId: INVITATION_ID,
  recipientEmail: RECIPIENT,
  invitationUrl: URL,
  issuedAt: INV_ISSUED,
  expiresAt: INV_EXPIRES,
  now: INV_NOW,
};
const PROOF = {
  studio: STUDIO,
  invitationId: INVITATION_ID,
  challengeId: CHALLENGE_ID,
  recipientEmail: RECIPIENT,
  code: "H4K2QF7P",
  issuedAt: INV_ISSUED,
  expiresAt: afterIssue(20 * 60_000),
  action: "book" as const,
  now: INV_ISSUED,
};
async function sendInvitation(
  overrides: Partial<Parameters<typeof sendWaitlistInvitationEmail>[0]> = {},
  result: SendResult = ACCEPTED,
) {
  const { transport, calls } = recordingTransport(result);
  const out = await sendWaitlistInvitationEmail({ ...INVITATION, transport, ...overrides });
  return { out, calls };
}
async function sendProof(
  overrides: Partial<Parameters<typeof sendWaitlistRecipientProofEmail>[0]> = {},
  result: SendResult = ACCEPTED,
) {
  const { transport, calls } = recordingTransport(result);
  const out = await sendWaitlistRecipientProofEmail({ ...PROOF, transport, ...overrides });
  return { out, calls };
}
const NON_DELIVERED: SendOutcomeShape[] = [
  { status: "ambiguous", reason: "timeout" },
  { status: "ambiguous", reason: "concurrent" },
  { status: "ambiguous", reason: "no_message_id" },
  { status: "rejected", code: "validation_error" },
  { status: "rejected", code: PROVIDER_KEY_BOUND_TO_OTHER_BYTES },
  { status: "rejected", code: null },
];
describe("invitation delivery", () => {
  it("sends as the HONE PLATFORM identity, with no studio-derived header", async () => {
    const { calls } = await sendInvitation();
    expect(calls).toHaveLength(1);
    expect(calls[0].payload.from).toBe("Hone <hello@hone.care>");
    expect(calls[0].payload.replyTo).toBeUndefined();
    expect(calls[0].payload.to).toBe(RECIPIENT);
  });
  it("P1: the SUBJECT the provider receives names the studio, before any click", async () => {
    const { calls } = await sendInvitation();
    expect(withoutRef(calls[0].payload.subject)).toBe(
      "Your invitation to book a consultation with Willow Electrolysis",
    );
    for (const body of [calls[0].payload.text, calls[0].payload.html]) {
      expect(body).toContain("Willow Electrolysis has invited you to book.");
      expect(body.indexOf("Willow Electrolysis")).toBeLessThan(body.indexOf(URL));
    }
    expect(calls[0].payload.text).not.toContain("which studio is offering");
  });
  it("P1: a studio with no name still sends, on the unidentified copy", async () => {
    const { calls } = await sendInvitation({ studio: { ...STUDIO, name: null } });
    expect(withoutRef(calls[0].payload.subject)).toBe("Your invitation to book");
    expect(calls[0].payload.text).not.toMatch(/consultation with\s*$/m);
    expect(calls[0].payload.text).not.toContain("available at .");
  });
  it("carries no Reply-To at all in V1", async () => {
    const { calls } = await sendInvitation({
      studio: { ...STUDIO, postcare_contact_email: "front:desk@willow.test" },
    });
    expect(calls[0].payload.replyTo).toBeUndefined();
  });
  it("scopes the idempotency key to the INVITATION, not just the payload", async () => {
    const a = await sendInvitation();
    const b = await sendInvitation({ invitationId: "44444444-4444-4444-8444-444444444444" });
    expect(a.calls[0].idempotencyKey).toBeTruthy();
    expect(a.calls[0].idempotencyKey).not.toBe(b.calls[0].idempotencyKey);
    expect(a.calls[0].idempotencyKey).toContain(INVITATION_ID);
    expect(a.calls[0].idempotencyKey).toContain(STUDIO.id);
  });
  it("never mutates lifecycle, whatever the provider says", async () => {
    const { out } = await sendInvitation({}, { data: null, error: { name: "invalid_to_address" } });
    expect(out.disposition.mayMutateLifecycle).toBe(false);
    expect(out.disposition.delivered).toBe("no");
  });
});
describe("recipient proof delivery", () => {
  it("scopes the idempotency key to the CHALLENGE", async () => {
    const a = await sendProof();
    const b = await sendProof({ challengeId: "55555555-5555-4555-8555-555555555555" });
    expect(a.calls[0].idempotencyKey).not.toBe(b.calls[0].idempotencyKey);
    expect(a.calls[0].idempotencyKey).toContain(CHALLENGE_ID);
  });
  it("renders the window derived from the stored expiry, not a constant", async () => {
    const { calls } = await sendProof({ expiresAt: afterIssue(7 * 60_000) });
    expect(calls[0].payload.text).toContain("expires in 7 minutes");
    expect(calls[0].payload.text).not.toContain("20 minutes");
  });
  it("REFUSES a challenge window longer than Delivery asked for, and spends only the challenge", async () => {
    const { out, calls } = await sendProof({ expiresAt: afterIssue(21 * 60_000) });
    expect(calls).toHaveLength(0);
    expect(out.disposition.delivered).toBe("no");
    expect(out.disposition.reason).toBe(
      "rejected_challenge_minted_window_exceeds_request",
    );
    expect(out.disposition.terminalScope).toBe("challenge");
    expect(out.disposition.recovery).toBe("mint_new_challenge");
  });
  it("REFUSES to send a proof that has already elapsed", async () => {
    const { out, calls } = await sendProof({ now: afterIssue(21 * 60_000) });
    expect(calls).toHaveLength(0);
    expect(out.disposition.reason).toBe("rejected_challenge_already_elapsed");
  });
  it("an EXPIRED challenge is the same shape — challenge, never invitation", async () => {
    const { out } = await sendProof({ expiresAt: afterIssue(-1) });
    expect(out.disposition.terminalScope).toBe("challenge");
    expect(out.disposition.recovery).toBe("mint_new_challenge");
  });
  it("never puts the invitation URL beside the code", async () => {
    const { calls } = await sendProof();
    expect(calls[0].payload.text).not.toContain(URL);
    expect(calls[0].payload.html).not.toContain(URL);
    expect(calls[0].payload.subject).not.toContain("H4K2QF7P");
  });
});
describe("provider failure classification", () => {
  it("an AMBIGUOUS outcome finishes NOTHING and authorizes nothing, whichever kind it is", () => {
    for (const kind of ["invitation", "recipient_proof"] as const) {
      for (const reason of ["timeout", "concurrent", "no_message_id"] as const) {
        const d = classifyDelivery({ status: "ambiguous", reason }, kind);
        expect(d.terminalScope, `${kind}/${reason}`).toBe("none");
        expect(d.delivered).toBe("unknown");
        expect(d.recovery).toBe(
          kind === "invitation" ? "reissue_invitation" : "mint_new_challenge",
        );
        expect(d.mayInvalidateChallenge).toBe(false);
        expect(d.sameEventRetryAllowed).toBe(false);
        expect(d.mayMutateLifecycle).toBe(false);
      }
    }
  });
  it("a definite PROOF refusal may invalidate the challenge", () => {
    const d = classifyDelivery({ status: "rejected", code: "validation_error" }, "recipient_proof");
    expect(d.delivered).toBe("no");
    expect(d.mayInvalidateChallenge).toBe(true);
    expect(d.mayMutateLifecycle).toBe(false);
  });
  it("acceptance still may not mutate lifecycle", () => {
    const d = classifyDelivery({ status: "accepted", messageId: "msg_1" }, "invitation");
    expect(d.delivered).toBe("yes");
    expect(d.mayMutateLifecycle).toBe(false);
  });
});
describe("the CHALLENGE window and the CAPABILITY ceiling are different things", () => {
  it("Delivery REQUESTS a 20-minute challenge — a product target, not a law", () => {
    expect(PROOF_CHALLENGE_TTL_TARGET_MINUTES).toBe(20);
  });
  it("the 30-minute figure belongs to the mutation CAPABILITY, and is never enforced here", () => {
    expect(MUTATION_CAPABILITY_TTL_CEILING_MINUTES).toBe(30);
    expect(MUTATION_CAPABILITY_TTL_CEILING_MINUTES).toBeGreaterThan(
      PROOF_CHALLENGE_TTL_TARGET_MINUTES,
    );
  });
  const MIN = 60_000;
  const TARGET = PROOF_CHALLENGE_TTL_TARGET_MINUTES * MIN;
  const STALE = (PROOF_SEND_MAX_DELAY_AFTER_MINT_SECONDS + 1) * 1_000;
  it.each([
    ["the requested window exactly", TARGET, 0, { mailable: true }],
    ["a millisecond beyond the requested window", TARGET + 1, 0, { mailable: false }],
    ["an empty window", 0, 0, { mailable: false }],
    ["a negative window", -1, 0, { mailable: false }],
    ["the capability ceiling as a window", MUTATION_CAPABILITY_TTL_CEILING_MINUTES * MIN, 0, { mailable: false }],
    ["a 25-minute window", 25 * MIN, 0, { mailable: false }],
    ["P2-A: an overlong MINTED duration, never the time left at send", 30 * MIN, 10 * MIN, { mailable: false, reason: "minted_window_exceeds_request" }],
    ["P2-A: an elapsed challenge, SEPARATELY from an overlong one", 20 * MIN, 21 * MIN, { mailable: false, reason: "already_elapsed" }],
    ["P2-A: a stale send, so the copy cannot claim a false window", 20 * MIN, STALE, { mailable: false, reason: "stale_since_mint" }],
    ["a punctual send", 20 * MIN, 5_000, { mailable: true }],
  ] as const)("challengeMailability: %s", (_label, expiresMs, nowMs, verdict) => {
    expect(challengeMailability(INV_ISSUED, afterIssue(expiresMs), afterIssue(nowMs))).toMatchObject(verdict);
  });
  it("the invitation retains an absolute, explicitly labelled UTC fallback", () => {
    const exp = new Date("2026-09-10T17:00:00.000Z");
    const label = invitationExpiryLabel(exp);
    expect(label).toContain("September 10, 2026");
    expect(label).toContain("UTC");
    expect(label).not.toMatch(/\bdays?\b/);
    expect(invitationExpiryLabel(exp)).toBe(label);
  });
  it("rounds the advertised window DOWN", () => {
    expect(proofWindowMinutes(INV_ISSUED, afterIssue(119_000))).toBe(1);
    expect(proofWindowMinutes(INV_ISSUED, afterIssue(-1))).toBe(0);
  });
});
describe("the rate-limit policy has ONE source", () => {
  const LIMITER_SRC = readFileSync(
    join(process.cwd(), "lib/rate-limit/public.ts"),
    "utf8",
  );
  it("the limiter imports the shared policy", () => {
    expect(LIMITER_SRC).toContain("@/lib/waitlist/delivery/policy");
    expect(LIMITER_SRC).toContain("PROOF_REQUEST_LIMITS");
  });
  it("the limiter declares no competing copy", () => {
    expect(LIMITER_SRC).not.toMatch(/const\s+WAITLIST_PROOF_LIMITS\s*=/);
    expect(LIMITER_SRC).not.toMatch(/const\s+PROOF_REQUEST_LIMITS\s*=/);
  });
  it("the policy numbers are the ones the limiter will use", () => {
    expect(PROOF_REQUEST_LIMITS.invitation).toEqual({ limit: 3, window: "15 m" });
    expect(PROOF_REQUEST_LIMITS.ip).toEqual({ limit: 10, window: "1 h" });
    expect(LIMITER_SRC).toContain("PROOF_REQUEST_LIMITS[dimension]");
  });
});
describe("P2-B: one invitation event, one idempotency key", () => {
  it("same invitation sent later => same key, same payload, and a still-true expiry", async () => {
    const a = await sendInvitation();
    const b = await sendInvitation();
    expect(a.calls[0].idempotencyKey).toBe(b.calls[0].idempotencyKey);
    expect(a.calls[0].payload).toEqual(b.calls[0].payload);
    expect(a.calls[0].payload.subject).toContain("Willow Electrolysis");
    expect(a.calls[0].payload.text).toContain("This invitation expires ");
    expect(a.calls[0].payload.text).not.toMatch(/expires in \d+ (day|hour)/);
    expect(a.calls[0].payload.text).toContain("September 10, 2026");
  });
  it("the key carries NO payload digest, and its only tenant-derived value is the studio id", async () => {
    const { calls } = await sendInvitation();
    const key = calls[0].idempotencyKey ?? "";
    expect(key).toContain(STUDIO.id);
    expect(key).toContain(INVITATION_ID);
    expect(key).not.toMatch(/\/[0-9a-f]{64}$/);
    expect(key).not.toContain("RAWTOKEN");
    expect(key).not.toContain("Willow");
  });
  it("an ambiguous result retries ONCE, stays ambiguous, and never authorizes retrying this event", async () => {
    const { out, calls } = await sendInvitation({}, CONCURRENT);
    expect(calls).toHaveLength(2);
    expect(out.disposition.delivered).toBe("unknown");
    expect(out.disposition.mayInvalidateChallenge).toBe(false);
    expect(out.disposition.mayMutateLifecycle).toBe(false);
    expect(out.disposition.sameEventRetryAllowed).toBe(false);
    expect(out.disposition.recovery).toBe("reissue_invitation");
  });
});
describe("STABLE PAYLOAD: what the event-only key actually requires", () => {
  it("THE KEY DOES NOT MOVE WHEN THE STUDIO IS RENAMED — only the body does", async () => {
    const before = await sendInvitation({ studio: { ...STUDIO, name: "Willow Electrolysis" } });
    const after = await sendInvitation({
      studio: {
        ...STUDIO,
        name: "Willow Electrolysis & Skin",
        postcare_contact_email: "care@willow-skin.test",
        owner_email: "newowner@willow-skin.test",
      },
    });
    expect(after.calls[0].idempotencyKey).toBe(before.calls[0].idempotencyKey);
    expect(after.calls[0].payload.from).toBe(before.calls[0].payload.from);
    expect(after.calls[0].payload.replyTo).toBeUndefined();
    expect(before.calls[0].payload.replyTo).toBeUndefined();
    expect(after.calls[0].payload.subject).not.toBe(before.calls[0].payload.subject);
    expect(after.calls[0].payload.subject).toContain("Willow Electrolysis & Skin");
  });
  it("the invitation renders the server-resolved studio timezone", async () => {
    const a = await sendInvitation({ studio: { ...STUDIO, timezone: "America/Toronto" } });
    const b = await sendInvitation({ studio: { ...STUDIO, timezone: "Asia/Tokyo" } });
    for (const body of [a.calls[0].payload.text, a.calls[0].payload.html]) {
      expect(body).toContain("America/Toronto");
      expect(body).toContain("8:00 AM EDT");
    }
    for (const body of [b.calls[0].payload.text, b.calls[0].payload.html]) {
      expect(body).toContain("Asia/Tokyo");
      expect(body).toContain("9:00 PM");
    }
    expect(a.calls[0].idempotencyKey).toBe(b.calls[0].idempotencyKey);
  });
});
describe("NEVER send an already-expired invitation", () => {
  const SHORT_EXPIRES = afterIssue(3_600_000);
  const at = (ms: number) => new Date(SHORT_EXPIRES.getTime() + ms);
  const attemptAt = (now: Date) => sendInvitation({ expiresAt: SHORT_EXPIRES, now });
  it("invitationIsLive: future => true, exactly now => false, past => false", () => {
    expect(invitationIsLive(SHORT_EXPIRES, at(-1))).toBe(true);
    expect(invitationIsLive(SHORT_EXPIRES, at(0))).toBe(false);
    expect(invitationIsLive(SHORT_EXPIRES, at(1))).toBe(false);
  });
  it("BOUNDARY future => eligible, and the send goes out", async () => {
    const { out, calls } = await attemptAt(at(-1));
    expect(calls).toHaveLength(1);
    expect(out.disposition.delivered).toBe("yes");
    expect(out.disposition.terminalScope).toBe("none");
  });
  it.each([0, 1])("BOUNDARY expiry + %d ms => TERMINAL refusal, no resend, zero provider calls", async (ms) => {
    const { out, calls } = await attemptAt(at(ms));
    expect(calls).toHaveLength(0);
    expect(out.disposition.delivered).toBe("no");
    expect(out.disposition.reason).toBe("rejected_invitation_expired");
    expect(out.disposition.terminalScope).toBe("invitation");
    expect(out.disposition.recovery).toBe("reissue_invitation");
    expect(out.disposition.sameEventRetryAllowed).toBe(false);
    expect(out.disposition.mayMutateLifecycle).toBe(false);
  });
  it("a PROVIDER refusal spends the subject too — the token is gone either way", () => {
    const d = classifyDelivery({ status: "rejected", code: "validation_error" }, "invitation");
    expect(d.terminalScope).toBe("invitation");
    expect(d.recovery).toBe("reissue_invitation");
    expect(d.sameEventRetryAllowed).toBe(false);
  });
});
describe("P2: no send outside the provider's idempotency retention", () => {
  it("refuses a retry the key can no longer deduplicate", async () => {
    const { out, calls } = await sendInvitation({
      now: afterIssue((PROVIDER_IDEMPOTENCY_RETENTION_HOURS + 1) * 3_600_000),
    });
    expect(calls).toHaveLength(0);
    expect(out.disposition.delivered).toBe("no");
    expect(out.disposition.reason).toBe("rejected_outside_provider_idempotency_window");
    expect(out.disposition.terminalScope).toBe("invitation");
    expect(out.disposition.sameEventRetryAllowed).toBe(false);
    expect(out.disposition.mayMutateLifecycle).toBe(false);
  });
  it("accepts the retention boundary exactly, and refuses a millisecond past it", () => {
    const w = PROVIDER_IDEMPOTENCY_RETENTION_HOURS * 3_600_000;
    expect(invitationSendWindow(INV_ISSUED, afterIssue(w))).toEqual({ eligible: true });
    expect(invitationSendWindow(INV_ISSUED, afterIssue(w + 1))).toEqual({
      eligible: false,
      disposition: "terminal",
      reason: "outside_provider_idempotency_window",
    });
  });
});
describe("CLOCK DISAGREEMENT is retryable, not terminal", () => {
  it.each([0, 1, 60_000])("issuedAt %d ms before now => eligible", (ms) => {
    expect(invitationSendWindow(INV_ISSUED, afterIssue(ms))).toEqual({ eligible: true });
  });
  it("issuedAt slightly AFTER now => retryable, never terminal", () => {
    for (const skew of [1, 250, 5_000]) {
      expect(invitationSendWindow(INV_ISSUED, afterIssue(-skew))).toEqual({
        eligible: false,
        disposition: "retryable",
        reason: "clock_disagreement",
      });
    }
  });
  it("a future-issued invitation performs ZERO provider calls and is not terminal", async () => {
    const { out, calls } = await sendInvitation({
      issuedAt: afterIssue(1), // DB clock one millisecond ahead
      expiresAt: afterIssue(3_600_000), // still live
      now: INV_ISSUED,
    });
    expect(calls).toHaveLength(0);
    expect(out.disposition.reason).toBe("rejected_clock_disagreement");
    expect(out.disposition.terminalScope).toBe("none");
    expect(out.disposition.recovery).toBe("retry_same_event_after_clock_catchup");
    expect(out.disposition.sameEventRetryAllowed).toBe(true);
    expect(out.disposition.mayInvalidateChallenge).toBe(false);
    expect(out.disposition.mayMutateLifecycle).toBe(false);
  });
  it("an EXPIRED invitation stays terminal even when the clock disagrees", async () => {
    const { out, calls } = await sendInvitation({
      issuedAt: afterIssue(1), // future-issued AND expired
      expiresAt: afterIssue(-1),
      now: INV_ISSUED,
    });
    expect(calls).toHaveLength(0);
    expect(out.disposition.reason).toBe("rejected_invitation_expired");
    expect(out.disposition.terminalScope).toBe("invitation");
    expect(out.disposition.sameEventRetryAllowed).toBe(false);
  });
});
describe("ONE INVITATION ID = ONE DELIVERY EVENT", () => {
  it("NO outcome that reached the provider authorizes a same-event retry", () => {
    for (const o of [{ status: "accepted", messageId: "m" } as const, ...NON_DELIVERED]) {
      expect(classifyDelivery(o, "invitation").sameEventRetryAllowed, JSON.stringify(o)).toBe(false);
    }
    expect(terminalRefusal("x", "invitation").sameEventRetryAllowed).toBe(false);
    expect(retryableRefusal("y").sameEventRetryAllowed).toBe(true);
    expect(retryableRefusal("y").terminalScope).toBe("none");
  });
  it("CONTROL C: a reissue is a NEW event — new id yields a new key and new bytes", async () => {
    const first = await sendInvitation({
      invitationUrl: "https://hone.care/waitlist/invitation/TOKEN-ONE",
    });
    const second = await sendInvitation({
      invitationId: "77777777-7777-4777-8777-777777777777",
      invitationUrl: "https://hone.care/waitlist/invitation/TOKEN-TWO",
    });
    expect(second.calls[0].idempotencyKey).not.toBe(first.calls[0].idempotencyKey);
    expect(second.calls[0].payload.text).not.toBe(first.calls[0].payload.text);
    expect(first.calls[0].payload.text).toContain("TOKEN-ONE");
    expect(second.calls[0].payload.text).toContain("TOKEN-TWO");
  });
  it("a key already bound to other bytes asks for a REISSUE, not a retry", () => {
    const d = classifyDelivery({
      status: "rejected",
      code: PROVIDER_KEY_BOUND_TO_OTHER_BYTES,
    }, "invitation");
    expect(d.sameEventRetryAllowed).toBe(false);
    expect(d.recovery).toBe("reissue_invitation");
    expect(d.delivered).toBe("no");
    expect(d.terminalScope).toBe("invitation");
  });
});
describe("CONTROL A: the one retry INSIDE a single invocation is byte-identical", () => {
  it("an ambiguous first attempt retries with the same key and the same bytes", async () => {
    const studio = { ...STUDIO, timezone: "America/Toronto" };
    const attempts: { payload: ProviderPayload; key?: string }[] = [];
    const transport: IdempotentEmailTransport = {
      emails: {
        send: async (payload, options) => {
          attempts.push({ payload, key: options?.idempotencyKey });
          studio.timezone = "Asia/Tokyo";
          return attempts.length === 1 ? CONCURRENT : ACCEPTED;
        },
      },
    };
    const out = await sendWaitlistInvitationEmail({ ...INVITATION, studio, transport });
    expect(attempts).toHaveLength(2);
    expect(attempts[1].key).toBe(attempts[0].key);
    expect(attempts[1].payload).toBe(attempts[0].payload);
    expect(attempts[1].payload.text).toContain("America/Toronto");
    expect(attempts[1].payload.text).not.toContain("Asia/Tokyo");
    expect(out.disposition.delivered).toBe("yes");
  });
});
describe("recovery is DELIVERY-KIND aware", () => {
  it("a failed PROOF send is definitive and asks for a new CHALLENGE, never an invitation reissue", async () => {
    const { out, calls } = await sendProof({}, REJECTED);
    expect(calls).toHaveLength(1);
    expect(out.disposition.delivered).toBe("no");
    expect(out.disposition.mayInvalidateChallenge).toBe(true);
    expect(out.disposition.recovery).toBe("mint_new_challenge");
    expect(out.disposition.sameEventRetryAllowed).toBe(false);
  });
  it("a failed INVITATION send asks for a reissue", async () => {
    const { out } = await sendInvitation({}, REJECTED);
    expect(out.disposition.recovery).toBe("reissue_invitation");
  });
  it("a DELIVERED send needs no recovery, whichever kind it is", () => {
    for (const kind of ["invitation", "recipient_proof"] as const) {
      const d = classifyDelivery({ status: "accepted", messageId: "m" }, kind);
      expect(d.recovery).toBe("none");
    }
  });
  it("EVERY non-delivered outcome advises the recovery of its own kind", () => {
    for (const o of NON_DELIVERED) {
      expect(classifyDelivery(o, "invitation").recovery, JSON.stringify(o)).toBe(
        "reissue_invitation",
      );
      expect(classifyDelivery(o, "recipient_proof").recovery, JSON.stringify(o)).toBe(
        "mint_new_challenge",
      );
    }
    expect(terminalRefusal("r", "recipient_proof").recovery).toBe("mint_new_challenge");
    expect(retryableRefusal("r").recovery).toBe("retry_same_event_after_clock_catchup");
  });
});
describe("terminality is SCOPED TO THE SUBJECT of the send", () => {
  it("terminalScope and recovery agree, and AMBIGUOUS finishes nothing", () => {
    const REQUIRED: Record<string, string> = {
      challenge: "mint_new_challenge",
      invitation: "reissue_invitation",
    };
    const cases = [
      terminalRefusal("x", "invitation"),
      terminalRefusal("x", "recipient_proof"),
      retryableRefusal("x"),
      classifyDelivery({ status: "accepted", messageId: "m" }, "invitation"),
      classifyDelivery({ status: "accepted", messageId: "m" }, "recipient_proof"),
      classifyDelivery({ status: "ambiguous", reason: "timeout" }, "recipient_proof"),
      classifyDelivery({ status: "ambiguous", reason: "concurrent" }, "invitation"),
      classifyDelivery({ status: "ambiguous", reason: "no_message_id" }, "invitation"),
      classifyDelivery({ status: "rejected", code: "validation_error" }, "invitation"),
      classifyDelivery({ status: "rejected", code: null }, "recipient_proof"),
    ];
    for (const d of cases) {
      if (d.terminalScope !== "none") {
        expect(d.recovery, `${d.reason}`).toBe(REQUIRED[d.terminalScope]);
      }
      if (d.recovery === "mint_new_challenge") {
        expect(d.terminalScope).not.toBe("invitation");
      }
      expect(d.sameEventRetryAllowed, d.reason).toBe(
        d.recovery === "retry_same_event_after_clock_catchup",
      );
    }
  });
});
describe("the recovery mapping is EXHAUSTIVE over DeliveryKind", () => {
  it("every kind has an entry, and the table is the only source", () => {
    const kinds: DeliveryKind[] = ["invitation", "recipient_proof"];
    for (const k of kinds) {
      expect(["mint_new_challenge", "reissue_invitation"]).toContain(recoveryForKind(k));
    }
    expect(recoveryForKind("invitation")).toBe("reissue_invitation");
    expect(recoveryForKind("recipient_proof")).toBe("mint_new_challenge");
    expect(terminalScopeForKind("invitation")).toBe("invitation");
    expect(terminalScopeForKind("recipient_proof")).toBe("challenge");
  });
});
describe("a FUTURE-ISSUED proof challenge is refused before any send", () => {
  const proofIssuedAt = (issuedAt: Date) =>
    sendProof({ issuedAt, expiresAt: new Date(issuedAt.getTime() + 20 * 60_000) });
  it("performs ZERO provider calls and spends nothing", async () => {
    const { out, calls } = await proofIssuedAt(afterIssue(5_000));
    expect(calls).toHaveLength(0);
    expect(out.disposition.reason).toBe("rejected_challenge_clock_disagreement");
    expect(out.disposition.terminalScope).toBe("none");
    expect(out.disposition.recovery).toBe("retry_same_event_after_clock_catchup");
    expect(out.disposition.sameEventRetryAllowed).toBe(true);
    expect(out.disposition.mayMutateLifecycle).toBe(false);
  });
  it("matches the invitation path — the same skew, the same answer", async () => {
    const proof = await proofIssuedAt(afterIssue(1));
    const inv = await sendInvitation({
      issuedAt: afterIssue(1),
      expiresAt: afterIssue(3_600_000),
      now: INV_ISSUED,
    });
    expect(inv.calls).toHaveLength(0);
    expect(proof.out.disposition.recovery).toBe(inv.out.disposition.recovery);
    expect(proof.out.disposition.terminalScope).toBe(inv.out.disposition.terminalScope);
    expect(proof.out.disposition.sameEventRetryAllowed).toBe(
      inv.out.disposition.sameEventRetryAllowed,
    );
  });
  it("issuedAt == now still sends — only a FUTURE mint is refused", async () => {
    const { calls } = await proofIssuedAt(INV_ISSUED);
    expect(calls).toHaveLength(1);
  });
});
describe("an ambiguous first attempt is never erased by its retry", () => {
  function twoAttempts(second: SendResult) {
    let n = 0;
    const calls: unknown[] = [];
    const transport: IdempotentEmailTransport = {
      emails: {
        send: async (p) => {
          n += 1;
          calls.push(p);
          return n === 1 ? undefined : second;
        },
      },
    };
    return { transport, calls };
  }
  async function proofWith(second: SendResult) {
    const { transport, calls } = twoAttempts(second);
    const { out } = await sendProof({ transport });
    return { out, calls };
  }
  it("a REJECTED retry leaves the send ambiguous, and the challenge intact", async () => {
    const { out, calls } = await proofWith(REJECTED);
    expect(calls).toHaveLength(2);
    expect(out.disposition.delivered).toBe("unknown");
    expect(out.disposition.mayInvalidateChallenge).toBe(false);
    expect(out.disposition.terminalScope).toBe("none");
    expect(out.disposition.reason).toMatch(/^ambiguous_/);
  });
  it("an ACCEPTED retry DOES resolve it — the provider replayed the original", async () => {
    const { out, calls } = await proofWith({ data: { id: "msg_1" }, error: null });
    expect(calls).toHaveLength(2);
    expect(out.disposition.delivered).toBe("yes");
    expect(out.disposition.recovery).toBe("none");
  });
  it("a second AMBIGUOUS attempt stays ambiguous too", async () => {
    const { out } = await proofWith(undefined);
    expect(out.disposition.delivered).toBe("unknown");
    expect(out.disposition.mayInvalidateChallenge).toBe(false);
  });
  it("the invitation path behaves identically", async () => {
    const { transport, calls } = twoAttempts(REJECTED);
    const { out } = await sendInvitation({ transport });
    expect(calls).toHaveLength(2);
    expect(out.disposition.delivered).toBe("unknown");
    expect(out.disposition.terminalScope).toBe("none");
  });
});
describe("mayInvalidateChallenge is CHALLENGE-scoped", () => {
  it("an INVITATION refusal never authorizes invalidating a challenge", () => {
    for (const code of ["validation_error", "invalid_to_address", null, PROVIDER_KEY_BOUND_TO_OTHER_BYTES]) {
      const d = classifyDelivery({ status: "rejected", code }, "invitation");
      expect(d.mayInvalidateChallenge, `${code}`).toBe(false);
    }
  });
  it("a PROOF refusal still may — nothing was delivered, so it strands nobody", () => {
    for (const code of ["validation_error", null, PROVIDER_KEY_BOUND_TO_OTHER_BYTES]) {
      const d = classifyDelivery({ status: "rejected", code }, "recipient_proof");
      expect(d.mayInvalidateChallenge, `${code}`).toBe(true);
    }
  });
});
describe("a LOCAL refusal is not a provider refusal", () => {
  it("no provider was attempted, and nothing may be invalidated", () => {
    for (const code of LOCAL_REFUSAL_CODES) {
      const d = classifyDelivery({ status: "rejected", code }, "recipient_proof");
      expect(d.delivered, code).toBe("no");
      expect(d.providerAttempted, code).toBe(false);
      expect(d.mayInvalidateChallenge, code).toBe(false);
      expect(d.mayMutateLifecycle, code).toBe(false);
    }
  });
  it("recovery is a NEW credential, not a retry of a spent one", () => {
    for (const code of LOCAL_REFUSAL_CODES) {
      expect(classifyDelivery({ status: "rejected", code }, "invitation").recovery, code)
        .toBe("reissue_invitation");
      expect(classifyDelivery({ status: "rejected", code }, "recipient_proof").recovery, code)
        .toBe("mint_new_challenge");
      expect(
        classifyDelivery({ status: "rejected", code }, "invitation").sameEventRetryAllowed,
        code,
      ).toBe(false);
    }
  });
  it("a CLOCK disagreement still permits the same-event retry", () => {
    const d = retryableRefusal("clock_disagreement");
    expect(d.providerAttempted).toBe(false);
    expect(d.sameEventRetryAllowed).toBe(true);
    expect(d.recovery).toBe("retry_same_event_after_clock_catchup");
    expect(d.terminalScope).toBe("none");
  });
  it("a genuine PROVIDER refusal did reach the provider", () => {
    for (const code of ["validation_error", "invalid_to_address", "rate_limit_exceeded"]) {
      expect(isLocalRefusalCode(code), code).toBe(false);
      const d = classifyDelivery({ status: "rejected", code }, "recipient_proof");
      expect(d.providerAttempted, code).toBe(true);
      expect(d.terminalScope, code).toBe("challenge");
      expect(d.mayInvalidateChallenge, code).toBe(true);
    }
  });
  it("providerAttempted and mayInvalidateChallenge are false for EVERY pre-send refusal", () => {
    for (const d of [terminalRefusal("x", "invitation"), terminalRefusal("x", "recipient_proof"), retryableRefusal("x")]) {
      expect(d.providerAttempted).toBe(false);
      expect(d.mayInvalidateChallenge).toBe(false);
    }
    for (const code of LOCAL_REFUSAL_CODES) {
      expect(classifyDelivery({ status: "rejected", code }, "invitation").providerAttempted)
        .toBe(false);
    }
    expect(classifyDelivery({ status: "accepted", messageId: "m" }, "invitation").providerAttempted).toBe(true);
    expect(classifyDelivery({ status: "ambiguous", reason: "timeout" }, "invitation").providerAttempted).toBe(true);
    expect(classifyDelivery({ status: "rejected", code: "validation_error" }, "invitation").providerAttempted).toBe(true);
  });
  it("the end-to-end path: an unusable recipient reaches no provider", async () => {
    const { out, calls } = await sendProof({ recipientEmail: "not-an-email" });
    expect(calls).toHaveLength(0);
    expect(out.disposition.reason).toBe("rejected_invalid_recipient");
    expect(out.disposition.providerAttempted).toBe(false);
    expect(out.disposition.mayInvalidateChallenge).toBe(false);
    expect(out.disposition.recovery).toBe("mint_new_challenge");
  });
});
describe("the refusal taxonomy is BINDING, not advisory", () => {
  it("localRefusal is the only constructor, and it types its code", () => {
    for (const code of LOCAL_REFUSAL_CODES) {
      expect(localRefusal(code)).toEqual({ status: "rejected", code });
      expect(isLocalRefusalCode(code)).toBe(true);
    }
    // @ts-expect-error a code outside the union cannot be constructed
    expect(() => localRefusal("some_future_local_code")).not.toThrow();
  });
  it("STRUCTURAL: a bare local rejection cannot be constructed at all", () => {
    // @ts-expect-error an unknown code is not a RefusalCode — property order
    const reordered: WaitlistSendOutcome = { code: "brand_new_code", status: "rejected" };
    // @ts-expect-error nor does assigning it first help
    const indirect: WaitlistSendOutcome = { status: "rejected", code: "also_new" };
    // @ts-expect-error nor does the constructor accept one
    localRefusal("brand_new_code");
    for (const code of LOCAL_REFUSAL_CODES) {
      const a: WaitlistSendOutcome = { status: "rejected", code };
      const b: WaitlistSendOutcome = { code, status: "rejected" };
      expect(a.code).toBe(code);
      expect(b.code).toBe(code);
    }
    void reordered;
    void indirect;
  });
  it("an untrusted provider name never reaches a refusal code", () => {
    for (const raw of [
      "failed for prospect@example.test via https://x.test/tok/SECRET",
      "Bearer sk_live_abcdef",
      "",
      null,
      undefined,
    ]) {
      const norm = normalizeProviderRefusalCode(raw);
      expect(norm, String(raw)).toBe("unrecognized_provider_error");
      expect(PROVIDER_REFUSAL_CODES).toContain(norm);
    }
    for (const known of PROVIDER_REFUSAL_CODES) {
      expect(normalizeProviderRefusalCode(known)).toBe(known);
    }
  });
  it("a leaky provider name cannot reach the delivery log", async () => {
    const leaky = "failed for prospect@example.test via https://x.test/tok/SECRET";
    const { out } = await sendProof({}, { data: null, error: { name: leaky } });
    expect(out.log.disposition).toBe("rejected_unrecognized_provider_error");
    const serialized = JSON.stringify(out.log);
    expect(serialized).not.toContain("prospect@example.test");
    expect(serialized).not.toContain("SECRET");
    expect(serialized).not.toContain("https://");
  });
});
