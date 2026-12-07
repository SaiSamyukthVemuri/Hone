import { describe, expect, it, vi, afterEach } from "vitest";
import { createHash } from "crypto";
import { buildWaitlistRecipientProofEmail } from "@/lib/email/templates/waitlist-recipient-proof";
import {
  buildDeliveryLogRecord,
  DELIVERY_LOG_KEYS,
} from "@/lib/waitlist/delivery/log-safety";
import {
  sendWaitlistInvitationEmail,
  sendWaitlistRecipientProofEmail,
} from "@/lib/waitlist/delivery/send";
import { redactOpsAlertDetails } from "@/lib/ops/redact";
import type { IdempotentEmailTransport } from "@/lib/email/new-client-waitlist-send";
// Security: the invitation's raw bearer token and the verification secret must never reach a log.
const SECRET_CODE = "H4K2QF7P";
const RAW_TOKEN = "RAWTOKEN-do-not-log-me";
const URL = `https://hone.care/waitlist/invitation/${RAW_TOKEN}`;
const STUDIO = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Willow Electrolysis",
  postcare_contact_email: "hello@willow.test",
  owner_email: "owner@willow.test",
};
const INVITATION_ID = "22222222-2222-4222-8222-222222222222";
const CHALLENGE_ID = "33333333-3333-4333-8333-333333333333";
const RECIPIENT = "prospect@example.test";
function transportReturning(
  result: Awaited<ReturnType<IdempotentEmailTransport["emails"]["send"]>>,
): IdempotentEmailTransport {
  return { emails: { send: async () => result } };
}
const ACCEPTED = { data: { id: "msg_123" }, error: null };
const MINTED_AT = new Date("2026-09-07T12:00:00.000Z");
const MINTED_EXPIRES = new Date("2026-09-07T12:19:00.000Z");
const SENT_AT = new Date("2026-09-07T12:00:01.000Z");
afterEach(() => {
  vi.restoreAllMocks();
});
describe("the delivery log record is a closed shape", () => {
  it("has exactly the permitted keys and no others", () => {
    const rec = buildDeliveryLogRecord({
      kind: "recipient_proof",
      studioId: STUDIO.id,
      invitationId: INVITATION_ID,
      challengeId: CHALLENGE_ID,
      disposition: "accepted",
      providerMessageId: "msg_123",
    });
    expect(Object.keys(rec).sort()).toEqual([...DELIVERY_LOG_KEYS].sort());
  });
  it("carries no recipient address, subject, body or URL", () => {
    const rec = buildDeliveryLogRecord({
      kind: "invitation",
      studioId: STUDIO.id,
      invitationId: INVITATION_ID,
      disposition: "accepted",
      providerMessageId: "msg_123",
    });
    const serialized = JSON.stringify(rec);
    expect(serialized).not.toContain(RECIPIENT);
    expect(serialized).not.toContain("@");
    expect(serialized).not.toContain("http");
  });
  it("survives the ops redactor unchanged — it was already safe", () => {
    const rec = buildDeliveryLogRecord({
      kind: "recipient_proof",
      studioId: STUDIO.id,
      invitationId: INVITATION_ID,
      challengeId: CHALLENGE_ID,
      disposition: "ambiguous_timeout",
      providerMessageId: null,
    });
    expect(redactOpsAlertDetails({ ...rec })).toEqual({ ...rec });
  });
});
describe("the proof code never reaches the log", () => {
  it("is absent from the record of a successful send", async () => {
    const out = await sendWaitlistRecipientProofEmail({
      studio: STUDIO,
      invitationId: INVITATION_ID,
      challengeId: CHALLENGE_ID,
      recipientEmail: RECIPIENT,
      code: SECRET_CODE,
      issuedAt: MINTED_AT,
      expiresAt: MINTED_EXPIRES,
      now: SENT_AT,
      action: "book",
      transport: transportReturning(ACCEPTED),
    });
    const serialized = JSON.stringify(out.log);
    expect(serialized).not.toContain(SECRET_CODE);
    expect(serialized).not.toContain(SECRET_CODE.slice(0, 4));
    expect(serialized).not.toContain(SECRET_CODE.toLowerCase());
  });
  it("is absent when the provider refuses", async () => {
    const out = await sendWaitlistRecipientProofEmail({
      studio: STUDIO,
      invitationId: INVITATION_ID,
      challengeId: CHALLENGE_ID,
      recipientEmail: RECIPIENT,
      code: SECRET_CODE,
      issuedAt: MINTED_AT,
      expiresAt: MINTED_EXPIRES,
      now: SENT_AT,
      action: "book",
      transport: transportReturning({
        data: null,
        error: { name: "validation_error", message: `bad code ${SECRET_CODE}` },
      }),
    });
    const serialized = JSON.stringify(out.log);
    expect(serialized).not.toContain(SECRET_CODE);
    expect(out.log.disposition).toBe("rejected_validation_error");
  });
  it("is absent when the expiry is refused before any send", async () => {
    const out = await sendWaitlistRecipientProofEmail({
      studio: STUDIO,
      invitationId: INVITATION_ID,
      challengeId: CHALLENGE_ID,
      recipientEmail: RECIPIENT,
      code: SECRET_CODE,
      issuedAt: new Date(),
      expiresAt: new Date(Date.now() + 99 * 60_000),
      action: "book",
      transport: transportReturning(ACCEPTED),
    });
    expect(JSON.stringify(out.log)).not.toContain(SECRET_CODE);
  });
  it("reaches the EMAIL BODY and nowhere else", async () => {
    let sentText = "";
    await sendWaitlistRecipientProofEmail({
      studio: STUDIO,
      invitationId: INVITATION_ID,
      challengeId: CHALLENGE_ID,
      recipientEmail: RECIPIENT,
      code: SECRET_CODE,
      issuedAt: MINTED_AT,
      expiresAt: MINTED_EXPIRES,
      now: SENT_AT,
      action: "book",
      transport: {
        emails: {
          send: async (payload) => {
            sentText = payload.text;
            return ACCEPTED;
          },
        },
      },
    });
    expect(sentText).toContain(SECRET_CODE);
  });
});
describe("the invitation bearer token never reaches the log", () => {
  it("is absent from the record even though the URL was sent", async () => {
    let sentText = "";
    const out = await sendWaitlistInvitationEmail({
      studio: STUDIO,
      invitationId: INVITATION_ID,
      recipientEmail: RECIPIENT,
      invitationUrl: URL,
      issuedAt: new Date("2026-09-07T12:00:00.000Z"),
      expiresAt: new Date("2026-09-10T12:00:00.000Z"),
      now: new Date("2026-09-07T12:01:00.000Z"),
      transport: {
        emails: {
          send: async (payload) => {
            sentText = payload.text;
            return ACCEPTED;
          },
        },
      },
    });
    expect(sentText).toContain(RAW_TOKEN);
    const serialized = JSON.stringify(out.log);
    expect(serialized).not.toContain(RAW_TOKEN);
    expect(serialized).not.toContain(URL);
  });
});
describe("no console sink receives a secret", () => {
  it("neither send path writes the code or the token to console", async () => {
    const seen: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        seen.push(args.map((a) => String(a)).join(" "));
      });
    }
    await sendWaitlistInvitationEmail({
      studio: STUDIO,
      invitationId: INVITATION_ID,
      recipientEmail: RECIPIENT,
      invitationUrl: URL,
      issuedAt: new Date("2026-09-07T12:00:00.000Z"),
      expiresAt: new Date("2026-09-10T12:00:00.000Z"),
      now: new Date("2026-09-07T12:01:00.000Z"),
      transport: transportReturning(ACCEPTED),
    });
    await sendWaitlistRecipientProofEmail({
      studio: STUDIO,
      invitationId: INVITATION_ID,
      challengeId: CHALLENGE_ID,
      recipientEmail: RECIPIENT,
      code: SECRET_CODE,
      issuedAt: MINTED_AT,
      expiresAt: MINTED_EXPIRES,
      now: SENT_AT,
      action: "decline",
      transport: transportReturning(ACCEPTED),
    });
    const all = seen.join("\n");
    expect(all).not.toContain(SECRET_CODE);
    expect(all).not.toContain(RAW_TOKEN);
  });
});
describe("the proof code never reaches the provider idempotency header", () => {
  const NOW = new Date("2026-09-07T12:00:00.000Z");
  const EXP = new Date(NOW.getTime() + 20 * 60_000);
  async function keyFor(code: string): Promise<string> {
    let key = "";
    await sendWaitlistRecipientProofEmail({
      studio: STUDIO,
      invitationId: INVITATION_ID,
      challengeId: CHALLENGE_ID,
      recipientEmail: RECIPIENT,
      code,
      issuedAt: NOW,
      expiresAt: EXP,
      action: "book",
      now: NOW,
      transport: {
        emails: {
          send: async (_payload, options) => {
            key = options?.idempotencyKey ?? "";
            return ACCEPTED;
          },
        },
      },
    });
    return key;
  }
  it("the transmitted key is IDENTICAL for two different codes", async () => {
    const a = await keyFor("AAAAAAAA");
    const b = await keyFor("ZZZZ9999");
    expect(a).toBe(b);
    expect(a).not.toContain("AAAAAAAA");
    expect(a).not.toContain("ZZZZ9999");
  });
  it("the key is the challenge identity, and carries no payload digest", async () => {
    const key = await keyFor("H4K2QF7P");
    expect(key).toContain(CHALLENGE_ID);
    expect(key).toContain(STUDIO.id);
    expect(key).not.toMatch(/\/[0-9a-f]{64}$/);
  });
  it("THE ATTACK: a captured key cannot be brute-forced back to the code", async () => {
    const captured = await keyFor("CODE0007");
    const digest = captured.split("/").pop() ?? "";
    let recovered = "";
    for (let i = 0; i < 32; i++) {
      const guess = `CODE${String(i).padStart(4, "0")}`;
      const e = buildWaitlistRecipientProofEmail({
        studioName: STUDIO.name,
        code: guess,
        windowMinutes: 20,
        action: "book",
      });
      const fields = [
        "Willow Electrolysis via Hone <hello@hone.care>",
        RECIPIENT,
        e.subject,
        e.html,
        e.text,
        "hello@willow.test",
      ];
      const canon = fields.map((f) => `${f.length}:${f}`).join("");
      if (createHash("sha256").update(canon, "utf8").digest("hex") === digest) {
        recovered = guess;
        break;
      }
    }
    expect(recovered).toBe("");
  });
  it("refuses to send rather than fall back to hashing the secret", async () => {
    const { sendWaitlistEmailIdempotent } = await import(
      "@/lib/email/new-client-waitlist-send"
    );
    const out = await sendWaitlistEmailIdempotent({
      namespace: "client",
      studioId: STUDIO.id,
      eventScope: null,
      payloadCarriesSecret: true,
      to: RECIPIENT,
      subject: "s",
      html: `<p>${SECRET_CODE}</p>`,
      text: SECRET_CODE,
      transport: transportReturning(ACCEPTED),
    });
    expect(out).toEqual({ status: "rejected", code: "missing_event_scope" });
  });
});
describe("the existing payload-digest key identity is unchanged", () => {
  it("a send without the flag still keys on the payload digest", async () => {
    const { sendWaitlistEmailIdempotent, waitlistIdempotencyKey } = await import(
      "@/lib/email/new-client-waitlist-send"
    );
    let key = "";
    await sendWaitlistEmailIdempotent({
      namespace: "studio",
      studioId: STUDIO.id,
      to: RECIPIENT,
      subject: "s",
      html: "<p>h</p>",
      text: "t",
      transport: {
        emails: {
          send: async (_p, o) => {
            key = o?.idempotencyKey ?? "";
            return ACCEPTED;
          },
        },
      },
    });
    expect(key).toBe(
      waitlistIdempotencyKey("studio", STUDIO.id, {
        from: "Hone <hello@hone.care>",
        to: RECIPIENT,
        subject: "s",
        html: "<p>h</p>",
        text: "t",
      }),
    );
    expect(key).toMatch(/\/[0-9a-f]{64}$/);
  });
});
