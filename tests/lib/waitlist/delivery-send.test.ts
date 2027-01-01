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

// The email subject sweep appends a per-event reference (lib/email/subject-reference.ts):
// the wording below is unchanged, and the reference is checked for its shape.
const SUBJECT_REF = / · Ref [2-9A-HJKMNP-Z]{6}$/;
function withoutRef(subject: string): string {
  expect(subject).toMatch(SUBJECT_REF);
  return subject.replace(SUBJECT_REF, "");
}

// WAIT DELIVERY-01. Every send below goes through an INJECTED transport that
// records its arguments and returns a canned result. Nothing in this file can
// reach a provider: the real client is never constructed, because `transport`
// is always supplied.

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
// 0189 mints invitations in hours (p_ttl_hours default 72). The MINTED window is
// what the email advertises, so it cannot drift between retries.
const INV_ISSUED = new Date("2026-09-07T12:00:00.000Z");
const INV_EXPIRES = new Date(INV_ISSUED.getTime() + 72 * 3_600_000);
// Frozen with the invitation, never re-read from mutable studio state.
// Inside the provider's idempotency retention, so the key still deduplicates.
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
    // UNCHANGED BY THE P1 TRUST FIX. The studio is named in the SUBJECT and
    // BODY now, but the HEADERS stay on Hone's platform identity: sending as
    // a studio domain Hone does not authenticate, and routing replies to an
    // address nothing has verified belongs to that studio, is a separate
    // sender-contract question. This assertion is the pin that keeps the two
    // decisions apart.
    expect(calls[0].payload.from).toBe("Hone <hello@hone.care>");
    expect(calls[0].payload.replyTo).toBeUndefined();
    expect(calls[0].payload.to).toBe(RECIPIENT);
  });

  it("P1: the SUBJECT the provider receives names the studio, before any click", async () => {
    // The wiring proof: `studios.name` reaches the provider payload, not just
    // the template. A prospect scanning an inbox sees who is writing without
    // opening anything, which is the defect this fixes.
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
    // And in the body, ahead of the link, in both renderings.
    for (const body of [calls[0].payload.text, calls[0].payload.html]) {
      expect(body).toContain("Willow Electrolysis has invited you to book.");
      expect(body.indexOf("Willow Electrolysis")).toBeLessThan(body.indexOf(URL));
    }
    // The retired copy is gone: identity is no longer deferred to the click.
    expect(calls[0].payload.text).not.toContain("which studio is offering");
  });

  it("P1: a studio with no name still sends, on the unidentified copy", async () => {
    // `DeliveryStudio.name` is optional. A missing name is a data defect, not
    // a reason to refuse an invitation — and not a reason to render
    // "...consultation with ".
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
    // Deliberate scope reduction. postcare_contact_email and owner_email are
    // both mutable, so either in Reply-To reintroduces the same-key /
    // different-payload trap the platform identity exists to close.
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
    // 0188 keeps invitations in a child table precisely because an entry can be
    // invited, expire, be requeued and be invited AGAIN. Two cycles render
    // identical bytes for the same studio; without the invitation in the key
    // the provider replays the first response and the second invitation reports
    // accepted while nobody received it.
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
  // The mint instant. With expiresAt it gives the AUTHORISED WINDOW the email
  // advertises, which must not drift between attempts under one key.
  const ISSUED = NOW;

  it("scopes the idempotency key to the CHALLENGE", async () => {
    // Two challenges normally differ in their code and therefore in their
    // bytes. Relying on that would make correctness an accident of the
    // alphabet, and a short code space makes a repeat genuinely possible.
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
      // Deliberately NOT the target: the database is the owner and the copy
      // must describe the window it actually granted.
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
    expect(calls).toHaveLength(0); // nothing was transmitted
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
      // A LEGITIMATE 20-minute mint, checked after its window ran out. The
      // earlier fixture had the expiry before the mint, which is a different
      // fault (a broken minter) and now reports as such.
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
    // The in-flight request was never cancelled and may still be accepted.
    // Killing the challenge would strand a code the recipient is about to type.
    for (const reason of ["timeout", "concurrent", "no_message_id"] as const) {
      const d = classifyDelivery({ status: "ambiguous", reason }, "invitation");
      expect(d.delivered).toBe("unknown");
      expect(d.mayInvalidateChallenge).toBe(false);
      expect(d.sameEventRetryAllowed).toBe(false);
      expect(d.mayMutateLifecycle).toBe(false);
    }
  });

  it("a definite PROOF refusal may invalidate the challenge", () => {
    // Kind matters here, and did not used to: only a proof send has a challenge
    // in hand. The invitation case is asserted separately below.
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
  // An earlier revision collapsed these and enforced "<= 30 minutes" over the
  // challenge. That was wrong twice over: 30 is not the challenge's bound, and
  // the challenge is not the object that bound governs. These assertions exist
  // to keep them apart, because the numbers are close enough to re-merge by
  // accident and nothing else in the stack would notice.

  it("Delivery REQUESTS a 20-minute challenge — a product target, not a law", () => {
    expect(PROOF_CHALLENGE_TTL_TARGET_MINUTES).toBe(20);
  });

  it("the 30-minute figure belongs to the mutation CAPABILITY, and is never enforced here", () => {
    expect(MUTATION_CAPABILITY_TTL_CEILING_MINUTES).toBe(30);
    // The load-bearing half. `completeRecipientProof` mints the capability;
    // this module delivers the challenge that precedes one and must not compare
    // anything against a bound it does not own. If the guard ever starts
    // accepting a 30-minute challenge, the two have been re-conflated.
    const now = new Date("2026-09-07T12:00:00.000Z");
    const at = (m: number) => new Date(now.getTime() + m * 60_000);
    expect(
      challengeMailability(now, at(MUTATION_CAPABILITY_TTL_CEILING_MINUTES), now).mailable,
    ).toBe(false);
    expect(challengeMailability(now, at(25), now).mailable).toBe(false);
  });

  it("the capability ceiling is not mechanically established in this repository", () => {
    // Recorded from the operator's statement of in-flight B1.5c work, not from
    // source. Stated as a fact about EVIDENCE so a later reader does not treat
    // the constant as repo-verified: no proof-challenge or capability TTL
    // exists under supabase/migrations/** at this SHA. Re-read it from the
    // migration that lands B1.5c before relying on it.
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
    // The reproduction, inverted. A 30-minute mint delivered ten minutes late
    // has twenty minutes remaining and USED TO PASS, because the guard compared
    // against `now`. The contract is about what was minted.
    const issued = new Date("2026-09-07T12:00:00.000Z");
    const sentLate = new Date(issued.getTime() + 10 * 60_000);
    const expires30 = new Date(issued.getTime() + 30 * 60_000);
    const verdict = challengeMailability(issued, expires30, sentLate);
    expect(verdict.mailable).toBe(false);
    expect(verdict).toMatchObject({ reason: "minted_window_exceeds_request" });
  });

  it("P2-A: an elapsed challenge is refused SEPARATELY from an overlong one", () => {
    // Distinct reasons, because the causes and the fixes differ: one is a
    // defect in the minter, the other is ordinary lateness.
    const issued = new Date("2026-09-07T12:00:00.000Z");
    const ok = new Date(issued.getTime() + 20 * 60_000);
    const after = new Date(issued.getTime() + 21 * 60_000);
    expect(challengeMailability(issued, ok, after)).toMatchObject({
      mailable: false,
      reason: "already_elapsed",
    });
  });

  it("P2-A: a stale send is refused so the copy cannot claim a false window", () => {
    // The email advertises the MINTED window because the key carries no payload
    // digest. That sentence stops being true as the gap grows, so rather than
    // let the copy lie, a stale send is refused and the caller mints again.
    const issued = new Date("2026-09-07T12:00:00.000Z");
    const ok = new Date(issued.getTime() + 20 * 60_000);
    const late = new Date(
      issued.getTime() + (PROOF_SEND_MAX_DELAY_AFTER_MINT_SECONDS + 1) * 1_000,
    );
    expect(challengeMailability(issued, ok, late)).toMatchObject({
      mailable: false,
      reason: "stale_since_mint",
    });
    // Just inside the tolerance still sends.
    const punctual = new Date(issued.getTime() + 5_000);
    expect(challengeMailability(issued, ok, punctual).mailable).toBe(true);
  });

  it("the invitation retains an absolute, explicitly labelled UTC fallback", () => {
    const exp = new Date("2026-09-10T17:00:00.000Z");
    const label = invitationExpiryLabel(exp);
    expect(label).toContain("September 10, 2026");
    expect(label).toContain("UTC");
    expect(label).not.toMatch(/\bdays?\b/); // no duration wording at all
    expect(invitationExpiryLabel(exp)).toBe(label);
  });

  it("rounds the advertised window DOWN", () => {
    // Advertising longer than the truth is the failure that matters: the
    // recipient trusts the sentence and finds a dead code.
    const t0 = new Date("2026-09-07T12:00:00.000Z");
    expect(proofWindowMinutes(t0, new Date(t0.getTime() + 119_000))).toBe(1);
    expect(proofWindowMinutes(t0, new Date(t0.getTime() - 1))).toBe(0);
  });
});

describe("the rate-limit policy has ONE source", () => {
  // Found in review. An earlier revision exported PROOF_REQUEST_LIMITS here,
  // called it the single source, and hard-coded a second copy inside the
  // limiter — so the export was decorative and production obeyed only the
  // copy. Changing the "policy" would have left the old limits enforced with
  // nothing failing. CLAUDE.md §3 names this: there is deliberately no second
  // competing map.
  //
  // A source-contract test is the right shape: the property is "no second
  // declaration exists", which is exactly the architectural-tripwire case
  // ENGINEERING_STANDARDS describes, and it cannot be proved by calling the
  // limiter without an Upstash backend.
  const LIMITER_SRC = readFileSync(
    join(process.cwd(), "lib/rate-limit/public.ts"),
    "utf8",
  );

  it("the limiter declares no competing copy", () => {
    // The specific defect: a local const holding the same numbers.
    expect(LIMITER_SRC).not.toMatch(/const\s+WAITLIST_PROOF_LIMITS\s*=/);
    // And no second declaration of the shared name either.
    expect(LIMITER_SRC).not.toMatch(/const\s+PROOF_REQUEST_LIMITS\s*=/);
  });

  it("the policy numbers are the ones the limiter will use", () => {
    expect(PROOF_REQUEST_LIMITS.invitation).toEqual({ limit: 3, window: "15 m" });
    expect(PROOF_REQUEST_LIMITS.ip).toEqual({ limit: 10, window: "1 h" });
    // Pinned so a change to the policy is a deliberate edit here too, not a
    // silent drift — and the limiter reads these exact values by import.
    expect(LIMITER_SRC).toContain("PROOF_REQUEST_LIMITS[dimension]");
  });
});

describe("P2-B: one invitation event, one idempotency key", () => {
  it("the key does NOT move when the same invitation is retried later", async () => {
    // The reproduction, inverted. `expiresInPhrase` used to be remaining time,
    // so a retry a day later rendered "2 days" instead of "3 days", changed the
    // payload, changed the payload-derived key, and let the provider send a
    // SECOND invitation for one spot.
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
    // And the rendered body is identical, which is what makes that true.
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
    // A payload-digest key ends in 64 hex characters. This one must not.
    expect(key).not.toMatch(/\/[0-9a-f]{64}$/);
    expect(key).not.toContain("RAWTOKEN");
  });

  it("a DIFFERENT invitation cycle still gets a different key", async () => {
    // The property the event scope exists for: an entry can be invited, expire,
    // be requeued and be invited again, and the second cycle must not replay
    // the first send's response.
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
    // The two properties together, because fixing either alone regresses the
    // other: a truthful relative phrase drifts and moves the key; a stable
    // relative phrase holds the key and goes false.
    const a = recordingTransport(ACCEPTED);
    const b = recordingTransport(ACCEPTED);
    const args = {
      studio: STUDIO,
      invitationId: INVITATION_ID,
      recipientEmail: RECIPIENT,
      invitationUrl: URL,
      ...INV_BASE,
    };
    // First attempt, then a retry a full day later. Nothing in the call
    // conveys "now", which is precisely why the copy cannot go stale.
    await sendWaitlistInvitationEmail({ ...args, transport: a.transport });
    await sendWaitlistInvitationEmail({ ...args, transport: b.transport });

    expect(a.calls[0].idempotencyKey).toBe(b.calls[0].idempotencyKey);
    expect(a.calls[0].payload.text).toBe(b.calls[0].payload.text);

    // The statement is an absolute instant, so it is as true on the retry as on
    // the first attempt. A relative phrase is what could not survive this.
    expect(a.calls[0].payload.text).toContain("This invitation expires ");
    expect(a.calls[0].payload.text).not.toMatch(/expires in \d+ (day|hour)/);
    expect(a.calls[0].payload.text).toContain("September 10, 2026");
  });
});

describe("STABLE PAYLOAD: what the event-only key actually requires", () => {
  // ==========================================================================
  // THE RULE THIS BLOCK REPLACES, AND WHY IT WAS RETIRED
  // ==========================================================================
  //
  // This block previously asserted that the payload was BYTE-IDENTICAL across a
  // studio rename, and the invitation email therefore carried no studio name at
  // all. A real prospect could not tell who was inviting them until after
  // clicking an unfamiliar link, which is the shape of a phishing message. The
  // P1 ruling is that the studio must be identifiable before any click.
  //
  // The retired rule was an idempotency argument, so it was re-checked rather
  // than overruled. It ran: this send passes `payloadCarriesSecret`, so the key
  // is event-only and carries no payload digest; therefore the payload must be
  // a pure function of the invitation, or two attempts under one key render
  // different bytes and the provider answers `invalid_idempotent_request`.
  //
  // The premise that fails is "two attempts". Different bytes under one key
  // need a SECOND INVOCATION holding the same invitation id, and send.ts
  // forbids it: the raw token is never persisted, there is no resend
  // operation, `sameEventRetryAllowed` is the literal `false`, and a reissue
  // mints a NEW invitation id and therefore a new key. The only permitted
  // retry stays inside one invocation and reuses the same in-memory payload.
  //
  // send.ts already accepts a strictly larger version of the same exposure —
  // "a deployment can change the template, FROM_ADDRESS or URL construction" —
  // and closes it with this same law. And the sibling PROOF send already
  // carries the studio name under the identical event-only key shape.
  //
  // So the property that actually has to hold is not "bytes never move when
  // studio state moves". It is the three below.

  it("ONE INVOCATION = ONE PAYLOAD: the key is fixed by the invitation, not the bytes", async () => {
    // Same invitation id, same studio: same key and byte-identical payload.
    // This is the retry the provider is asked to replay.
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
    // And it now identifies the studio, which is the whole point of the change.
    expect(a.calls[0].payload.subject).toContain("Willow Electrolysis");
  });

  it("THE KEY DOES NOT MOVE WHEN THE STUDIO IS RENAMED — only the body does", async () => {
    // The precise shape of the residual exposure, asserted rather than
    // hand-waved. A rename changes the rendered bytes; it does NOT change the
    // key, because the key is (namespace, studioId, invitationId).
    //
    // That combination is only reachable from a second invocation for one
    // invitation id, which the sender's own law forbids — and the
    // reachability half is proved at the call site, not here. What this test
    // pins is that renaming moves nothing the key is derived from, so no
    // rename can ever split one invitation across two provider requests.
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

    // The key is untouched by every mutable studio field.
    expect(after.calls[0].idempotencyKey).toBe(before.calls[0].idempotencyKey);
    // The From header is untouched too: branding stayed out of the headers.
    expect(after.calls[0].payload.from).toBe(before.calls[0].payload.from);
    expect(after.calls[0].payload.replyTo).toBeUndefined();
    expect(before.calls[0].payload.replyTo).toBeUndefined();
    // The body DID move, and that is the intended behaviour now.
    expect(after.calls[0].payload.subject).not.toBe(before.calls[0].payload.subject);
    expect(after.calls[0].payload.subject).toContain("Willow Electrolysis & Skin");
  });

  it("the invitation renders the server-resolved studio timezone", async () => {
    // One delivery event is rendered once; its bounded retry reuses that payload.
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
  // A SHORT-LIVED invitation, deliberately. The default 72-hour fixture puts
  // every instant near its expiry far outside the provider's 24-hour
  // idempotency retention, so the window guard would fire first and the expiry
  // boundary would never be reached. 0189 clamps p_ttl_hours to 1..168, so a
  // one-hour invitation is a legal mint and isolates the boundary under test.
  const SHORT_ISSUED = new Date("2026-09-07T12:00:00.000Z");
  const SHORT_EXPIRES = new Date(SHORT_ISSUED.getTime() + 3_600_000);
  const at = (ms: number) => new Date(SHORT_EXPIRES.getTime() + ms);

  it("invitationIsLive: future => true, exactly now => false, past => false", () => {
    // The pure boundary, keyed on the same expiry the send path uses. Strictly
    // greater than: a boundary that leaks by a millisecond is one nobody can
    // reason about.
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
    // Under the one-shot law a provider attempt consumes the raw token whatever
    // the answer, so the invitation cannot be sent again and the recovery is a
    // reissue. What distinguishes it from an expiry is the REASON, not the
    // remedy.
    const d = classifyDelivery({ status: "rejected", code: "validation_error" }, "invitation");
    expect(d.terminalScope).toBe("invitation");
    expect(d.recovery).toBe("reissue_invitation");
    expect(d.sameEventRetryAllowed).toBe(false);
  });
});

describe("P2: no send outside the provider's idempotency retention", () => {
  it("refuses a retry the key can no longer deduplicate", async () => {
    // Past the provider's retention the key is just a header: presenting it
    // again submits a FRESH email. Reachable in practice — invitations default
    // to 72 hours, the absolute copy exists so a late retry still reads right,
    // and every disposition permits a resend. Deduplicating beyond it needs a
    // durable local delivery record, which is schema and out of this lane, so
    // the send is refused rather than issued on a hope.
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
    expect(calls).toHaveLength(0); // nothing was transmitted
    expect(out.disposition.delivered).toBe("no");
    expect(out.disposition.reason).toBe("rejected_outside_provider_idempotency_window");
    // Terminal for the same reason as expiry: `now - issuedAt` only grows, so
    // no later attempt at THIS invitation falls back inside the window.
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
  // A database clock a millisecond ahead of the application clock made
  // `now - issuedAt` negative, which the old boolean answered "false" — the
  // same answer it gave a genuinely stale invitation. So a perfectly good
  // invitation was reported permanently undeliverable, and the caller was told
  // to discard it. REPRODUCED at d53dcd35 before this split.
  //
  // No tolerance window is introduced. A skew allowance would be a second
  // number to justify and would silently accept genuinely-future timestamps up
  // to its size; classifying the case tells the caller what is wrong and that
  // waiting fixes it.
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
    // The property that makes it retryable rather than terminal: nothing about
    // the invitation changed, only the clock.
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
    // NOTHING is spent — not the invitation, not a challenge — and the recovery
    // needs no new object: the request has not ended and the caller still holds
    // the token. Prescribing a reissue here would discard a valid invitation
    // over a millisecond of skew, and a fresh row would meet the same skew.
    expect(out.disposition.terminalScope).toBe("none");
    expect(out.disposition.recovery).toBe("retry_same_event_after_clock_catchup");
    expect(out.disposition.recovery).not.toBe("reissue_invitation");
    // NO provider call occurred, so the one-shot rule does not apply here and
    // the SAME event may be attempted again once now >= issuedAt.
    expect(out.disposition.sameEventRetryAllowed).toBe(true);
    // Waiting is the remedy, so nothing about the invitation may be retired.
    expect(out.disposition.mayInvalidateChallenge).toBe(false);
    expect(out.disposition.mayMutateLifecycle).toBe(false);
  });

  it("an EXPIRED invitation stays terminal even when the clock disagrees", async () => {
    // Expiry is checked first and independently: a skewed clock must not
    // upgrade a dead invitation into something worth retrying.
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
  // The product law, made mechanical. 0193 mints the invitation id and the raw
  // token exactly once and hands the token straight to Delivery in the same
  // request. The token is never persisted, so once the send returns nothing can
  // reconstruct the email — there is no supported "send this invitation again
  // later" operation. A later operator "Resend" is a REISSUE: new invitation,
  // new token, new key, new delivery event.
  //
  // This closes the payload-bytes finding at the contract rather than with a
  // persisted email ledger. A deploy that changes the template can only produce
  // same-key/different-bytes if a SECOND invocation possesses the OLD raw
  // token, and no such invocation exists.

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
    // Recovery is a reissue, weighed by the caller against a possible duplicate.
    expect(out.disposition.recovery).toBe("reissue_invitation");
    expect(out.disposition.mayMutateLifecycle).toBe(false);
  });

  it("NO outcome that reached the provider authorizes a same-event retry", () => {
    // The one-shot law, stated where it actually applies: once a provider call
    // has been made the raw token is consumed and provider truth may be
    // ambiguous, so the event cannot be repeated. The single exception is a
    // PRE-SEND clock disagreement, where no call occurred and nothing is spent
    // — asserted separately below.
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
    // The one exception, and the only one: no provider call, nothing spent.
    expect(retryableRefusal("y").sameEventRetryAllowed).toBe(true);
    expect(retryableRefusal("y").terminalScope).toBe("none");
  });

  it("CONTROL C: a reissue is a NEW event — new id yields a new key and new bytes", async () => {
    // What an operator's "Resend" must become. The delivery layer cannot mint
    // the new invitation, but it can prove that a new id is a genuinely
    // different send rather than a replay of the old one.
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
    // The structural half of the deploy-mid-window argument, provable here.
    // sendWaitlistInvitationEmail takes `invitationUrl` as a required input and
    // derives nothing from a token hash or a lookup, so it cannot rebuild a
    // past invitation's email even if some caller wanted it to. The other half
    // — that no caller HOLDS an old raw token — lives in the call graph and is
    // carried to the integration PR.
    const raw = readFileSync(
      join(process.cwd(), "lib/waitlist/delivery/send.ts"),
      "utf8",
    );
    // COMMENTS ARE STRIPPED FIRST. The claim is about what the module DOES, and
    // this file's own header discusses token_hash precisely to say it is never
    // read — a guard that could not tell code from prose would forbid
    // documenting its own invariant, which is the wrong incentive.
    const code = raw
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    expect(code).not.toMatch(/token_hash/);
    expect(code).not.toMatch(/new_client_waitlist_invitations/);
    expect(code).not.toMatch(/createClient|supabase/i);
    // And the URL is a required input rather than something derived.
    expect(code).toMatch(/invitationUrl:\s*string/);
  });

  it("a key already bound to other bytes asks for a REISSUE, not a retry", () => {
    // Should be unreachable under the law above, since it needs a second
    // invocation holding the old raw token. Classified anyway, because the
    // invariant lives in a call graph this module cannot see — and if it is
    // ever reached the answer is a reissue, arriving at the call site rather
    // than as an unexpected provider error.
    const d = classifyDelivery({
      status: "rejected",
      code: PROVIDER_KEY_BOUND_TO_OTHER_BYTES,
    }, "invitation");
    expect(d.sameEventRetryAllowed).toBe(false);
    expect(d.recovery).toBe("reissue_invitation");
    expect(d.delivered).toBe("no");
    // The subject is spent — a provider attempt was made and the token is gone
    // — and a fresh invitation is what delivers.
    expect(d.terminalScope).toBe("invitation");
  });
});

describe("CONTROL A: the one retry INSIDE a single invocation is byte-identical", () => {
  it("an ambiguous first attempt retries with the same key and the same bytes", async () => {
    // The one retry the law permits, because it never leaves the invocation:
    // the payload object is built once and reused, so the second attempt cannot
    // differ even if the template changed on disk in between. This is what
    // makes the provider replay rather than refuse.
    const studio = { ...STUDIO, timezone: "America/Toronto" };
    const attempts: { payload: ProviderPayload; key?: string }[] = [];
    const transport: IdempotentEmailTransport = {
      emails: {
        send: async (payload, options) => {
          attempts.push({ payload, key: options?.idempotencyKey });
          // Even a timezone correction during delivery cannot rerender a retry.
          studio.timezone = "Asia/Tokyo";
          // First attempt ambiguous, second accepted.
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
    // Byte-identical, and the SAME object — the payload is built once.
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
  // A single `reissueRequired` boolean gave the proof path the invitation's
  // instruction. REPRODUCED at 577753e9: a rejected PROOF send asked the caller
  // to reissue — which would close and re-admit a live, perfectly valid
  // invitation to recover a spent challenge. The caller's only alternatives
  // were to do that damage or to ignore the advertised recovery, which is the
  // same as not advertising one.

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
    // The mailability refusals are proof-side too, and they were built through
    // the same shared constructors — so they carried the same wrong advice.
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
    // One place, so adding a third delivery kind is a compile error here rather
    // than a silently wrong instruction at some call site.
    expect(recoveryForKind("invitation")).toBe("reissue_invitation");
    expect(recoveryForKind("recipient_proof")).toBe("mint_new_challenge");
    // The scope table carries the same discipline, and the asymmetry that is
    // the whole point: a PROOF send terminates only the challenge.
    expect(terminalScopeForKind("invitation")).toBe("invitation");
    expect(terminalScopeForKind("recipient_proof")).toBe("challenge");
  });

  it("EVERY non-delivered outcome advises the recovery of its own kind", () => {
    // Exhaustive rather than sampled: the mapping must hold for the whole
    // vocabulary, not just the branch that was reported.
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
  // The field was documented as "the invitation is finished" while a PROOF send
  // set it for an expired or overlong CHALLENGE. Recovery said
  // mint_new_challenge and terminality said the invitation was done, so the two
  // contradicted each other and a caller following the second would retire a
  // live invitation. REPRODUCED at 8e3dfcf6.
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
    // The two now agree: make a new challenge, under the same invitation.
    expect(out.disposition.recovery).not.toBe("reissue_invitation");
  });

  it("an EXPIRED challenge is the same shape — challenge, never invitation", async () => {
    const { out } = await proofRefusedFor(new Date(NOW.getTime() - 1));
    expect(out.disposition.terminalScope).toBe("challenge");
    expect(out.disposition.recovery).toBe("mint_new_challenge");
  });

  it("an EXPIRED INVITATION spends the invitation", async () => {
    // The other subject, to prove the field tracks the kind rather than
    // always meaning one of them.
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
    // One-directional, not biconditional — the stronger rule was wrong and
    // caused a defect. When something IS known finished the recovery must match
    // it. When nothing is, the recovery may still name a replacement: that is
    // an ADVISORY one, and the pairing (replacement + scope "none") is how a
    // caller tells the two apart.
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
      // A proof outcome may NEVER terminate the invitation.
      if (d.recovery === "mint_new_challenge") {
        expect(d.terminalScope).not.toBe("invitation");
      }
      expect(d.sameEventRetryAllowed, d.reason).toBe(
        d.recovery === "retry_same_event_after_clock_catchup",
      );
    }
  });

  it("an AMBIGUOUS outcome finishes NOTHING, whichever kind it is", () => {
    // REPRODUCED at 3797397a: the ambiguous branch declared the subject
    // finished while `mayInvalidateChallenge` stayed false — the two said
    // opposite things, and a caller following the scope would retire a live
    // invitation or replace a code already in the recipient's inbox.
    for (const kind of ["invitation", "recipient_proof"] as const) {
      for (const reason of ["timeout", "concurrent", "no_message_id"] as const) {
        const d = classifyDelivery({ status: "ambiguous", reason }, kind);
        expect(d.terminalScope, `${kind}/${reason}`).toBe("none");
        expect(d.delivered).toBe("unknown");
        // Still advisory, so the caller can act — just not told it must.
        expect(d.recovery).toBe(
          kind === "invitation" ? "reissue_invitation" : "mint_new_challenge",
        );
        // The property the scope has to agree with.
        expect(d.mayInvalidateChallenge).toBe(false);
      }
    }
  });
});

describe("the recovery mapping is EXHAUSTIVE over DeliveryKind", () => {
  it("every kind has an entry, and the table is the only source", () => {
    // The previous helper was a ternary that claimed to make a third kind a
    // compile error and did not — an unrecognised kind fell to the else branch
    // and was silently handed mint_new_challenge, which neither TypeScript nor
    // a two-kind test would catch. REPRODUCED at 8e3dfcf6 by passing a
    // non-member. It is now a `satisfies Record<DeliveryKind, DeliveryRecovery>`
    // lookup, so omitting a kind fails to compile.
    const kinds: DeliveryKind[] = ["invitation", "recipient_proof"];
    for (const k of kinds) {
      expect(["mint_new_challenge", "reissue_invitation"]).toContain(recoveryForKind(k));
    }
    expect(recoveryForKind("invitation")).toBe("reissue_invitation");
    expect(recoveryForKind("recipient_proof")).toBe("mint_new_challenge");
    // The scope table carries the same discipline, and the asymmetry that is
    // the whole point: a PROOF send terminates only the challenge.
    expect(terminalScopeForKind("invitation")).toBe("invitation");
    expect(terminalScopeForKind("recipient_proof")).toBe("challenge");
  });

  it("the source uses a satisfies-checked table, not a conditional", () => {
    // The compile-time half cannot be asserted from inside a passing test — a
    // missing entry stops the file compiling rather than failing an assertion.
    // So the shape that provides it is pinned directly, and the negative
    // control for it is a typecheck run, recorded in the commit.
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
  // REPRODUCED at 3797397a: challengeMailability checked only the UPPER bound
  // on the gap since mint, so a negative gap sailed through and the challenge
  // was sent — and, under the one-shot law, spent — before the application
  // clock had reached its own mint time. The invitation path already waited for
  // the clock; the proof path did not.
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
    // The asymmetry was the defect: one path waited, the other burned a
    // challenge. Both now return the same shape.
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
  // REPRODUCED at ff39df55: attempt 1 timed out (never cancelled, may still be
  // accepted), attempt 2 was refused, and the refusal was returned verbatim —
  // reporting a definitive "no" for a message that may already have arrived.
  //
  // Downstream that was not merely imprecise: a rejected outcome sets
  // mayInvalidateChallenge, so a caller could retire a proof code that the
  // FIRST request then delivered, and the recipient would type a code the
  // database had just invalidated.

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
          // First attempt is timeout-shaped: undefined is the "no usable
          // result" the transport reads as ambiguous.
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
    // The load-bearing consequence: the code may be in the inbox, so it must
    // not be retired.
    expect(out.disposition.mayInvalidateChallenge).toBe(false);
    expect(out.disposition.terminalScope).toBe("none");
    expect(out.disposition.reason).toMatch(/^ambiguous_/);
  });

  it("an ACCEPTED retry DOES resolve it — the provider replayed the original", async () => {
    // Under one idempotency key an acceptance on the retry is a confirmation
    // about the first request too, so this is the one answer that settles it.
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
    // The narrowness matters: only an ambiguous FIRST attempt creates doubt. A
    // clean refusal on the first call means the provider never took custody.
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
    expect(calls).toHaveLength(1); // no retry on a definite answer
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
  // REPRODUCED at b7f11732: a definitive refusal on the INVITATION path
  // returned mayInvalidateChallenge true, even though an invitation send has no
  // challenge in hand. An integration reading the disposition generically was
  // handed a licence to invalidate some unrelated challenge because an
  // invitation email was refused.
  //
  // Same kind-blindness that `recovery` and `terminalScope` were already fixed
  // for — this was the one field left untouched.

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
    // The other condition, unchanged: an ambiguous send may already be in the
    // inbox, so retiring the code would strand one about to be typed.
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
  // Two defects, one branch. First (3934cdf5): local and provider refusals
  // share the `rejected` shape, so "we never called anyone" was read as "the
  // provider said no" — terminating the challenge and authorizing invalidation.
  // Then (4832aec0): the recovery it advised, retrying the same event, was
  // impossible — every local cause needs an EXTERNAL fix, and by the time one
  // lands the call has returned and the raw token or proof code is gone.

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
    // The credential is gone by the time the local condition is fixed, so the
    // only followable advice is a replacement.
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
    // The distinction: that one resolves in milliseconds, inside the same
    // request, with the credential still in hand. Asserted beside the local
    // case so the two cannot be collapsed again.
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
    // The field exists because this distinction kept being lost. Asserted over
    // all of them, not sampled.
    expect(terminalRefusal("x", "invitation").providerAttempted).toBe(false);
    expect(terminalRefusal("x", "recipient_proof").providerAttempted).toBe(false);
    expect(retryableRefusal("x").providerAttempted).toBe(false);
    for (const code of LOCAL_REFUSAL_CODES) {
      expect(classifyDelivery({ status: "rejected", code }, "invitation").providerAttempted)
        .toBe(false);
    }
    // ...and true for everything that did reach the provider.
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
  // The set was a second hand-kept list: the transport wrote the same strings
  // again at each return site with nothing tying them together, so a new local
  // refusal added there would have been classified as a PROVIDER rejection —
  // silently terminating a challenge and authorizing invalidation.

  it("localRefusal is the only constructor, and it types its code", () => {
    for (const code of LOCAL_REFUSAL_CODES) {
      expect(localRefusal(code)).toEqual({ status: "rejected", code });
      expect(isLocalRefusalCode(code)).toBe(true);
    }
    // @ts-expect-error a code outside the union cannot be constructed
    expect(() => localRefusal("some_future_local_code")).not.toThrow();
  });

  it("STRUCTURAL: a bare local rejection cannot be constructed at all", () => {
    // The previous guard grepped for a literal with `status` immediately
    // before `code`. Review found the hole: reorder the properties, or assign
    // the object to a variable first, and it typechecked and slipped past —
    // after which classifyDelivery treated it as a provider-attempted refusal
    // and could authorize challenge invalidation.
    //
    // Grepping was the wrong tool. `WaitlistSendOutcome.code` is now a CLOSED
    // union, so an arbitrary code is a compile error regardless of property
    // order, formatting, or how many variables it passes through. The
    // assertions below are compile-time; they run as a formality.

    // @ts-expect-error an unknown code is not a RefusalCode — property order
    // is irrelevant, this is the type, not a pattern.
    const reordered: WaitlistSendOutcome = { code: "brand_new_code", status: "rejected" };
    // @ts-expect-error nor does assigning it first help
    const indirect: WaitlistSendOutcome = { status: "rejected", code: "also_new" };
    // @ts-expect-error nor does the constructor accept one
    localRefusal("brand_new_code");

    // Every legitimate code still constructs, in either order.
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
    // Secondary now rather than load-bearing — the type is what enforces it.
    // Kept because going through `localRefusal` is also what keeps the four
    // call sites greppable when someone is auditing them.
    const raised = (file: string) => {
      const code = readFileSync(join(process.cwd(), file), "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/^\s*\/\/.*$/gm, "");
      return [...code.matchAll(/localRefusal\("([a-z_]+)"/g)].map((m) => m[1]);
    };
    const transport = raised("lib/email/new-client-waitlist-send.ts");
    const claim = raised("lib/email/client-notice.ts");
    expect(transport).toHaveLength(4);
    expect(claim).toEqual(["notice_unavailable"]);
    expect([...transport, ...claim].sort()).toEqual([...LOCAL_REFUSAL_CODES].sort());
  });

  it("an untrusted provider name never reaches a refusal code", () => {
    // The other half of the closed union. `error.name` is chosen by the
    // provider, and the disposition built from it is copied verbatim into
    // DeliveryLogRecord.disposition — a field whose justification is that it is
    // a BOUNDED vocabulary. It was not bounded.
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
    // Known names survive, so the collapse is not indiscriminate.
    for (const known of PROVIDER_REFUSAL_CODES) {
      expect(normalizeProviderRefusalCode(known)).toBe(known);
    }
  });

  it("a leaky provider name cannot reach the delivery log", async () => {
    // End to end, because that is the property that matters: the log is what
    // ships somewhere the ops redactor does not run.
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
  // REPRODUCED at 2beb64a6. Importing LOCAL_REFUSAL_CODES from the transport
  // created this chain:
  //
  //   lib/rate-limit/public.ts -> policy.ts -> new-client-waitlist-send.ts
  //                            -> lib/email/client.ts
  //
  // and client.ts does real work at module scope: the fake-transport
  // deployment assertion, constructing the Resend client when configured, and
  // warning when it is not. So merely LOADING a rate-limited action — public
  // booking, portal login, intake, consent, portal links — evaluated email
  // initialization for routes that send no email at all. It also broke the
  // "pure, no I/O, no env" contract policy.ts states in its own header.
  //
  // I introduced that chain fixing a different defect: the refusal codes need
  // ONE owner, and I got the ownership right by putting it in the wrong place.
  // The taxonomy now lives in a pure module both sides import.

  // The RUNTIME half of this lives in
  // tests/lib/waitlist/rate-limit-no-email-init.test.ts, in its own file on
  // purpose: this one imports the transport at the top, so the module-scope
  // warning fires before any spy could attach and the assertion would pass no
  // matter what. A control that cannot fail is not a control.

  it("policy.ts reaches neither the transport nor the email client", () => {
    const src = readFileSync(
      join(process.cwd(), "lib/waitlist/delivery/policy.ts"),
      "utf8",
    );
    const imports = [...src.matchAll(/^import[^;]*?from\s+"([^"]+)"/gm)].map((m) => m[1]);
    expect(imports).not.toContain("@/lib/email/new-client-waitlist-send");
    expect(imports).not.toContain("@/lib/email/client");
    // It may reach the pure taxonomy, which is the whole point.
    expect(imports).toContain("@/lib/email/send-refusals");
  });

  it("the taxonomy module imports NOTHING, so it can never carry a side effect", () => {
    const raw = readFileSync(
      join(process.cwd(), "lib/email/send-refusals.ts"),
      "utf8",
    );
    // COMMENTS STRIPPED FIRST. That file's header explains the coupling it
    // exists to avoid, and naming `server-only` or an import path in prose is
    // how it explains it. A guard that could not tell code from prose would
    // forbid documenting its own invariant — the same trap the token_hash
    // guard hit earlier in this branch.
    const code = raw
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    expect(code).not.toMatch(/^\s*import\s/m);
    expect(code).not.toMatch(/require\(/);
    expect(code).not.toMatch(/process\.env/);
    expect(code).not.toMatch(/server-only/);
  });

  it("the codes still have ONE owner — no second copy anywhere", () => {
    // The defect the shared list exists to prevent. A copy would drift the
    // first time a code was added, and silently.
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
    // And the set still holds exactly the transport's four local codes and the claim's one.
    expect([...LOCAL_REFUSAL_CODES].sort()).toEqual([
      "invalid_recipient",
      "missing_event_scope",
      "missing_tenant_scope",
      "not_configured",
      "notice_unavailable",
    ]);
  });
});
