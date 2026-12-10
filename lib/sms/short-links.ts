import "server-only";
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

export type SmsShortLinkPurpose = "intake" | "manage" | "waitlist_invitation";

export const SMS_SHORT_LINK_PATH = "/i/";
// Security: 128 bits from the CSPRNG. Never sequential and never derived from any client, studio or appointment id.
export const SMS_SHORT_ID_LENGTH = 22;
const SHORT_ID_BYTES = 16;
const SHORT_ID_RE = /^[A-Za-z0-9_-]{22}$/;
const ISSUE_TIMEOUT_MS = 1_500;
const RESOLVE_TIMEOUT_MS = 3_000;
const KEY_INFO = "hone-sms-short-link-v1";

const DESTINATION: Record<SmsShortLinkPurpose, RegExp> = {
  intake: /^\/intake\/[A-Za-z0-9_.-]{1,600}$/,
  manage: /^\/manage\/[A-Za-z0-9_.-]{1,600}$/,
  waitlist_invitation: /^\/invitation\/[A-Za-z0-9_.-]{1,600}$/,
};

function isPurpose(value: unknown): value is SmsShortLinkPurpose {
  return value === "intake" || value === "manage" || value === "waitlist_invitation";
}

export function smsShortIdHash(shortId: string): string {
  return createHash("sha256").update(shortId, "utf8").digest("hex");
}

function keyFor(shortId: string): Buffer {
  return Buffer.from(hkdfSync("sha256", Buffer.from(shortId, "utf8"), Buffer.alloc(0), KEY_INFO, 32));
}

function aadFor(idHash: string, purpose: SmsShortLinkPurpose): Buffer {
  return Buffer.from(`${idHash}:${purpose}`, "utf8");
}

export function sealSmsShortLink(shortId: string, purpose: SmsShortLinkPurpose, path: string) {
  const idHash = smsShortIdHash(shortId);
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyFor(shortId), nonce);
  cipher.setAAD(aadFor(idHash, purpose));
  const sealed = Buffer.concat([cipher.update(path, "utf8"), cipher.final(), cipher.getAuthTag()]);
  return { idHash, nonce: nonce.toString("base64url"), ciphertext: sealed.toString("base64url") };
}

export function openSmsShortLink(
  shortId: string,
  row: { purpose: unknown; nonce: unknown; ciphertext: unknown },
): string | null {
  if (!isPurpose(row.purpose) || typeof row.nonce !== "string" || typeof row.ciphertext !== "string") return null;
  try {
    const sealed = Buffer.from(row.ciphertext, "base64url");
    if (sealed.length < 17) return null;
    const decipher = createDecipheriv("aes-256-gcm", keyFor(shortId), Buffer.from(row.nonce, "base64url"));
    decipher.setAAD(aadFor(smsShortIdHash(shortId), row.purpose));
    decipher.setAuthTag(sealed.subarray(sealed.length - 16));
    const path = Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - 16)), decipher.final()]).toString("utf8");
    return DESTINATION[row.purpose].test(path) ? path : null;
  } catch {
    return null;
  }
}

export function isSmsShortId(value: unknown): value is string {
  return typeof value === "string" && SHORT_ID_RE.test(value);
}

export function newSmsShortId(): string {
  return randomBytes(SHORT_ID_BYTES).toString("base64url");
}

function logIssue(outcome: string): void {
  try {
    console.warn(JSON.stringify({ event: "sms_short_link_fallback", outcome, timestamp: new Date().toISOString() }));
  } catch { }
}

// Returns the short URL, or the long URL unchanged whenever a short link cannot be issued (0448 not applied, a timeout, an
// unexpected shape). The long URL is never logged.
export async function shortenSmsLink(args: {
  admin: SupabaseClient;
  studioId: string;
  purpose: SmsShortLinkPurpose;
  longUrl: string;
  expiresAt: Date;
}): Promise<string> {
  let parsed: URL;
  try {
    parsed = new URL(args.longUrl);
  } catch {
    return args.longUrl;
  }
  const path = parsed.pathname;
  if (parsed.search || parsed.hash || !DESTINATION[args.purpose].test(path)) return args.longUrl;
  if (Number.isNaN(args.expiresAt.getTime()) || args.expiresAt.getTime() <= Date.now()) return args.longUrl;
  try {
    const shortId = newSmsShortId();
    const sealed = sealSmsShortLink(shortId, args.purpose, path);
    const { data, error } = await args.admin
      .rpc("issue_sms_short_link", {
        p_id_hash: sealed.idHash,
        p_studio_id: args.studioId,
        p_purpose: args.purpose,
        p_expires_at: args.expiresAt.toISOString(),
        p_nonce: sealed.nonce,
        p_ciphertext: sealed.ciphertext,
      })
      .abortSignal(AbortSignal.timeout(ISSUE_TIMEOUT_MS));
    if (error || data !== true) {
      logIssue(error ? "issue_failed" : "issue_refused");
      return args.longUrl;
    }
    return `${parsed.origin}${SMS_SHORT_LINK_PATH}${shortId}`;
  } catch {
    logIssue("issue_threw");
    return args.longUrl;
  }
}

function logMiss(): void {
  try {
    console.warn(JSON.stringify({ event: "sms_short_link_miss", timestamp: new Date().toISOString() }));
  } catch { }
}

// Returns the destination path for a live short link, or null; the caller answers every null the same way.
// Security: every miss takes the same path (one lookup, one log line carrying no part, prefix or hash of the id), so a
// malformed, unknown, expired or unreadable id cannot be told apart by answer, log or timing.
export async function resolveSmsShortLink(admin: SupabaseClient, shortId: unknown): Promise<string | null> {
  const path = await lookup(admin, shortId);
  if (path === null) logMiss();
  return path;
}

async function lookup(admin: SupabaseClient, shortId: unknown): Promise<string | null> {
  const candidate = typeof shortId === "string" ? shortId.slice(0, 64) : "";
  try {
    const { data, error } = await admin
      .rpc("resolve_sms_short_link", { p_id_hash: smsShortIdHash(candidate) })
      .abortSignal(AbortSignal.timeout(RESOLVE_TIMEOUT_MS));
    if (error) return null;
    const row = (Array.isArray(data) ? data[0] : data) as
      | { purpose?: unknown; nonce?: unknown; ciphertext?: unknown; expires_at?: unknown }
      | null
      | undefined;
    if (!row) return null;
    const expiresAt = new Date(String(row.expires_at));
    if (Number.isNaN(expiresAt.getTime()) || expiresAt.getTime() <= Date.now()) return null;
    if (!isSmsShortId(candidate)) return null;
    return openSmsShortLink(candidate, { purpose: row.purpose, nonce: row.nonce, ciphertext: row.ciphertext });
  } catch {
    return null;
  }
}

// Security: read from the token's own payload so the short link never outlives it; the page verifies the token.
export function signedTokenExpiry(longUrl: string): Date | null {
  try {
    const token = new URL(longUrl).pathname.split("/").pop() ?? "";
    const [payload] = token.split(".");
    const parsed: unknown = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    const raw = parsed && typeof parsed === "object" ? (parsed as { expires_at?: unknown }).expires_at : null;
    if (typeof raw !== "string") return null;
    const at = new Date(raw);
    return Number.isNaN(at.getTime()) ? null : at;
  } catch {
    return null;
  }
}

export async function shortenSignedSmsLink(args: {
  admin: SupabaseClient;
  studioId: string;
  purpose: "intake" | "manage";
  longUrl: string | null;
}): Promise<string | null> {
  if (!args.longUrl) return null;
  const expiresAt = signedTokenExpiry(args.longUrl);
  if (!expiresAt) return args.longUrl;
  return shortenSmsLink({ admin: args.admin, studioId: args.studioId, purpose: args.purpose, longUrl: args.longUrl, expiresAt });
}
