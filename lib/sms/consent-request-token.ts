import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { smsConsentWording, type SmsConsentText } from "./appointment-sms-copy";

export const SMS_CONSENT_REQUEST_TTL_DAYS = 14;
const KIND = "sms_consent_request";
// Security: an earlier link has no contact revision and cannot prove that the contact never changed.
const DOMAIN = "hone.sms-consent-request.v2:";

type Payload = { k: typeof KIND; s: string; c: string; p: string; e: string; r: string };
type Binding = { phoneE164: string; email: string; revision: string; sender: string; wording: SmsConsentText };

function secret(): string {
  const s = process.env.APPOINTMENT_SIGNING_SECRET;
  if (!s) throw new Error("APPOINTMENT_SIGNING_SECRET is not set.");
  return s;
}

const mac = (data: string, key: string) => createHmac("sha256", key).update(data).digest("base64url");
const matches = (expected: string, given: string) => {
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
};

// Security: contact details and the exact words are authenticated without putting them in the URL.
function bindingTag(input: Binding, key: string) {
  const { phoneE164, email, revision, sender, wording } = input;
  return mac(DOMAIN + "binding:" + JSON.stringify([
    phoneE164, email, revision, sender, wording.version, smsConsentWording(wording), wording.terms.href, wording.terms.label,
    ...(wording.availability ? [wording.availability] : []),
  ]), key);
}

export function generateSmsConsentRequestToken(input: Binding & {
  studioId: string;
  clientId: string;
  issuedAt: Date;
  requesterId: string;
}): string {
  const key = secret();
  const payload: Payload = {
    k: KIND,
    s: input.studioId,
    c: input.clientId,
    p: bindingTag(input, key),
    e: new Date(input.issuedAt.getTime() + SMS_CONSENT_REQUEST_TTL_DAYS * 86_400_000).toISOString(),
    r: input.requesterId,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${mac(DOMAIN + body, key)}`;
}

export type SmsConsentRequestVerify =
  | { ok: true; studioId: string; clientId: string; requesterId: string; expiresAt: Date; matches: (binding: Binding) => boolean }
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
  if (!matches(mac(DOMAIN + parts[0], key), parts[1])) return { ok: false, error: "bad_signature" };
  let p: Payload;
  try {
    p = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")) as Payload;
  } catch {
    return { ok: false, error: "malformed" };
  }
  if (!p || p.k !== KIND || typeof p.s !== "string" || typeof p.c !== "string" || typeof p.p !== "string" || typeof p.e !== "string") {
    return { ok: false, error: "malformed" };
  }
  if (typeof p.r !== "string" || !p.r || !Number.isFinite(now.getTime())) return { ok: false, error: "malformed" };
  const expiresAt = new Date(p.e);
  if (Number.isNaN(expiresAt.getTime())) return { ok: false, error: "malformed" };
  if (now.getTime() >= expiresAt.getTime()) return { ok: false, error: "expired" };
  return {
    ok: true,
    studioId: p.s,
    clientId: p.c,
    requesterId: p.r,
    expiresAt,
    matches: (binding) => matches(bindingTag(binding, key), p.p),
  };
}
