import { createHmac, timingSafeEqual } from "node:crypto";

const DOMAIN = "hone-optional-email-opt-out-v1.";

type Payload = { s: string; c: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function secret(): string | null {
  const v = process.env.APPOINTMENT_SIGNING_SECRET;
  return v ? v : null;
}

function b64url(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromB64url(s: string): Buffer {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  return Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/") + pad, "base64");
}

function sign(payloadB64: string, key: string): string {
  return b64url(createHmac("sha256", key).update(DOMAIN + payloadB64).digest());
}

export function generateOptionalEmailOptOutToken(studioId: string, clientId: string): string | null {
  const key = secret();
  if (!key || !UUID.test(studioId) || !UUID.test(clientId)) return null;
  const payloadB64 = b64url(Buffer.from(JSON.stringify({ s: studioId, c: clientId } satisfies Payload)));
  return `${payloadB64}.${sign(payloadB64, key)}`;
}

export type OptOutTokenResult = { ok: true; studioId: string; clientId: string } | { ok: false };

export function verifyOptionalEmailOptOutToken(token: string): OptOutTokenResult {
  const key = secret();
  if (!key || typeof token !== "string" || token.length > 512) return { ok: false };
  const parts = token.split(".");
  if (parts.length !== 2) return { ok: false };
  const [payloadB64, sig] = parts;
  const a = Buffer.from(sig);
  const b = Buffer.from(sign(payloadB64, key));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false };
  try {
    const p = JSON.parse(fromB64url(payloadB64).toString("utf8")) as Partial<Payload>;
    if (typeof p.s !== "string" || typeof p.c !== "string" || !UUID.test(p.s) || !UUID.test(p.c)) return { ok: false };
    return { ok: true, studioId: p.s, clientId: p.c };
  } catch {
    return { ok: false };
  }
}
