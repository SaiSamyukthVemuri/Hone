import { createHash, createHmac, randomBytes, timingSafeEqual } from "crypto";

// HON-93 / 0428 (Privacy addendum D.3.5.7): the signed link in a waitlist email that lets a client turn ONE studio's waitlist texts back on
// after a STOP (app/waitlist-texts/[token]). Same hygiene as the text-consent link (lib/sms/consent-request-token.ts): HMAC with the same
// secret, its OWN domain prefix and kind, so it can never pass as that link, a cancellation token or the reverse. It binds the studio, the
// entry and the number on the entry when it was sent (a keyed tag, never the number), expires after 14 days, and carries a one-time
// nonce: once an approval is recorded under that nonce the link is spent (0428 waitlist_sms_reconsent_events.nonce_hash is unique).
// Possessing the link lets someone SEE the request and ask for a code to the number on the entry; only the phone's holder can finish.

export const WAITLIST_RECONSENT_TTL_DAYS = 14;
const KIND = "waitlist_sms_reconsent";
const DOMAIN = "hone.waitlist-sms-reconsent.v1:";

type Payload = { k: typeof KIND; s: string; n: string; p: string; r: string; e: string };

function secret(): string {
  const s = process.env.APPOINTMENT_SIGNING_SECRET;
  if (!s) throw new Error("APPOINTMENT_SIGNING_SECRET is not set.");
  return s;
}
const b64 = (buf: Buffer) => buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
const unb64 = (s: string) => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4), "base64");
const mac = (data: string, key: string) => b64(createHmac("sha256", key).update(data).digest());
const phoneTag = (phoneE164: string, key: string) => mac(`${DOMAIN}phone:${phoneE164}`, key);

export function generateWaitlistReconsentToken(input: { studioId: string; entryId: string; phoneE164: string; issuedAt: Date }): string {
  const key = secret();
  const payload: Payload = {
    k: KIND,
    s: input.studioId,
    n: input.entryId,
    p: phoneTag(input.phoneE164, key),
    r: b64(randomBytes(16)),
    e: new Date(input.issuedAt.getTime() + WAITLIST_RECONSENT_TTL_DAYS * 86_400_000).toISOString(),
  };
  const body = b64(Buffer.from(JSON.stringify(payload)));
  return `${body}.${mac(DOMAIN + body, key)}`;
}

export type WaitlistReconsentVerify =
  | {
      ok: true;
      studioId: string;
      entryId: string;
      expiresAt: Date;
      /** sha-256 of the link's nonce: what 0428 stores and limits by. Never the nonce. */
      nonceHash: Buffer;
      phoneMatches: (phoneE164: string) => boolean;
    }
  | { ok: false; error: "malformed" | "bad_signature" | "expired" };

export function verifyWaitlistReconsentToken(token: string, now: Date = new Date()): WaitlistReconsentVerify {
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, error: "malformed" };
  let key: string;
  try {
    key = secret();
  } catch {
    return { ok: false, error: "bad_signature" };
  }
  const expected = Buffer.from(mac(DOMAIN + parts[0], key));
  const given = Buffer.from(parts[1]);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return { ok: false, error: "bad_signature" };
  let p: Payload;
  try {
    p = JSON.parse(unb64(parts[0]).toString("utf8")) as Payload;
  } catch {
    return { ok: false, error: "malformed" };
  }
  if (
    !p ||
    p.k !== KIND ||
    typeof p.s !== "string" ||
    typeof p.n !== "string" ||
    typeof p.p !== "string" ||
    typeof p.r !== "string" ||
    p.r.length < 16 ||
    typeof p.e !== "string"
  ) {
    return { ok: false, error: "malformed" };
  }
  const expiresAt = new Date(p.e);
  if (Number.isNaN(expiresAt.getTime())) return { ok: false, error: "malformed" };
  if (now.getTime() >= expiresAt.getTime()) return { ok: false, error: "expired" };
  return {
    ok: true,
    studioId: p.s,
    entryId: p.n,
    expiresAt,
    nonceHash: createHash("sha256").update(`${DOMAIN}nonce:${p.r}`).digest(),
    phoneMatches: (phoneE164: string) => {
      const a = Buffer.from(phoneTag(phoneE164, key));
      const b = Buffer.from(p.p);
      return a.length === b.length && timingSafeEqual(a, b);
    },
  };
}
