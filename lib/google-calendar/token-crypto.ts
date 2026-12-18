import "server-only";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const SCHEME = "v1";
const ALGO = "aes-256-gcm";
const IV_BYTES = 12;

function decodeKeyMaterial(raw: string | undefined): Buffer | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const buf = /^[0-9a-fA-F]{64}$/.test(trimmed)
      ? Buffer.from(trimmed, "hex")
      : Buffer.from(trimmed, "base64");
    return buf.length === 32 ? buf : null;
  } catch {
    return null;
  }
}

export function currentKeyVersion(): number | null {
  const raw = process.env.GOOGLE_TOKEN_ENCRYPTION_KEY_VERSION;
  if (!raw) return null;
  const n = Number(raw.trim());
  return Number.isInteger(n) && n > 0 ? n : null;
}

function keyForVersion(version: number): Buffer | null {
  const active = currentKeyVersion();
  if (active !== null && version === active) {
    return decodeKeyMaterial(process.env.GOOGLE_TOKEN_ENCRYPTION_KEY);
  }
  return null;
}

export function isGoogleTokenCryptoConfigured(): boolean {
  return (
    currentKeyVersion() !== null &&
    decodeKeyMaterial(process.env.GOOGLE_TOKEN_ENCRYPTION_KEY) !== null
  );
}

export type GoogleEncryptResult =
  | { ok: true; ciphertext: string; keyVersion: number; last4: string }
  | { ok: false; reason: string };

export function encryptGoogleSecret(raw: string): GoogleEncryptResult {
  const version = currentKeyVersion();
  if (version === null) return { ok: false, reason: "encryption_key_version_unavailable" };
  const key = keyForVersion(version);
  if (!key) return { ok: false, reason: "encryption_key_unavailable" };
  const value = (raw ?? "").trim();
  if (!value) return { ok: false, reason: "empty_secret" };
  try {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGO, key, iv);
    const enc = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    const ciphertext = [
      SCHEME,
      String(version),
      iv.toString("base64"),
      tag.toString("base64"),
      enc.toString("base64"),
    ].join(":");
    return { ok: true, ciphertext, keyVersion: version, last4: value.slice(-4) };
  } catch {
    return { ok: false, reason: "encrypt_failed" };
  }
}

export type GoogleDecryptResult =
  | { ok: true; secret: string }
  | { ok: false; reason: string };

export function decryptGoogleSecret(
  blob: string | null | undefined,
): GoogleDecryptResult {
  const value = (blob ?? "").trim();
  if (!value) return { ok: false, reason: "no_ciphertext" };
  const parts = value.split(":");
  if (parts.length !== 5 || parts[0] !== SCHEME) {
    return { ok: false, reason: "malformed_ciphertext" };
  }
  const version = Number(parts[1]);
  if (!Number.isInteger(version) || version <= 0) {
    return { ok: false, reason: "malformed_key_version" };
  }
  const key = keyForVersion(version);
  if (!key) return { ok: false, reason: "encryption_key_unavailable" };
  try {
    const iv = Buffer.from(parts[2], "base64");
    const tag = Buffer.from(parts[3], "base64");
    const data = Buffer.from(parts[4], "base64");
    const decipher = createDecipheriv(ALGO, key, iv);
    decipher.setAuthTag(tag);
    const dec = Buffer.concat([decipher.update(data), decipher.final()]);
    return { ok: true, secret: dec.toString("utf8") };
  } catch {
    return { ok: false, reason: "decrypt_failed" };
  }
}
