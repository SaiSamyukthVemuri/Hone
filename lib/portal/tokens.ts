import { createHash, randomBytes, timingSafeEqual } from "crypto";

const TOKEN_BYTES = 32;

export function generateRawToken(): string {
  return randomBytes(TOKEN_BYTES)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

export function hashToken(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

export function timingSafeHashEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  if (a.length !== 64) return false;
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  return timingSafeEqual(ab, bb);
}

const FINGERPRINT_SALT_ENV = process.env.PORTAL_FINGERPRINT_SALT;
let fingerprintSaltWarned = false;
function resolveFingerprintSalt(): string | null {
  if (FINGERPRINT_SALT_ENV && FINGERPRINT_SALT_ENV.length > 0) {
    return FINGERPRINT_SALT_ENV;
  }
  if (!fingerprintSaltWarned) {
    fingerprintSaltWarned = true;
    if (process.env.NODE_ENV === "production") {
      console.error(
        JSON.stringify({
          event: "portal_fingerprint_salt_missing",
          environment: process.env.NODE_ENV,
          timestamp: new Date().toISOString(),
        }),
      );
    }
  }
  if (process.env.NODE_ENV === "production") {
    return null;
  }
  return "hone-portal-fingerprint-dev-fallback";
}

export function hashFingerprint(input: string | null | undefined): string | null {
  if (!input) return null;
  const trimmed = input.trim();
  if (!trimmed) return null;
  const salt = resolveFingerprintSalt();
  if (salt === null) return null;
  return createHash("sha256")
    .update(`${salt}:${trimmed}`, "utf8")
    .digest("hex");
}
