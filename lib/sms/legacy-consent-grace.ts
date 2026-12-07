// HON-93 transition plan §2b Option 1 (Sam, 6 Dec): a per-studio LEGACY-CONSENT GRACE. A listed studio's clients whose only consent is
// the old row-only sms_consent_at (no worded ledger consent) keep their APPOINTMENT texts until the grace ends, while they re-consent.
//
// THREE env vars, all required, all fail closed (unset, malformed, not yet started, past, or longer than the hard maximum = no grace):
//   HONE_SMS_LEGACY_CONSENT_GRACE_STUDIOS  strict comma-separated studio UUID list; one bad entry voids the whole list
//   HONE_SMS_LEGACY_CONSENT_GRACE_STARTED  ISO date/time the grace was enabled
//   HONE_SMS_LEGACY_CONSENT_GRACE_UNTIL    ISO date/time the grace ends (exclusive); at most 60 days after STARTED, or no grace at all
//
// It never creates consent, never overrides a STOP (the verdict checks STOP/START first), covers only the two appointment purposes, and
// is read only by the appointment permission check: waitlist texts never consult it. Pure: no I/O beyond the env it is handed.

export const LEGACY_GRACE_STUDIOS_ENV = "HONE_SMS_LEGACY_CONSENT_GRACE_STUDIOS";
export const LEGACY_GRACE_STARTED_ENV = "HONE_SMS_LEGACY_CONSENT_GRACE_STARTED";
export const LEGACY_GRACE_UNTIL_ENV = "HONE_SMS_LEGACY_CONSENT_GRACE_UNTIL";
/** The hard maximum the code refuses to exceed (Sam, 6 Dec). */
export const LEGACY_GRACE_MAX_DAYS = 60;

type Env = Readonly<Record<string, string | undefined>>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2}))?$/;

/** A strict studio-id list: every entry a UUID, no empty entries. Null when unset or anything is malformed. */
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

/** The configured window, or null when there is no valid, current grace. */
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

/**
 * Whether a row-only consent recorded at `rowConsentAt` may send this studio's appointment texts right now. Only a consent that PREDATES
 * the grace start is legacy (Codex P2 4820136861): a stamp written after it (a first booking whose worded consent was refused for a stale
 * or missing wording version, or failed to save) never acquires grace. A missing or unreadable time fails closed.
 */
export function legacyConsentGrace(env: Env, studioId: string, now: Date, rowConsentAt: string | null): boolean {
  const window = legacyConsentGraceWindow(env, now);
  if (!window || !window.studios.has(studioId.toLowerCase())) return false;
  return consentPredatesGrace(window, rowConsentAt);
}

/** True only when the row consent time parses and is strictly earlier than the grace start. */
export function consentPredatesGrace(window: LegacyGraceWindow, rowConsentAt: string | null): boolean {
  if (rowConsentAt === null) return false;
  const t = Date.parse(rowConsentAt);
  return !Number.isNaN(t) && t < window.startedAt.getTime();
}
