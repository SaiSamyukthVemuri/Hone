import { matchesUsSetup, type UsSetupAccess } from "./us-texting-access";
import { TEXTS_WAIT_FROM } from "./new-studio-texts";
import { honeRegistrationRequested } from "./twilio-account";

export const SMS_STUDIO_ALLOWLIST_ENV = "HONE_SMS_STUDIO_ALLOWLIST";

export const SMS_OWN_NUMBER_STUDIOS_ENV = "HONE_SMS_OWN_NUMBER_STUDIOS";

export const STUDIO_NOT_ALLOWLISTED = "studio_not_allowlisted" as const;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type StudioAllowlist = { ok: true; studioIds: ReadonlySet<string> } | { ok: false; reason: "unset" | "malformed" };

export function parseSmsStudioAllowlist(raw: string | undefined): StudioAllowlist {
  if (raw === undefined || raw.trim() === "") return { ok: false, reason: "unset" };
  const ids = raw.split(",").map((part) => part.trim().toLowerCase());
  if (ids.some((id) => !UUID_RE.test(id))) return { ok: false, reason: "malformed" };
  return { ok: true, studioIds: new Set(ids) };
}

let cached: { raw: string | undefined; parsed: StudioAllowlist } | null = null;

function currentAllowlist(env: Record<string, string | undefined>): StudioAllowlist {
  const raw = env[SMS_STUDIO_ALLOWLIST_ENV];
  if (cached === null || cached.raw !== raw) cached = { raw, parsed: parseSmsStudioAllowlist(raw) };
  return cached.parsed;
}

export function studioMaySendSms(
  studioId: unknown,
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (typeof studioId !== "string") return false;
  const list = currentAllowlist(env);
  return list.ok && list.studioIds.has(studioId.trim().toLowerCase());
}

export type SetupStudio = {
  studioId: string;
  studioCreatedAt: string;
  userId?: string;
  actorUserId?: string;
  usAccess?: UsSetupAccess;
};

export function ownNumberPilotRequired(env: Record<string, string | undefined>): boolean {
  return honeRegistrationRequested(env)
    || (env.HONE_SMS_PROVISIONING_FAKE === "allow" && !env.VERCEL_ENV);
}

// Constraint: single-studio registration requires one canonical ID and never the shared sender list.
export function numberInScope(studioId: string, env: Record<string, string | undefined> = process.env): boolean {
  if (!ownNumberPilotRequired(env)) return true;
  const enrolled = env[SMS_OWN_NUMBER_STUDIOS_ENV];
  return typeof enrolled === "string" && enrolled.length === 36 && UUID_RE.test(enrolled) && enrolled === studioId;
}

// Constraint: a dedicated-number pilot invitation selects a studio, never a free plan.
export function numberPlanException(studioId: string, env: Record<string, string | undefined> = process.env): boolean {
  return !ownNumberPilotRequired(env) && studioNamedForOwnNumber(studioId, env);
}

// Constraint: the shared-number list never opens setup; unset, empty or malformed names no earlier studio.
export function studioMaySetUpTexts(studio: SetupStudio, env: Record<string, string | undefined> = process.env): boolean {
  // Security: a forged or mismatched handle can never fall back to the legacy list.
  if (studio.usAccess !== undefined) return matchesUsSetup(studio.usAccess, studio.studioId, studio.actorUserId ?? studio.userId);
  if (!numberInScope(studio.studioId, env)) return false;
  return Date.parse(studio.studioCreatedAt) >= TEXTS_WAIT_FROM || studioNamedForOwnNumber(studio.studioId, env);
}

export function studioNamedForOwnNumber(studioId: string, env: Record<string, string | undefined> = process.env): boolean {
  const named = parseSmsStudioAllowlist(env[SMS_OWN_NUMBER_STUDIOS_ENV]);
  return named.ok && named.studioIds.has(studioId.trim().toLowerCase());
}

export type SharedSenderPermission = "allowed" | "not_listed" | "malformed" | "unset";

// Constraint: only listed studios use the shared number; unset, empty or malformed means none.
export function sharedSenderPermission(studioId: unknown, env: Record<string, string | undefined> = process.env): SharedSenderPermission {
  if (typeof studioId !== "string") return "not_listed";
  const list = currentAllowlist(env);
  if (!list.ok) return list.reason;
  return list.studioIds.has(studioId.trim().toLowerCase()) ? "allowed" : "not_listed";
}
