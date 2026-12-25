import { TEXTS_WAIT_FROM } from "./new-studio-texts";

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

export type SetupStudio = { studioId: string; studioCreatedAt: string };

// Constraint: the shared-number list never opens setup; unset, empty or malformed names no earlier studio.
export function studioMaySetUpTexts(studio: SetupStudio, env: Record<string, string | undefined> = process.env): boolean {
  // Constraint: every studio on synthetic Kappa is made up, so all of them may walk the setup.
  if (process.env.KAPPA_OWNER_ACCEPTANCE === "true") return true;
  if (Date.parse(studio.studioCreatedAt) >= TEXTS_WAIT_FROM) return true;
  const named = parseSmsStudioAllowlist(env[SMS_OWN_NUMBER_STUDIOS_ENV]);
  return named.ok && named.studioIds.has(studio.studioId.trim().toLowerCase());
}

export type SharedSenderPermission = "allowed" | "not_listed" | "malformed" | "unset";

// Constraint: only listed studios use the shared number; unset, empty or malformed means none.
export function sharedSenderPermission(studioId: unknown, env: Record<string, string | undefined> = process.env): SharedSenderPermission {
  if (typeof studioId !== "string") return "not_listed";
  const list = currentAllowlist(env);
  if (!list.ok) return list.reason;
  return list.studioIds.has(studioId.trim().toLowerCase()) ? "allowed" : "not_listed";
}
