import { createHmac, timingSafeEqual } from "crypto";

// HON-93 (OPS decision, 6 Dec 2026): the signed, expiring link a practitioner sends so a client can agree to the CURRENT text wording
// themselves (app/text-consent/[token]). The /manage HMAC approach (lib/booking/tokens.ts) with the same secret, DOMAIN-SEPARATED: the
// signature covers a fixed prefix, and the payload carries its own kind, so this token can never pass as a cancellation token or the
// reverse. It binds the studio, the client and the number on file when it was sent (as a keyed tag, never the number in the clear), so a
// changed number makes the link record nothing. Possessing the link lets someone SEE the request and agree; it records consent only for
// the number already on the client's file (record_sms_consent refuses any other).

export const SMS_CONSENT_REQUEST_TTL_DAYS = 14;
const KIND = "sms_consent_request";
const DOMAIN = "hone.sms-consent-request.v1:";

// `r`: the requesting practitioner's id (Privacy addendum P.4), signed with the rest so the confirmation can name who asked. Optional:
// a link sent before it was added still verifies, with no requester.
type Payload = { k: typeof KIND; s: string; c: string; p: string; e: string; r?: string };

function secret(): string {
  const s = process.env.APPOINTMENT_SIGNING_SECRET;
  if (!s) throw new Error("APPOINTMENT_SIGNING_SECRET is not set.");
  return s;
}
const b64 = (buf: Buffer) => buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
const unb64 = (s: string) => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4), "base64");
const mac = (data: string, key: string) => b64(createHmac("sha256", key).update(data).digest());
const phoneTag = (phoneE164: string, key: string) => mac(`${DOMAIN}phone:${phoneE164}`, key);

export function generateSmsConsentRequestToken(input: {
  studioId: string;
  clientId: string;
  phoneE164: string;
  issuedAt: Date;
  requesterId?: string | null;
}): string {
  const key = secret();
  const payload: Payload = {
    k: KIND,
    s: input.studioId,
    c: input.clientId,
    p: phoneTag(input.phoneE164, key),
    e: new Date(input.issuedAt.getTime() + SMS_CONSENT_REQUEST_TTL_DAYS * 86_400_000).toISOString(),
    ...(input.requesterId ? { r: input.requesterId } : {}),
  };
  const body = b64(Buffer.from(JSON.stringify(payload)));
  return `${body}.${mac(DOMAIN + body, key)}`;
}

export type SmsConsentRequestVerify =
  | { ok: true; studioId: string; clientId: string; requesterId: string | null; expiresAt: Date; phoneMatches: (phoneE164: string) => boolean }
  | { ok: false; error: "malformed" | "bad_signature" | "expired" };

export function verifySmsConsentRequestToken(token: string, now: Date = new Date()): SmsConsentRequestVerify {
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
  if (!p || p.k !== KIND || typeof p.s !== "string" || typeof p.c !== "string" || typeof p.p !== "string" || typeof p.e !== "string") {
    return { ok: false, error: "malformed" };
  }
  if (p.r !== undefined && typeof p.r !== "string") return { ok: false, error: "malformed" };
  const expiresAt = new Date(p.e);
  if (Number.isNaN(expiresAt.getTime())) return { ok: false, error: "malformed" };
  if (now.getTime() >= expiresAt.getTime()) return { ok: false, error: "expired" };
  return {
    ok: true,
    studioId: p.s,
    clientId: p.c,
    requesterId: p.r ?? null,
    expiresAt,
    phoneMatches: (phoneE164: string) => {
      const a = Buffer.from(phoneTag(phoneE164, key));
      const b = Buffer.from(p.p);
      return a.length === b.length && timingSafeEqual(a, b);
    },
  };
}
