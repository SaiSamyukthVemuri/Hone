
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

// Constraint: setting up an own number never grants the shared number; unset, empty or malformed adds nobody.
export function studioMaySetUpOwnNumber(
  studioId: unknown,
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (studioMaySendSms(studioId, env)) return true;
  if (typeof studioId !== "string") return false;
  const raw = env[SMS_OWN_NUMBER_STUDIOS_ENV];
  if (raw?.trim() === "all") return true;
  const list = parseSmsStudioAllowlist(raw);
  return list.ok && list.studioIds.has(studioId.trim().toLowerCase());
}

export type SharedSenderPermission = "allowed" | "not_listed" | "malformed" | "unset";

// Constraint: only listed studios use the shared number; unset, empty or malformed means none.
export function sharedSenderPermission(studioId: unknown, env: Record<string, string | undefined> = process.env): SharedSenderPermission {
  if (typeof studioId !== "string") return "not_listed";
  const list = currentAllowlist(env);
  if (!list.ok) return list.reason;
  return list.studioIds.has(studioId.trim().toLowerCase()) ? "allowed" : "not_listed";
}
