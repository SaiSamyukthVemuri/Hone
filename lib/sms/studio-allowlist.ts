// HON-93: WHICH STUDIOS MAY SEND SMS AT ALL (the one-studio pilot gate).
//
// Every SMS Hone sends today leaves from ONE shared Hone sender (lib/sms/twilio.ts sendSmsSafely). Sam's pilot rule: appointment texts
// for exactly the studios an operator names, and nothing for anyone else, whatever a studio owner switches on in Settings. This is that
// gate. It is read at send time, before any provider call, by every path that calls sendSmsSafely:
//   - passesConsentGate (lib/sms/consent-gate.ts): appointment confirmations and both reminders;
//   - sendWaitlistInvitationSms (lib/waitlist/delivery/sms.ts) and sendWaitlistJoinAckSms (lib/waitlist/delivery/join-ack-sms.ts).
// tests/source-guards/sms-studio-allowlist-guard.test.ts fails if a new sendSmsSafely caller appears without it.
//
// FAIL CLOSED. HONE_SMS_STUDIO_ALLOWLIST is a comma-separated list of studio UUIDs (spaces around commas allowed).
//   - unset or empty: NO studio may send;
//   - any entry that is not a UUID (a typo, a trailing comma, a wildcard): the WHOLE value is malformed, and NO studio may send.
// There is no "allow all" value. A skipped send is recorded with the reason STUDIO_NOT_ALLOWLISTED, never as an error.
//
// PRODUCTION. Once this ships, a deployment without the variable sends no SMS. The variable must be set, with the studios that text
// today, in the same deploy step.

export const SMS_STUDIO_ALLOWLIST_ENV = "HONE_SMS_STUDIO_ALLOWLIST";

/** The skip reason a send refused by this gate records. */
export const STUDIO_NOT_ALLOWLISTED = "studio_not_allowlisted" as const;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type StudioAllowlist = { ok: true; studioIds: ReadonlySet<string> } | { ok: false; reason: "unset" | "malformed" };

/** Strict parse. Pure. Ids are compared lower-cased. */
export function parseSmsStudioAllowlist(raw: string | undefined): StudioAllowlist {
  if (raw === undefined || raw.trim() === "") return { ok: false, reason: "unset" };
  const ids = raw.split(",").map((part) => part.trim().toLowerCase());
  if (ids.some((id) => !UUID_RE.test(id))) return { ok: false, reason: "malformed" };
  return { ok: true, studioIds: new Set(ids) };
}

// Parsed once per distinct value (the env does not change inside a running deployment; tests change it, so the cache is keyed by value).
let cached: { raw: string | undefined; parsed: StudioAllowlist } | null = null;

function currentAllowlist(env: Record<string, string | undefined>): StudioAllowlist {
  const raw = env[SMS_STUDIO_ALLOWLIST_ENV];
  if (cached === null || cached.raw !== raw) cached = { raw, parsed: parseSmsStudioAllowlist(raw) };
  return cached.parsed;
}

/** True only when the allowlist parses and names this studio. Anything else (unset, malformed, absent, a non-string id) is false. */
export function studioMaySendSms(
  studioId: unknown,
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (typeof studioId !== "string") return false;
  const list = currentAllowlist(env);
  return list.ok && list.studioIds.has(studioId.trim().toLowerCase());
}
