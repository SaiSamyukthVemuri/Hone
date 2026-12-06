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

type Recorded = { payload: ProviderPayload; idempotencyKey?: string };

function recordingTransport(
  result: Awaited<ReturnType<IdempotentEmailTransport["emails"]["send"]>>,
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
const INV_BASE = {
  issuedAt: INV_ISSUED,
  expiresAt: INV_EXPIRES,
  now: INV_NOW,
};

describe("invitation delivery", () => {
  it("sends as the HONE PLATFORM identity, with no studio-derived header", async () => {
    const { transport, calls } = recordingTransport(ACCEPTED);
    await sendWaitlistInvitationEmail({
      studio: STUDIO,
      invitationId: INVITATION_ID,
      recipientEmail: RECIPIENT,
      invitationUrl: URL,
      ...INV_BASE,
      transport,
    });

    expect(calls).toHaveLength(1);
    expect(calls[0].payload.from).toBe("Hone <hello@hone.care>");
    expect(calls[0].payload.replyTo).toBeUndefined();
    expect(calls[0].payload.to).toBe(RECIPIENT);
  });

  it("P1: the SUBJECT the provider receives names the studio, before any click", async () => {
    const { transport, calls } = recordingTransport(ACCEPTED);
    await sendWaitlistInvitationEmail({
      studio: STUDIO,
      invitationId: INVITATION_ID,
      recipientEmail: RECIPIENT,
      invitationUrl: URL,
      ...INV_BASE,
      transport,
    });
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
    const { transport, calls } = recordingTransport(ACCEPTED);
    await sendWaitlistInvitationEmail({
      studio: { ...STUDIO, name: null },
      invitationId: INVITATION_ID,
      recipientEmail: RECIPIENT,
      invitationUrl: URL,
      ...INV_BASE,
      transport,
    });
    expect(withoutRef(calls[0].payload.subject)).toBe("Your invitation to book");
    expect(calls[0].payload.text).not.toMatch(/consultation with\s*$/m);
    expect(calls[0].payload.text).not.toContain("available at .");
  });

  it("carries no Reply-To at all in V1", async () => {
    const { transport, calls } = recordingTransport(ACCEPTED);
    await sendWaitlistInvitationEmail({
      studio: { ...STUDIO, postcare_contact_email: "front:desk@willow.test" },
      invitationId: INVITATION_ID,
      recipientEmail: RECIPIENT,
      invitationUrl: URL,
      ...INV_BASE,
      transport,
    });
    expect(calls[0].payload.replyTo).toBeUndefined();
  });

  it("scopes the idempotency key to the INVITATION, not just the payload", async () => {
    const a = recordingTransport(ACCEPTED);
    await sendWaitlistInvitationEmail({
      studio: STUDIO,
      invitationId: INVITATION_ID,
      recipientEmail: RECIPIENT,
      invitationUrl: URL,
      ...INV_BASE,
      transport: a.transport,
    });

    const b = recordingTransport(ACCEPTED);
    await sendWaitlistInvitationEmail({
      studio: STUDIO,
      invitationId: "44444444-4444-4444-8444-444444444444",
      recipientEmail: RECIPIENT,
      invitationUrl: URL,
      ...INV_BASE,
      transport: b.transport,
    });

    expect(a.calls[0].idempotencyKey).toBeTruthy();
    expect(a.calls[0].idempotencyKey).not.toBe(b.calls[0].idempotencyKey);
    expect(a.calls[0].idempotencyKey).toContain(INVITATION_ID);
    expect(a.calls[0].idempotencyKey).toContain(STUDIO.id);
  });

  it("is stable for a genuine resubmission of the same invitation", async () => {
    const a = recordingTransport(ACCEPTED);
    const b = recordingTransport(ACCEPTED);
    const args = {
      studio: STUDIO,
      invitationId: INVITATION_ID,
      recipientEmail: RECIPIENT,
      invitationUrl: URL,
      ...INV_BASE,
    };
    await sendWaitlistInvitationEmail({ ...args, transport: a.transport });
    await sendWaitlistInvitationEmail({ ...args, transport: b.transport });
    expect(a.calls[0].idempotencyKey).toBe(b.calls[0].idempotencyKey);
  });

  it("never mutates lifecycle, whatever the provider says", async () => {
    const rejected = recordingTransport({
      data: null,
      error: { name: "invalid_to_address" },
    });
    const out = await sendWaitlistInvitationEmail({
      studio: STUDIO,
      invitationId: INVITATION_ID,
      recipientEmail: RECIPIENT,
      invitationUrl: URL,
      ...INV_BASE,
      transport: rejected.transport,
    });
    expect(out.disposition.mayMutateLifecycle).toBe(false);
    expect(out.disposition.delivered).toBe("no");
  });
});

describe("recipient proof delivery", () => {
  const NOW = new Date("2026-09-07T12:00:00.000Z");
  const IN_20 = new Date(NOW.getTime() + 20 * 60_000);
  const ISSUED = NOW;

  it("scopes the idempotency key to the CHALLENGE", async () => {
    const a = recordingTransport(ACCEPTED);
    const b = recordingTransport(ACCEPTED);
    const base = {
      studio: STUDIO,
      invitationId: INVITATION_ID,
      recipientEmail: RECIPIENT,
      code: "H4K2QF7P",
      issuedAt: ISSUED,
      expiresAt: IN_20,
      action: "book" as const,
      now: NOW,
    };
    await sendWaitlistRecipientProofEmail({
      ...base,
      challengeId: CHALLENGE_ID,
      transport: a.transport,
    });
    await sendWaitlistRecipientProofEmail({
      ...base,
      challengeId: "55555555-5555-4555-8555-555555555555",
      transport: b.transport,
    });
    expect(a.calls[0].idempotencyKey).not.toBe(b.calls[0].idempotencyKey);
    expect(a.calls[0].idempotencyKey).toContain(CHALLENGE_ID);
  });

  it("renders the window derived from the stored expiry, not a constant", async () => {
    const { transport, calls } = recordingTransport(ACCEPTED);
    await sendWaitlistRecipientProofEmail({
      studio: STUDIO,
      invitationId: INVITATION_ID,
      challengeId: CHALLENGE_ID,
      recipientEmail: RECIPIENT,
      code: "H4K2QF7P",
      issuedAt: ISSUED,
      expiresAt: new Date(NOW.getTime() + 7 * 60_000),
      action: "book",
      now: NOW,
      transport,
    });
    expect(calls[0].payload.text).toContain("expires in 7 minutes");
    expect(calls[0].payload.text).not.toContain("20 minutes");
  });

  it("REFUSES a challenge window longer than Delivery asked for", async () => {
    const { transport, calls } = recordingTransport(ACCEPTED);
    const out = await sendWaitlistRecipientProofEmail({
      studio: STUDIO,
      invitationId: INVITATION_ID,
      challengeId: CHALLENGE_ID,
      recipientEmail: RECIPIENT,
      code: "H4K2QF7P",
      issuedAt: ISSUED,
      expiresAt: new Date(NOW.getTime() + 21 * 60_000),
      action: "book",
      now: NOW,
      transport,
    });
    expect(calls).toHaveLength(0);
    expect(out.disposition.delivered).toBe("no");
    expect(out.disposition.reason).toBe(
      "rejected_challenge_minted_window_exceeds_request",
    );
  });

  it("REFUSES to send a proof that has already elapsed", async () => {
    const { transport, calls } = recordingTransport(ACCEPTED);
    const out = await sendWaitlistRecipientProofEmail({
      studio: STUDIO,
      invitationId: INVITATION_ID,
      challengeId: CHALLENGE_ID,
      recipientEmail: RECIPIENT,
      code: "H4K2QF7P",
      issuedAt: ISSUED,
      expiresAt: new Date(ISSUED.getTime() + 20 * 60_000),
      action: "book",
      now: new Date(ISSUED.getTime() + 21 * 60_000),
      transport,
    });
    expect(calls).toHaveLength(0);
    expect(out.disposition.reason).toBe("rejected_challenge_already_elapsed");
  });

  it("never puts the invitation URL beside the code", async () => {
    const { transport, calls } = recordingTransport(ACCEPTED);
    await sendWaitlistRecipientProofEmail({
      studio: STUDIO,
      invitationId: INVITATION_ID,
      challengeId: CHALLENGE_ID,
      recipientEmail: RECIPIENT,
      code: "H4K2QF7P",
      issuedAt: ISSUED,
      expiresAt: IN_20,
      action: "book",
      now: NOW,
      transport,
    });
    expect(calls[0].payload.text).not.toContain(URL);
    expect(calls[0].payload.html).not.toContain(URL);
    expect(calls[0].payload.subject).not.toContain("H4K2QF7P");
  });
});

describe("provider failure classification", () => {
  it("an ambiguous send may NOT invalidate the challenge", () => {
    for (const reason of ["timeout", "concurrent", "no_message_id"] as const) {
      const d = classifyDelivery({ status: "ambiguous", reason }, "invitation");
      expect(d.delivered).toBe("unknown");
      expect(d.mayInvalidateChallenge).toBe(false);
      expect(d.sameEventRetryAllowed).toBe(false);
      expect(d.mayMutateLifecycle).toBe(false);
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
    const now = new Date("2026-09-07T12:00:00.000Z");
    const at = (m: number) => new Date(now.getTime() + m * 60_000);
    expect(
      challengeMailability(now, at(MUTATION_CAPABILITY_TTL_CEILING_MINUTES), now).mailable,
    ).toBe(false);
    expect(challengeMailability(now, at(25), now).mailable).toBe(false);
  });

  it("the capability ceiling is not mechanically established in this repository", () => {
    expect(MUTATION_CAPABILITY_TTL_CEILING_MINUTES).toBeGreaterThan(
      PROOF_CHALLENGE_TTL_TARGET_MINUTES,
    );
  });

  it("accepts the requested window exactly and rejects a millisecond beyond it", () => {
    const t0 = new Date("2026-09-07T12:00:00.000Z");
    const at = (ms: number) => new Date(t0.getTime() + ms);
    const target = PROOF_CHALLENGE_TTL_TARGET_MINUTES * 60_000;
    expect(challengeMailability(t0, at(target), t0).mailable).toBe(true);
    expect(challengeMailability(t0, at(target + 1), t0).mailable).toBe(false);
    expect(challengeMailability(t0, at(0), t0).mailable).toBe(false);
    expect(challengeMailability(t0, at(-1), t0).mailable).toBe(false);
  });

  it("P2-A: measures the MINTED duration, never the time left at send", () => {
    const issued = new Date("2026-09-07T12:00:00.000Z");
    const sentLate = new Date(issued.getTime() + 10 * 60_000);
    const expires30 = new Date(issued.getTime() + 30 * 60_000);
    const verdict = challengeMailability(issued, expires30, sentLate);
    expect(verdict.mailable).toBe(false);
    expect(verdict).toMatchObject({ reason: "minted_window_exceeds_request" });
  });

  it("P2-A: an elapsed challenge is refused SEPARATELY from an overlong one", () => {
    const issued = new Date("2026-09-07T12:00:00.000Z");
    const ok = new Date(issued.getTime() + 20 * 60_000);
    const after = new Date(issued.getTime() + 21 * 60_000);
    expect(challengeMailability(issued, ok, after)).toMatchObject({
      mailable: false,
      reason: "already_elapsed",
    });
  });

  it("P2-A: a stale send is refused so the copy cannot claim a false window", () => {
    const issued = new Date("2026-09-07T12:00:00.000Z");
    const ok = new Date(issued.getTime() + 20 * 60_000);
    const late = new Date(
      issued.getTime() + (PROOF_SEND_MAX_DELAY_AFTER_MINT_SECONDS + 1) * 1_000,
    );
    expect(challengeMailability(issued, ok, late)).toMatchObject({
      mailable: false,
      reason: "stale_since_mint",
    });
    const punctual = new Date(issued.getTime() + 5_000);
    expect(challengeMailability(issued, ok, punctual).mailable).toBe(true);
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
    const t0 = new Date("2026-09-07T12:00:00.000Z");
    expect(proofWindowMinutes(t0, new Date(t0.getTime() + 119_000))).toBe(1);
    expect(proofWindowMinutes(t0, new Date(t0.getTime() - 1))).toBe(0);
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
  it("the key does NOT move when the same invitation is retried later", async () => {
    const a = recordingTransport(ACCEPTED);
    const b = recordingTransport(ACCEPTED);
    const args = {
      studio: STUDIO,
      invitationId: INVITATION_ID,
      recipientEmail: RECIPIENT,
      invitationUrl: URL,
      ...INV_BASE,
    };
    await sendWaitlistInvitationEmail({ ...args, transport: a.transport });
    await sendWaitlistInvitationEmail({ ...args, transport: b.transport });
    expect(a.calls[0].idempotencyKey).toBe(b.calls[0].idempotencyKey);
    expect(a.calls[0].payload.text).toBe(b.calls[0].payload.text);
  });

  it("the key carries NO payload digest, so the bearer token is not in it", async () => {
    const { transport, calls } = recordingTransport(ACCEPTED);
    await sendWaitlistInvitationEmail({
      studio: STUDIO,
      invitationId: INVITATION_ID,
      recipientEmail: RECIPIENT,
      invitationUrl: URL,
      ...INV_BASE,
      transport,
    });
    const key = calls[0].idempotencyKey ?? "";
    expect(key).toContain(INVITATION_ID);
    expect(key).not.toMatch(/\/[0-9a-f]{64}$/);
    expect(key).not.toContain("RAWTOKEN");
  });

  it("a DIFFERENT invitation cycle still gets a different key", async () => {
    const a = recordingTransport(ACCEPTED);
    const b = recordingTransport(ACCEPTED);
    const base = {
      studio: STUDIO,
      recipientEmail: RECIPIENT,
      invitationUrl: URL,
      ...INV_BASE,
    };
    await sendWaitlistInvitationEmail({ ...base, invitationId: INVITATION_ID, transport: a.transport });
    await sendWaitlistInvitationEmail({
      ...base,
      invitationId: "99999999-9999-4999-8999-999999999999",
      transport: b.transport,
    });
    expect(a.calls[0].idempotencyKey).not.toBe(b.calls[0].idempotencyKey);
  });

  it("an ambiguous provider result stays ambiguous and mutates no lifecycle", async () => {
    const { transport } = recordingTransport({
      data: null,
      error: { name: "concurrent_idempotent_requests" },
    });
    const out = await sendWaitlistInvitationEmail({
      studio: STUDIO,
      invitationId: INVITATION_ID,
      recipientEmail: RECIPIENT,
      invitationUrl: URL,
      ...INV_BASE,
      transport,
    });
    expect(out.disposition.delivered).toBe("unknown");
    expect(out.disposition.mayInvalidateChallenge).toBe(false);
    expect(out.disposition.mayMutateLifecycle).toBe(false);
  });
});

describe("P2-A: a delayed retry keeps ONE identity and a TRUTHFUL expiry", () => {
  it("same invitation sent later => same key, same copy, still true", async () => {
    const a = recordingTransport(ACCEPTED);
    const b = recordingTransport(ACCEPTED);
    const args = {
      studio: STUDIO,
      invitationId: INVITATION_ID,
      recipientEmail: RECIPIENT,
      invitationUrl: URL,
      ...INV_BASE,
    };
    await sendWaitlistInvitationEmail({ ...args, transport: a.transport });
    await sendWaitlistInvitationEmail({ ...args, transport: b.transport });

    expect(a.calls[0].idempotencyKey).toBe(b.calls[0].idempotencyKey);
    expect(a.calls[0].payload.text).toBe(b.calls[0].payload.text);

    expect(a.calls[0].payload.text).toContain("This invitation expires ");
    expect(a.calls[0].payload.text).not.toMatch(/expires in \d+ (day|hour)/);
    expect(a.calls[0].payload.text).toContain("September 10, 2026");
  });
});

describe("STABLE PAYLOAD: what the event-only key actually requires", () => {

  it("ONE INVOCATION = ONE PAYLOAD: the key is fixed by the invitation, not the bytes", async () => {
    const a = recordingTransport(ACCEPTED);
    const b = recordingTransport(ACCEPTED);
    const args = {
      studio: STUDIO,
      invitationId: INVITATION_ID,
      recipientEmail: RECIPIENT,
      invitationUrl: URL,
      ...INV_BASE,
    };
    await sendWaitlistInvitationEmail({ ...args, transport: a.transport });
    await sendWaitlistInvitationEmail({ ...args, transport: b.transport });

    expect(a.calls[0].payload).toEqual(b.calls[0].payload);
    expect(a.calls[0].idempotencyKey).toBe(b.calls[0].idempotencyKey);
    expect(a.calls[0].payload.subject).toContain("Willow Electrolysis");
  });

  it("THE KEY DOES NOT MOVE WHEN THE STUDIO IS RENAMED — only the body does", async () => {
    const before = recordingTransport(ACCEPTED);
    const after = recordingTransport(ACCEPTED);
    const args = {
      invitationId: INVITATION_ID,
      recipientEmail: RECIPIENT,
      invitationUrl: URL,
      ...INV_BASE,
    };
    await sendWaitlistInvitationEmail({
      ...args,
      studio: { ...STUDIO, name: "Willow Electrolysis" },
      transport: before.transport,
    });
    await sendWaitlistInvitationEmail({
      ...args,
      studio: {
        ...STUDIO,
        name: "Willow Electrolysis & Skin",
        postcare_contact_email: "care@willow-skin.test",
        owner_email: "newowner@willow-skin.test",
      },
      transport: after.transport,
    });

    expect(after.calls[0].idempotencyKey).toBe(before.calls[0].idempotencyKey);
    expect(after.calls[0].payload.from).toBe(before.calls[0].payload.from);
    expect(after.calls[0].payload.replyTo).toBeUndefined();
    expect(before.calls[0].payload.replyTo).toBeUndefined();
    expect(after.calls[0].payload.subject).not.toBe(before.calls[0].payload.subject);
    expect(after.calls[0].payload.subject).toContain("Willow Electrolysis & Skin");
  });

  it("the invitation renders the server-resolved studio timezone", async () => {
    const a = recordingTransport(ACCEPTED);
    const b = recordingTransport(ACCEPTED);
    const args = {
      invitationId: INVITATION_ID,
      recipientEmail: RECIPIENT,
      invitationUrl: URL,
      ...INV_BASE,
    };
    await sendWaitlistInvitationEmail({
      ...args,
      studio: { ...STUDIO, timezone: "America/Toronto" },
      transport: a.transport,
    });
    await sendWaitlistInvitationEmail({
      ...args,
      studio: { ...STUDIO, timezone: "Asia/Tokyo" },
      transport: b.transport,
    });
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

  it("the only tenant-derived value in the key is the immutable studio id", async () => {
    const { transport, calls } = recordingTransport(ACCEPTED);
    await sendWaitlistInvitationEmail({
      studio: STUDIO,
      invitationId: INVITATION_ID,
      recipientEmail: RECIPIENT,
      invitationUrl: URL,
      ...INV_BASE,
      transport,
    });
    const key = calls[0].idempotencyKey ?? "";
    expect(key).toContain(STUDIO.id);
    expect(key).toContain(INVITATION_ID);
    expect(key).not.toContain("Willow");
  });

  it("a missing studio timezone stays explicitly UTC", () => {
    const exp = new Date("2026-09-10T17:00:00.000Z");
    const label = invitationExpiryLabel(exp);
    expect(label).toContain("September 10, 2026");
    expect(label).toContain("UTC");
    expect(invitationExpiryLabel(exp)).toBe(label);
  });
});

describe("NEVER send an already-expired invitation", () => {
  const SHORT_ISSUED = new Date("2026-09-07T12:00:00.000Z");
  const SHORT_EXPIRES = new Date(SHORT_ISSUED.getTime() + 3_600_000);
  const at = (ms: number) => new Date(SHORT_EXPIRES.getTime() + ms);

  it("invitationIsLive: future => true, exactly now => false, past => false", () => {
    expect(invitationIsLive(SHORT_EXPIRES, at(-1))).toBe(true);
    expect(invitationIsLive(SHORT_EXPIRES, at(0))).toBe(false);
    expect(invitationIsLive(SHORT_EXPIRES, at(1))).toBe(false);
  });

  async function attemptAt(now: Date) {
    const r = recordingTransport(ACCEPTED);
    const out = await sendWaitlistInvitationEmail({
      studio: STUDIO,
      invitationId: INVITATION_ID,
      recipientEmail: RECIPIENT,
      invitationUrl: URL,
      issuedAt: SHORT_ISSUED,
      expiresAt: SHORT_EXPIRES,
      now,
      transport: r.transport,
    });
    return { out, calls: r.calls };
  }

  it("BOUNDARY future => eligible, and the send goes out", async () => {
    const { out, calls } = await attemptAt(at(-1));
    expect(calls).toHaveLength(1);
    expect(out.disposition.delivered).toBe("yes");
    expect(out.disposition.terminalScope).toBe("none");
  });

  it("BOUNDARY exactly now => TERMINAL refusal, no resend, zero provider calls", async () => {
    const { out, calls } = await attemptAt(at(0));
    expect(calls).toHaveLength(0);
    expect(out.disposition.delivered).toBe("no");
    expect(out.disposition.reason).toBe("rejected_invitation_expired");
    expect(out.disposition.terminalScope).toBe("invitation");
    expect(out.disposition.sameEventRetryAllowed).toBe(false);
    expect(out.disposition.mayMutateLifecycle).toBe(false);
  });

  it("BOUNDARY past => TERMINAL refusal, no resend, zero provider calls", async () => {
    const { out, calls } = await attemptAt(at(1));
    expect(calls).toHaveLength(0);
    expect(out.disposition.reason).toBe("rejected_invitation_expired");
    expect(out.disposition.terminalScope).toBe("invitation");
    expect(out.disposition.sameEventRetryAllowed).toBe(false);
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
    const { transport, calls } = recordingTransport(ACCEPTED);
    const out = await sendWaitlistInvitationEmail({
      studio: STUDIO,
      invitationId: INVITATION_ID,
      recipientEmail: RECIPIENT,
      invitationUrl: URL,
      issuedAt: INV_ISSUED,
      expiresAt: INV_EXPIRES,
          now: new Date(
        INV_ISSUED.getTime() + (PROVIDER_IDEMPOTENCY_RETENTION_HOURS + 1) * 3_600_000,
      ),
      transport,
    });
    expect(calls).toHaveLength(0);
    expect(out.disposition.delivered).toBe("no");
    expect(out.disposition.reason).toBe("rejected_outside_provider_idempotency_window");
    expect(out.disposition.terminalScope).toBe("invitation");
    expect(out.disposition.sameEventRetryAllowed).toBe(false);
    expect(out.disposition.mayMutateLifecycle).toBe(false);
  });

  it("accepts the retention boundary exactly, and refuses a millisecond past it", () => {
    const at = (ms: number) => new Date(INV_ISSUED.getTime() + ms);
    const w = PROVIDER_IDEMPOTENCY_RETENTION_HOURS * 3_600_000;
    expect(invitationSendWindow(INV_ISSUED, at(w))).toEqual({ eligible: true });
    expect(invitationSendWindow(INV_ISSUED, at(w + 1))).toEqual({
      eligible: false,
      disposition: "terminal",
      reason: "outside_provider_idempotency_window",
    });
  });

  it("a send inside the window still goes out", async () => {
    const { calls } = await (async () => {
      const r = recordingTransport(ACCEPTED);
      await sendWaitlistInvitationEmail({
        studio: STUDIO,
        invitationId: INVITATION_ID,
        recipientEmail: RECIPIENT,
        invitationUrl: URL,
        ...INV_BASE,
        transport: r.transport,
      });
      return r;
    })();
    expect(calls).toHaveLength(1);
  });
});

describe("CLOCK DISAGREEMENT is retryable, not terminal", () => {
  const at = (ms: number) => new Date(INV_ISSUED.getTime() + ms);

  it("issuedAt == now => eligible", () => {
    expect(invitationSendWindow(INV_ISSUED, at(0))).toEqual({ eligible: true });
  });

  it("issuedAt slightly BEFORE now => eligible", () => {
    expect(invitationSendWindow(INV_ISSUED, at(1))).toEqual({ eligible: true });
    expect(invitationSendWindow(INV_ISSUED, at(60_000))).toEqual({ eligible: true });
  });

  it("issuedAt slightly AFTER now => retryable, never terminal", () => {
    for (const skew of [1, 250, 5_000]) {
      expect(invitationSendWindow(INV_ISSUED, at(-skew))).toEqual({
        eligible: false,
        disposition: "retryable",
        reason: "clock_disagreement",
      });
    }
  });

  it("advancing now past issuedAt makes the SAME input eligible", () => {
    expect(invitationSendWindow(INV_ISSUED, at(-1)).eligible).toBe(false);
    expect(invitationSendWindow(INV_ISSUED, at(1)).eligible).toBe(true);
  });

  it("a genuinely old issuedAt is still TERMINAL", () => {
    const w = PROVIDER_IDEMPOTENCY_RETENTION_HOURS * 3_600_000;
    expect(invitationSendWindow(INV_ISSUED, at(w + 1))).toMatchObject({
      disposition: "terminal",
    });
  });

  it("a future-issued invitation performs ZERO provider calls and is not terminal", async () => {
    const { transport, calls } = recordingTransport(ACCEPTED);
    const now = new Date("2026-09-07T12:00:00.000Z");
    const out = await sendWaitlistInvitationEmail({
      studio: STUDIO,
      invitationId: INVITATION_ID,
      recipientEmail: RECIPIENT,
      invitationUrl: URL,
      issuedAt: new Date(now.getTime() + 1), // DB clock one millisecond ahead
      expiresAt: new Date(now.getTime() + 3_600_000), // still live
      now,
      transport,
    });
    expect(calls).toHaveLength(0);
    expect(out.disposition.reason).toBe("rejected_clock_disagreement");
    expect(out.disposition.terminalScope).toBe("none");
    expect(out.disposition.recovery).toBe("retry_same_event_after_clock_catchup");
    expect(out.disposition.recovery).not.toBe("reissue_invitation");
    expect(out.disposition.sameEventRetryAllowed).toBe(true);
    expect(out.disposition.mayInvalidateChallenge).toBe(false);
    expect(out.disposition.mayMutateLifecycle).toBe(false);
  });

  it("an EXPIRED invitation stays terminal even when the clock disagrees", async () => {
    const { transport, calls } = recordingTransport(ACCEPTED);
    const now = new Date("2026-09-07T12:00:00.000Z");
    const out = await sendWaitlistInvitationEmail({
      studio: STUDIO,
      invitationId: INVITATION_ID,
      recipientEmail: RECIPIENT,
      invitationUrl: URL,
      issuedAt: new Date(now.getTime() + 1), // future-issued AND expired
      expiresAt: new Date(now.getTime() - 1),
      now,
      transport,
    });
    expect(calls).toHaveLength(0);
    expect(out.disposition.reason).toBe("rejected_invitation_expired");
    expect(out.disposition.terminalScope).toBe("invitation");
    expect(out.disposition.sameEventRetryAllowed).toBe(false);
  });
});

describe("ONE INVITATION ID = ONE DELIVERY EVENT", () => {

  it("CONTROL B: an ambiguous delivery never authorizes retrying this event", async () => {
    const { transport } = recordingTransport({
      data: null,
      error: { name: "concurrent_idempotent_requests" },
    });
    const out = await sendWaitlistInvitationEmail({
      studio: STUDIO,
      invitationId: INVITATION_ID,
      recipientEmail: RECIPIENT,
      invitationUrl: URL,
      ...INV_BASE,
      transport,
    });
    expect(out.disposition.delivered).toBe("unknown");
    expect(out.disposition.sameEventRetryAllowed).toBe(false);
    expect(out.disposition.recovery).toBe("reissue_invitation");
    expect(out.disposition.mayMutateLifecycle).toBe(false);
  });

  it("NO outcome that reached the provider authorizes a same-event retry", () => {
    const outcomes: SendOutcomeShape[] = [
      { status: "accepted", messageId: "m" },
      { status: "ambiguous", reason: "timeout" },
      { status: "ambiguous", reason: "concurrent" },
      { status: "ambiguous", reason: "no_message_id" },
      { status: "rejected", code: "validation_error" },
      { status: "rejected", code: PROVIDER_KEY_BOUND_TO_OTHER_BYTES },
      { status: "rejected", code: null },
    ];
    for (const o of outcomes) {
      expect(classifyDelivery(o, "invitation").sameEventRetryAllowed, JSON.stringify(o)).toBe(false);
    }
    expect(terminalRefusal("x", "invitation").sameEventRetryAllowed).toBe(false);
    expect(retryableRefusal("y").sameEventRetryAllowed).toBe(true);
    expect(retryableRefusal("y").terminalScope).toBe("none");
  });

  it("CONTROL C: a reissue is a NEW event — new id yields a new key and new bytes", async () => {
    const first = recordingTransport(ACCEPTED);
    const second = recordingTransport(ACCEPTED);
    const base = {
      studio: STUDIO,
      recipientEmail: RECIPIENT,
      ...INV_BASE,
    };
    await sendWaitlistInvitationEmail({
      ...base,
      invitationId: INVITATION_ID,
      invitationUrl: "https://hone.care/waitlist/invitation/TOKEN-ONE",
      transport: first.transport,
    });
    await sendWaitlistInvitationEmail({
      ...base,
      invitationId: "77777777-7777-4777-8777-777777777777",
      invitationUrl: "https://hone.care/waitlist/invitation/TOKEN-TWO",
      transport: second.transport,
    });
    expect(second.calls[0].idempotencyKey).not.toBe(first.calls[0].idempotencyKey);
    expect(second.calls[0].payload.text).not.toBe(first.calls[0].payload.text);
    expect(first.calls[0].payload.text).toContain("TOKEN-ONE");
    expect(second.calls[0].payload.text).toContain("TOKEN-TWO");
  });

  it("CONTROL E: Delivery cannot reconstruct an invitation URL — it must be given one", () => {
    const raw = readFileSync(
      join(process.cwd(), "lib/waitlist/delivery/send.ts"),
      "utf8",
    );
    const code = raw
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    expect(code).not.toMatch(/token_hash/);
    expect(code).not.toMatch(/new_client_waitlist_invitations/);
    expect(code).not.toMatch(/createClient|supabase/i);
    expect(code).toMatch(/invitationUrl:\s*string/);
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
          return attempts.length === 1
            ? { data: null, error: { name: "concurrent_idempotent_requests" } }
            : ACCEPTED;
        },
      },
    };

    const out = await sendWaitlistInvitationEmail({
      studio,
      invitationId: INVITATION_ID,
      recipientEmail: RECIPIENT,
      invitationUrl: URL,
      ...INV_BASE,
      transport,
    });

    expect(attempts).toHaveLength(2);
    expect(attempts[1].key).toBe(attempts[0].key);
    expect(attempts[1].payload).toBe(attempts[0].payload);
    expect(attempts[1].payload.text).toContain("America/Toronto");
    expect(attempts[1].payload.text).not.toContain("Asia/Tokyo");
    expect(out.disposition.delivered).toBe("yes");
  });

  it("bounded at ONE retry — there is deliberately no loop", async () => {
    const attempts: unknown[] = [];
    const transport: IdempotentEmailTransport = {
      emails: {
        send: async (p) => {
          attempts.push(p);
          return { data: null, error: { name: "concurrent_idempotent_requests" } };
        },
      },
    };
    const out = await sendWaitlistInvitationEmail({
      studio: STUDIO,
      invitationId: INVITATION_ID,
      recipientEmail: RECIPIENT,
      invitationUrl: URL,
      ...INV_BASE,
      transport,
    });
    expect(attempts).toHaveLength(2);
    expect(out.disposition.delivered).toBe("unknown");
    expect(out.disposition.sameEventRetryAllowed).toBe(false);
  });
});

describe("recovery is DELIVERY-KIND aware", () => {

  it("a failed PROOF send asks for a new CHALLENGE, never an invitation reissue", async () => {
    const { transport } = recordingTransport({
      data: null,
      error: { name: "validation_error" },
    });
    const now = new Date("2026-09-07T12:00:00.000Z");
    const out = await sendWaitlistRecipientProofEmail({
      studio: STUDIO,
      invitationId: INVITATION_ID,
      challengeId: CHALLENGE_ID,
      recipientEmail: RECIPIENT,
      code: "H4K2QF7P",
      issuedAt: now,
      expiresAt: new Date(now.getTime() + 20 * 60_000),
      action: "book",
      now,
      transport,
    });
    expect(out.disposition.recovery).toBe("mint_new_challenge");
    expect(out.disposition.recovery).not.toBe("reissue_invitation");
    expect(out.disposition.sameEventRetryAllowed).toBe(false);
  });

  it("a failed INVITATION send asks for a reissue", async () => {
    const { transport } = recordingTransport({
      data: null,
      error: { name: "validation_error" },
    });
    const out = await sendWaitlistInvitationEmail({
      studio: STUDIO,
      invitationId: INVITATION_ID,
      recipientEmail: RECIPIENT,
      invitationUrl: URL,
      ...INV_BASE,
      transport,
    });
    expect(out.disposition.recovery).toBe("reissue_invitation");
  });

  it("a PRE-SEND refusal on the proof path also stays challenge-scoped", async () => {
    const { transport, calls } = recordingTransport(ACCEPTED);
    const now = new Date("2026-09-07T12:00:00.000Z");
    const out = await sendWaitlistRecipientProofEmail({
      studio: STUDIO,
      invitationId: INVITATION_ID,
      challengeId: CHALLENGE_ID,
      recipientEmail: RECIPIENT,
      code: "H4K2QF7P",
      issuedAt: now,
      expiresAt: new Date(now.getTime() + 99 * 60_000), // over the requested window
      action: "book",
      now,
      transport,
    });
    expect(calls).toHaveLength(0);
    expect(out.disposition.recovery).toBe("mint_new_challenge");
  });

  it("a DELIVERED send needs no recovery, whichever kind it is", () => {
    for (const kind of ["invitation", "recipient_proof"] as const) {
      const d = classifyDelivery({ status: "accepted", messageId: "m" }, kind);
      expect(d.recovery).toBe("none");
    }
  });

  it("recoveryForKind is the single mapping, so the two cannot drift", () => {
    expect(recoveryForKind("invitation")).toBe("reissue_invitation");
    expect(recoveryForKind("recipient_proof")).toBe("mint_new_challenge");
    expect(terminalScopeForKind("invitation")).toBe("invitation");
    expect(terminalScopeForKind("recipient_proof")).toBe("challenge");
  });

  it("EVERY non-delivered outcome advises the recovery of its own kind", () => {
    const outcomes: SendOutcomeShape[] = [
      { status: "ambiguous", reason: "timeout" },
      { status: "ambiguous", reason: "concurrent" },
      { status: "ambiguous", reason: "no_message_id" },
      { status: "rejected", code: "validation_error" },
      { status: "rejected", code: PROVIDER_KEY_BOUND_TO_OTHER_BYTES },
      { status: "rejected", code: null },
    ];
    for (const o of outcomes) {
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
  const NOW = new Date("2026-09-08T12:00:00.000Z");

  async function proofRefusedFor(expiresAt: Date) {
    const r = recordingTransport(ACCEPTED);
    const out = await sendWaitlistRecipientProofEmail({
      studio: STUDIO,
      invitationId: INVITATION_ID,
      challengeId: CHALLENGE_ID,
      recipientEmail: RECIPIENT,
      code: "H4K2QF7P",
      issuedAt: NOW,
      expiresAt,
      action: "book",
      now: NOW,
      transport: r.transport,
    });
    return { out, calls: r.calls };
  }

  it("an OVERLONG challenge spends the challenge, and says so about the challenge", async () => {
    const { out, calls } = await proofRefusedFor(new Date(NOW.getTime() + 99 * 60_000));
    expect(calls).toHaveLength(0);
    expect(out.disposition.terminalScope).toBe("challenge");
    expect(out.disposition.recovery).toBe("mint_new_challenge");
    expect(out.disposition.recovery).not.toBe("reissue_invitation");
  });

  it("an EXPIRED challenge is the same shape — challenge, never invitation", async () => {
    const { out } = await proofRefusedFor(new Date(NOW.getTime() - 1));
    expect(out.disposition.terminalScope).toBe("challenge");
    expect(out.disposition.recovery).toBe("mint_new_challenge");
  });

  it("an EXPIRED INVITATION spends the invitation", async () => {
    const { transport } = recordingTransport(ACCEPTED);
    const out = await sendWaitlistInvitationEmail({
      studio: STUDIO,
      invitationId: INVITATION_ID,
      recipientEmail: RECIPIENT,
      invitationUrl: URL,
      issuedAt: INV_ISSUED,
      expiresAt: new Date(INV_ISSUED.getTime() + 1_000),
      now: new Date(INV_ISSUED.getTime() + 2_000),
      transport,
    });
    expect(out.disposition.terminalScope).toBe("invitation");
    expect(out.disposition.recovery).toBe("reissue_invitation");
  });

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

  it("an AMBIGUOUS outcome finishes NOTHING, whichever kind it is", () => {
    for (const kind of ["invitation", "recipient_proof"] as const) {
      for (const reason of ["timeout", "concurrent", "no_message_id"] as const) {
        const d = classifyDelivery({ status: "ambiguous", reason }, kind);
        expect(d.terminalScope, `${kind}/${reason}`).toBe("none");
        expect(d.delivered).toBe("unknown");
        expect(d.recovery).toBe(
          kind === "invitation" ? "reissue_invitation" : "mint_new_challenge",
        );
        expect(d.mayInvalidateChallenge).toBe(false);
      }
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

  it("the source uses a satisfies-checked table, not a conditional", () => {
    const src = readFileSync(
      join(process.cwd(), "lib/waitlist/delivery/policy.ts"),
      "utf8",
    );
    expect(src).toMatch(/satisfies Record<DeliveryKind, DeliveryRecovery>/);
    expect(src).toMatch(/satisfies Record<DeliveryKind, TerminalScope>/);
    expect(src).not.toMatch(/kind === "invitation" \?/);
  });
});

describe("a FUTURE-ISSUED proof challenge is refused before any send", () => {
  const NOW = new Date("2026-09-08T12:00:00.000Z");

  async function proofIssuedAt(issuedAt: Date) {
    const r = recordingTransport(ACCEPTED);
    const out = await sendWaitlistRecipientProofEmail({
      studio: STUDIO,
      invitationId: INVITATION_ID,
      challengeId: CHALLENGE_ID,
      recipientEmail: RECIPIENT,
      code: "H4K2QF7P",
      issuedAt,
      expiresAt: new Date(issuedAt.getTime() + 20 * 60_000),
      action: "book",
      now: NOW,
      transport: r.transport,
    });
    return { out, calls: r.calls };
  }

  it("performs ZERO provider calls and spends nothing", async () => {
    const { out, calls } = await proofIssuedAt(new Date(NOW.getTime() + 5_000));
    expect(calls).toHaveLength(0);
    expect(out.disposition.reason).toBe("rejected_challenge_clock_disagreement");
    expect(out.disposition.terminalScope).toBe("none");
    expect(out.disposition.recovery).toBe("retry_same_event_after_clock_catchup");
    expect(out.disposition.sameEventRetryAllowed).toBe(true);
    expect(out.disposition.mayMutateLifecycle).toBe(false);
  });

  it("matches the invitation path — the same skew, the same answer", async () => {
    const proof = await proofIssuedAt(new Date(NOW.getTime() + 1));
    const inv = recordingTransport(ACCEPTED);
    const invOut = await sendWaitlistInvitationEmail({
      studio: STUDIO,
      invitationId: INVITATION_ID,
      recipientEmail: RECIPIENT,
      invitationUrl: URL,
      issuedAt: new Date(NOW.getTime() + 1),
      expiresAt: new Date(NOW.getTime() + 3_600_000),
      now: NOW,
      transport: inv.transport,
    });
    expect(inv.calls).toHaveLength(0);
    expect(proof.out.disposition.recovery).toBe(invOut.disposition.recovery);
    expect(proof.out.disposition.terminalScope).toBe(invOut.disposition.terminalScope);
    expect(proof.out.disposition.sameEventRetryAllowed).toBe(
      invOut.disposition.sameEventRetryAllowed,
    );
  });

  it("issuedAt == now still sends — only a FUTURE mint is refused", async () => {
    const { calls } = await proofIssuedAt(NOW);
    expect(calls).toHaveLength(1);
  });
});

describe("an ambiguous first attempt is never erased by its retry", () => {

  function twoAttempts(
    second: Awaited<ReturnType<IdempotentEmailTransport["emails"]["send"]>>,
  ) {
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

  const NOW = new Date("2026-09-08T12:00:00.000Z");
  async function proofWith(
    second: Awaited<ReturnType<IdempotentEmailTransport["emails"]["send"]>>,
  ) {
    const { transport, calls } = twoAttempts(second);
    const out = await sendWaitlistRecipientProofEmail({
      studio: STUDIO,
      invitationId: INVITATION_ID,
      challengeId: CHALLENGE_ID,
      recipientEmail: RECIPIENT,
      code: "H4K2QF7P",
      issuedAt: NOW,
      expiresAt: new Date(NOW.getTime() + 20 * 60_000),
      action: "book",
      now: NOW,
      transport,
    });
    return { out, calls };
  }

  it("a REJECTED retry leaves the send ambiguous, and the challenge intact", async () => {
    const { out, calls } = await proofWith({
      data: null,
      error: { name: "validation_error" },
    });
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

  it("a FIRST-attempt rejection is still definitive — nothing was in flight", async () => {
    const { transport, calls } = recordingTransport({
      data: null,
      error: { name: "validation_error" },
    });
    const out = await sendWaitlistRecipientProofEmail({
      studio: STUDIO,
      invitationId: INVITATION_ID,
      challengeId: CHALLENGE_ID,
      recipientEmail: RECIPIENT,
      code: "H4K2QF7P",
      issuedAt: NOW,
      expiresAt: new Date(NOW.getTime() + 20 * 60_000),
      action: "book",
      now: NOW,
      transport,
    });
    expect(calls).toHaveLength(1);
    expect(out.disposition.delivered).toBe("no");
    expect(out.disposition.mayInvalidateChallenge).toBe(true);
  });

  it("the invitation path behaves identically", async () => {
    const { transport, calls } = twoAttempts({
      data: null,
      error: { name: "validation_error" },
    });
    const out = await sendWaitlistInvitationEmail({
      studio: STUDIO,
      invitationId: INVITATION_ID,
      recipientEmail: RECIPIENT,
      invitationUrl: URL,
      ...INV_BASE,
      transport,
    });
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

  it("no AMBIGUOUS outcome authorizes it, whichever kind", () => {
    for (const kind of ["invitation", "recipient_proof"] as const) {
      for (const reason of ["timeout", "concurrent", "no_message_id"] as const) {
        expect(
          classifyDelivery({ status: "ambiguous", reason }, kind).mayInvalidateChallenge,
        ).toBe(false);
      }
    }
  });

  it("it is never true where no send was attempted", () => {
    expect(terminalRefusal("x", "invitation").mayInvalidateChallenge).toBe(false);
    expect(terminalRefusal("x", "recipient_proof").mayInvalidateChallenge).toBe(false);
    expect(retryableRefusal("x").mayInvalidateChallenge).toBe(false);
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

  it("providerAttempted is false for EVERY pre-send refusal", () => {
    expect(terminalRefusal("x", "invitation").providerAttempted).toBe(false);
    expect(terminalRefusal("x", "recipient_proof").providerAttempted).toBe(false);
    expect(retryableRefusal("x").providerAttempted).toBe(false);
    for (const code of LOCAL_REFUSAL_CODES) {
      expect(classifyDelivery({ status: "rejected", code }, "invitation").providerAttempted)
        .toBe(false);
    }
    expect(classifyDelivery({ status: "accepted", messageId: "m" }, "invitation").providerAttempted).toBe(true);
    expect(classifyDelivery({ status: "ambiguous", reason: "timeout" }, "invitation").providerAttempted).toBe(true);
    expect(classifyDelivery({ status: "rejected", code: "validation_error" }, "invitation").providerAttempted).toBe(true);
  });

  it("the end-to-end path: an unusable recipient reaches no provider", async () => {
    let called = false;
    const now = new Date("2026-09-08T12:00:00.000Z");
    const out = await sendWaitlistRecipientProofEmail({
      studio: STUDIO,
      invitationId: INVITATION_ID,
      challengeId: CHALLENGE_ID,
      recipientEmail: "not-an-email",
      code: "H4K2QF7P",
      issuedAt: now,
      expiresAt: new Date(now.getTime() + 20 * 60_000),
      action: "book",
      now,
      transport: { emails: { send: async () => { called = true; return ACCEPTED; } } },
    });
    expect(called).toBe(false);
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

  it("the transport still routes its pre-send refusals through the constructor", () => {
    const raw = readFileSync(
      join(process.cwd(), "lib/email/new-client-waitlist-send.ts"),
      "utf8",
    );
    const code = raw
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    expect([...code.matchAll(/localRefusal\("/g)]).toHaveLength(
      LOCAL_REFUSAL_CODES.length,
    );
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
    const now = new Date("2026-09-08T12:00:00.000Z");
    const out = await sendWaitlistRecipientProofEmail({
      studio: STUDIO,
      invitationId: INVITATION_ID,
      challengeId: CHALLENGE_ID,
      recipientEmail: RECIPIENT,
      code: "H4K2QF7P",
      issuedAt: now,
      expiresAt: new Date(now.getTime() + 20 * 60_000),
      action: "book",
      now,
      transport: { emails: { send: async () => ({ data: null, error: { name: leaky } }) } },
    });
    expect(out.log.disposition).toBe("rejected_unrecognized_provider_error");
    const serialized = JSON.stringify(out.log);
    expect(serialized).not.toContain("prospect@example.test");
    expect(serialized).not.toContain("SECRET");
    expect(serialized).not.toContain("https://");
  });

  it("isLocalRefusalCode is what the policy uses — no second membership test", () => {
    const policy = readFileSync(
      join(process.cwd(), "lib/waitlist/delivery/policy.ts"),
      "utf8",
    );
    expect(policy).toMatch(/isLocalRefusalCode/);
    expect(policy).not.toMatch(/LOCAL_REFUSAL_CODES\.(has|includes)/);
    expect(policy).not.toMatch(/const LOCAL_REFUSAL_CODES\s*[:=]/);
  });
});

describe("the policy module stays free of transport side effects", () => {

  it("policy.ts reaches neither the transport nor the email client", () => {
    const src = readFileSync(
      join(process.cwd(), "lib/waitlist/delivery/policy.ts"),
      "utf8",
    );
    const imports = [...src.matchAll(/^import[^;]*?from\s+"([^"]+)"/gm)].map((m) => m[1]);
    expect(imports).not.toContain("@/lib/email/new-client-waitlist-send");
    expect(imports).not.toContain("@/lib/email/client");
    expect(imports).toContain("@/lib/email/send-refusals");
  });

  it("the taxonomy module imports NOTHING, so it can never carry a side effect", () => {
    const raw = readFileSync(
      join(process.cwd(), "lib/email/send-refusals.ts"),
      "utf8",
    );
    const code = raw
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    expect(code).not.toMatch(/^\s*import\s/m);
    expect(code).not.toMatch(/require\(/);
    expect(code).not.toMatch(/process\.env/);
    expect(code).not.toMatch(/server-only/);
  });

  it("the codes still have ONE owner — no second copy anywhere", () => {
    const taxonomy = readFileSync(
      join(process.cwd(), "lib/email/send-refusals.ts"),
      "utf8",
    );
    const policy = readFileSync(
      join(process.cwd(), "lib/waitlist/delivery/policy.ts"),
      "utf8",
    );
    const transport = readFileSync(
      join(process.cwd(), "lib/email/new-client-waitlist-send.ts"),
      "utf8",
    );
    expect(taxonomy).toMatch(/export const LOCAL_REFUSAL_CODES/);
    for (const src of [policy, transport]) {
      expect(src).not.toMatch(/const LOCAL_REFUSAL_CODES\s*[:=]/);
    }
    expect([...LOCAL_REFUSAL_CODES].sort()).toEqual([
      "invalid_recipient",
      "missing_event_scope",
      "missing_tenant_scope",
      "not_configured",
    ]);
  });
});
