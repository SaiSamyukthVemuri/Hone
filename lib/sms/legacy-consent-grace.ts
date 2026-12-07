
export const LEGACY_GRACE_STUDIOS_ENV = "HONE_SMS_LEGACY_CONSENT_GRACE_STUDIOS";
export const LEGACY_GRACE_STARTED_ENV = "HONE_SMS_LEGACY_CONSENT_GRACE_STARTED";
export const LEGACY_GRACE_UNTIL_ENV = "HONE_SMS_LEGACY_CONSENT_GRACE_UNTIL";
export const LEGACY_GRACE_MAX_DAYS = 60;

type Env = Readonly<Record<string, string | undefined>>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2}))?$/;

export function parseStudioIdList(raw: string | undefined): ReadonlySet<string> | null {
  if (raw === undefined || raw.trim() === "") return null;
  const ids = raw.split(",").map((s) => s.trim());
  if (ids.some((id) => !UUID.test(id))) return null;
  return new Set(ids.map((id) => id.toLowerCase()));
}

function parseTime(raw: string | undefined): number | null {
  if (!raw || !ISO.test(raw.trim())) return null;
  const t = Date.parse(raw.trim());
  return Number.isNaN(t) ? null : t;
}

export type LegacyGraceWindow = { studios: ReadonlySet<string>; startedAt: Date; until: Date };

export function legacyConsentGraceWindow(env: Env, now: Date): LegacyGraceWindow | null {
  const studios = parseStudioIdList(env[LEGACY_GRACE_STUDIOS_ENV]);
  const started = parseTime(env[LEGACY_GRACE_STARTED_ENV]);
  const until = parseTime(env[LEGACY_GRACE_UNTIL_ENV]);
  if (!studios || started === null || until === null) return null;
  if (until <= started || until - started > LEGACY_GRACE_MAX_DAYS * 86_400_000) return null;
  const t = now.getTime();
  if (t < started || t >= until) return null;
  return { studios, startedAt: new Date(started), until: new Date(until) };
}

export function legacyConsentGrace(env: Env, studioId: string, now: Date, rowConsentAt: string | null): boolean {
  const window = legacyConsentGraceWindow(env, now);
  if (!window || !window.studios.has(studioId.toLowerCase())) return false;
  return consentPredatesGrace(window, rowConsentAt);
}

export function consentPredatesGrace(window: LegacyGraceWindow, rowConsentAt: string | null): boolean {
  if (rowConsentAt === null) return false;
  const t = Date.parse(rowConsentAt);
  return !Number.isNaN(t) && t < window.startedAt.getTime();
}
