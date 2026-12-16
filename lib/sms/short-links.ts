import "server-only";
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

export type SmsShortLinkPurpose = "intake" | "manage" | "waitlist_invitation" | "appointment";
export type SmsShortLinkDestinationKind = "intake" | "manage" | "invitation";
export type SmsShortLinkDestination = { kind: SmsShortLinkDestinationKind; path: string };
export type SmsShortLinkResolution = { purpose: SmsShortLinkPurpose; destinations: SmsShortLinkDestination[] };
type SealedDestination = SmsShortLinkDestination & { expiresAt: string };

export const SMS_SHORT_LINK_PATH = "/i/";
// Security: 128 CSPRNG bits; never sequential, never derived from a client, studio or appointment id.
export const SMS_SHORT_ID_LENGTH = 22;
const SHORT_ID_BYTES = 16;
const SHORT_ID_RE = /^[A-Za-z0-9_-]{22}$/;
const ISSUE_TIMEOUT_MS = 1_500;
const RESOLVE_TIMEOUT_MS = 3_000;
const KEY_INFO = "hone-sms-short-link-v1";

const DESTINATION_PATH: Record<SmsShortLinkDestinationKind, RegExp> = {
  intake: /^\/intake\/[A-Za-z0-9_.-]{1,600}$/,
  manage: /^\/manage\/[A-Za-z0-9_.-]{1,600}$/,
  invitation: /^\/invitation\/[A-Za-z0-9_.-]{1,600}$/,
};

const PURPOSE_KINDS: Record<SmsShortLinkPurpose, readonly SmsShortLinkDestinationKind[]> = {
  intake: ["intake"],
  manage: ["manage"],
  waitlist_invitation: ["invitation"],
  appointment: ["intake", "manage"],
};

function isPurpose(value: unknown): value is SmsShortLinkPurpose {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(PURPOSE_KINDS, value);
}

function fitsPurpose(purpose: SmsShortLinkPurpose, destinations: readonly SmsShortLinkDestination[]): boolean {
  const kinds = PURPOSE_KINDS[purpose];
  return (
    destinations.length === kinds.length &&
    destinations.every((d, i) => d.kind === kinds[i] && DESTINATION_PATH[d.kind].test(d.path))
  );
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

export function sealSmsShortLink(shortId: string, purpose: SmsShortLinkPurpose, destinations: readonly SealedDestination[]) {
  const idHash = smsShortIdHash(shortId);
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyFor(shortId), nonce);
  cipher.setAAD(aadFor(idHash, purpose));
  const plain = JSON.stringify(destinations.map((d) => [d.kind, d.path, d.expiresAt]));
  const sealed = Buffer.concat([cipher.update(plain, "utf8"), cipher.final(), cipher.getAuthTag()]);
  return { idHash, nonce: nonce.toString("base64url"), ciphertext: sealed.toString("base64url") };
}

// Security: answers only live destinations, and only paths of the purpose's own pages.
export function openSmsShortLink(
  shortId: string,
  row: { purpose: unknown; nonce: unknown; ciphertext: unknown },
  now = Date.now(),
): SmsShortLinkResolution | null {
  if (!isPurpose(row.purpose) || typeof row.nonce !== "string" || typeof row.ciphertext !== "string") return null;
  try {
    const sealed = Buffer.from(row.ciphertext, "base64url");
    if (sealed.length < 17) return null;
    const decipher = createDecipheriv("aes-256-gcm", keyFor(shortId), Buffer.from(row.nonce, "base64url"));
    decipher.setAAD(aadFor(smsShortIdHash(shortId), row.purpose));
    decipher.setAuthTag(sealed.subarray(sealed.length - 16));
    const plain = Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - 16)), decipher.final()]).toString("utf8");
    const parsed: unknown = JSON.parse(plain);
    if (!Array.isArray(parsed)) return null;
    const all: SealedDestination[] = parsed.map((d: unknown) => {
      const [kind, path, expiresAt] = Array.isArray(d) ? d : [];
      return { kind, path, expiresAt } as SealedDestination;
    });
    if (!fitsPurpose(row.purpose, all)) return null;
    const live = all
      .filter((d) => {
        const at = new Date(d.expiresAt).getTime();
        return !Number.isNaN(at) && at > now;
      })
      .map(({ kind, path }) => ({ kind, path }));
    return live.length > 0 ? { purpose: row.purpose, destinations: live } : null;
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

// Security: read from the token's own payload so a short link never outlives it; the page verifies the token.
export function signedTokenExpiry(longUrl: string): Date | null {
  try {
    const token = new URL(longUrl).pathname.split("/").pop() ?? "";
    const parsed: unknown = JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString("utf8"));
    const raw = parsed && typeof parsed === "object" ? (parsed as { expires_at?: unknown }).expires_at : null;
    if (typeof raw !== "string") return null;
    const at = new Date(raw);
    return Number.isNaN(at.getTime()) ? null : at;
  } catch {
    return null;
  }
}

function logIssue(outcome: string): void {
  try {
    console.warn(JSON.stringify({ event: "sms_short_link_fallback", outcome, timestamp: new Date().toISOString() }));
  } catch { }
}

export type SmsShortLinkTarget = { kind: SmsShortLinkDestinationKind; longUrl: string; expiresAt: Date };

// Constraint: null on any failure (0448 missing, a timeout); the caller keeps its long links.
export async function issueSmsShortLink(args: {
  admin: SupabaseClient;
  studioId: string;
  purpose: SmsShortLinkPurpose;
  targets: readonly SmsShortLinkTarget[];
}): Promise<string | null> {
  let origin: string | null = null;
  const sealedTargets: SealedDestination[] = [];
  for (const t of args.targets) {
    let parsed: URL;
    try {
      parsed = new URL(t.longUrl);
    } catch {
      return null;
    }
    if (parsed.search || parsed.hash || (origin !== null && parsed.origin !== origin)) return null;
    if (Number.isNaN(t.expiresAt.getTime()) || t.expiresAt.getTime() <= Date.now()) return null;
    origin = parsed.origin;
    sealedTargets.push({ kind: t.kind, path: parsed.pathname, expiresAt: t.expiresAt.toISOString() });
  }
  if (origin === null || !fitsPurpose(args.purpose, sealedTargets)) return null;
  const expiresAt = new Date(Math.max(...args.targets.map((t) => t.expiresAt.getTime())));
  try {
    const shortId = newSmsShortId();
    const sealed = sealSmsShortLink(shortId, args.purpose, sealedTargets);
    const { data, error } = await args.admin
      .rpc("issue_sms_short_link", {
        p_id_hash: sealed.idHash,
        p_studio_id: args.studioId,
        p_purpose: args.purpose,
        p_expires_at: expiresAt.toISOString(),
        p_nonce: sealed.nonce,
        p_ciphertext: sealed.ciphertext,
      })
      .abortSignal(AbortSignal.timeout(ISSUE_TIMEOUT_MS));
    if (error || data !== true) {
      logIssue(error ? "issue_failed" : "issue_refused");
      return null;
    }
    return `${origin}${SMS_SHORT_LINK_PATH}${shortId}`;
  } catch {
    logIssue("issue_threw");
    return null;
  }
}

const SINGLE_KIND: Record<Exclude<SmsShortLinkPurpose, "appointment">, SmsShortLinkDestinationKind> = {
  intake: "intake",
  manage: "manage",
  waitlist_invitation: "invitation",
};

// Constraint: any failure returns the long URL; neither URL is logged.
export async function shortenSmsLink(args: {
  admin: SupabaseClient;
  studioId: string;
  purpose: Exclude<SmsShortLinkPurpose, "appointment">;
  longUrl: string;
  expiresAt: Date;
}): Promise<string> {
  const short = await issueSmsShortLink({
    admin: args.admin,
    studioId: args.studioId,
    purpose: args.purpose,
    targets: [{ kind: SINGLE_KIND[args.purpose], longUrl: args.longUrl, expiresAt: args.expiresAt }],
  });
  return short ?? args.longUrl;
}

function logMiss(): void {
  try {
    console.warn(JSON.stringify({ event: "sms_short_link_miss", timestamp: new Date().toISOString() }));
  } catch { }
}

// Security: every miss is one lookup and one log line with no part, prefix or hash of the id.
export async function resolveSmsShortLink(admin: SupabaseClient, shortId: unknown): Promise<SmsShortLinkResolution | null> {
  const resolved = await lookup(admin, shortId);
  if (resolved === null) logMiss();
  return resolved;
}

async function lookup(admin: SupabaseClient, shortId: unknown): Promise<SmsShortLinkResolution | null> {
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

// Constraint: a manage short link expires at the appointment start, or earlier if its signed token does.
export async function issueAppointmentSmsLink(args: {
  admin: SupabaseClient;
  studioId: string;
  intakeUrl: string | null;
  manageUrl: string | null;
  appointmentStartsAt: Date;
}): Promise<string | null> {
  const targets: SmsShortLinkTarget[] = [];
  if (args.intakeUrl) {
    const expiresAt = signedTokenExpiry(args.intakeUrl);
    if (!expiresAt) return null;
    targets.push({ kind: "intake", longUrl: args.intakeUrl, expiresAt });
  }
  if (args.manageUrl) {
    const startsAt = args.appointmentStartsAt;
    if (Number.isNaN(startsAt.getTime())) return null;
    const signed = signedTokenExpiry(args.manageUrl);
    const expiresAt = signed && signed.getTime() < startsAt.getTime() ? signed : startsAt;
    targets.push({ kind: "manage", longUrl: args.manageUrl, expiresAt });
  }
  if (targets.length === 0) return null;
  const purpose: SmsShortLinkPurpose = targets.length === 2 ? "appointment" : targets[0].kind === "intake" ? "intake" : "manage";
  return issueSmsShortLink({ admin: args.admin, studioId: args.studioId, purpose, targets });
}
