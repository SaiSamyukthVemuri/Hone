import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { currentMessagingServiceSid, currentSmsSender } from "./consent-ledger";
import { rpcAcrossStackSignatures } from "./stack-objects";
import type { SmsDestinationScope } from "./phone";
import { SMS_STUDIO_ALLOWLIST_ENV, sharedSenderPermission } from "./studio-allowlist";
import { SMS_SHARED_SENDER_COUNTRIES_ENV, sharedSenderCountries } from "./shared-sender-countries";
import { readStudioSmsCountry } from "./studio-country";
import { readLegacyStopSender, readStudioSmsPauseState } from "./studio-pause";
import { onSyntheticKappa, syntheticSharedSender } from "./kappa-simulation";
import { readSharedNumberSetup } from "./shared-number-setup";
import { accountAgrees, checkSenderAccount } from "./sender-account";
import { accountForCountry, accountForNumber, alertIfSameAccount, sendingCredentials, type TwilioAccount } from "./twilio-account";

export type StudioSenderRefusal =
  | "no_active_sender"
  | "ambiguous_active_sender"
  | "read_failed";

// Constraint: an approved own number wins; else the shared one, for a Canadian studio listed or approved by Hone.
export type StudioSenderResolution =
  | { ok: true; source: "studio"; account: TwilioAccount; messagingServiceSid: string; senderE164: string }
  | { ok: true; source: "shared"; account: "ca"; messagingServiceSid: string | null; senderE164: string }
  | { ok: false; reason: StudioSenderRefusal; usSendingClosed?: true };

type SenderRow = { messaging_service_sid: string | null; phone_number: string | null };

const E164 = /^\+[1-9][0-9]{7,14}$/;
// Constraint: the shared Canadian From is taken literally; a value that only normalizes refuses.
const SHARED_CA_FROM = /^\+1[0-9]{10}$/;
const CANADA_ONLY: SmsDestinationScope = new Set(["CA"] as const);

export async function resolveStudioSmsSender(
  admin: SupabaseClient,
  studioId: string,
  env: Record<string, string | undefined> = process.env,
): Promise<StudioSenderResolution> {
  if (typeof studioId !== "string" || studioId.trim().length === 0) {
    return { ok: false, reason: "read_failed" };
  }

  const approved = await rpcAcrossStackSignatures(admin, "resolve_approved_studio_sms_sender", [{ p_studio_id: studioId }]);
  if (!approved.ok && approved.notApplied) return sharedSenderFor(admin, studioId, env);
  if (!approved.ok) return { ok: false, reason: "read_failed" };
  const data = approved.data;

  if (!Array.isArray(data)) return { ok: false, reason: "read_failed" };

  if (data.length === 0) return sharedSenderFor(admin, studioId, env);
  if (data.length > 1) return { ok: false, reason: "ambiguous_active_sender" };

  const sid = (data[0] as SenderRow | null)?.messaging_service_sid;

  if (typeof sid !== "string" || sid.trim().length === 0) {
    return { ok: false, reason: "read_failed" };
  }

  const number = (data[0] as SenderRow | null)?.phone_number;
  if (typeof number !== "string" || !E164.test(number)) {
    return { ok: false, reason: "read_failed" };
  }

  // Security: the studio's verified country picks the account, never the recipient; no other account is tried.
  const country = await readStudioSmsCountry(admin, studioId);
  const account = accountForCountry(country);
  if (!account) {
    console.error(JSON.stringify({ event: "sms_own_sender_without_country", country, timestamp: new Date().toISOString() }));
    return { ok: false, reason: "read_failed" };
  }
  if (accountForNumber(number, env) !== account) {
    await alertCountryMismatch(studioId);
    return { ok: false, reason: "read_failed" };
  }
  if (!accountAgrees(await checkSenderAccount(admin, account, { studioId, phoneNumber: number }))) return { ok: false, reason: "read_failed" };
  if (account === "us" && !onSyntheticKappa() && !sendingCredentials("us", env)) {
    await alertIfSameAccount(env);
    return { ok: false, reason: "no_active_sender", usSendingClosed: true };
  }

  return { ok: true, source: "studio", account, messagingServiceSid: sid, senderE164: number };
}

const alertedMismatch = new Set<string>();
async function alertCountryMismatch(studioId: string): Promise<void> {
  console.error(JSON.stringify({ event: "sms_sender_country_mismatch", timestamp: new Date().toISOString() }));
  if (alertedMismatch.has(studioId)) return;
  alertedMismatch.add(studioId);
  try {
    const { recordOpsAlert } = await import("@/lib/ops/alerts");
    await recordOpsAlert({
      severity: "critical",
      event: "sms_sender_country_mismatch",
      message: "A studio's own texting number is not from the studio's verified country, so none of its texts are sent.",
      studioId,
      route: "lib/sms/studio-sender",
      safeDetails: {},
    });
  } catch {
  }
}

async function sharedSenderFor(
  admin: SupabaseClient,
  studioId: string,
  env: Record<string, string | undefined>,
): Promise<StudioSenderResolution> {
  const permission = sharedSenderPermission(studioId, env);
  if (permission === "malformed") await alertMalformedAllowlist(env);
  if (permission === "unset") await alertUnsetAllowlist(env);
  if (permission === "malformed") return { ok: false, reason: "no_active_sender" };
  // Security: no request state can stop a listed studio's texts; synthetic Kappa always asks.
  if (permission !== "allowed" || onSyntheticKappa()) {
    const request = await readSharedNumberSetup(admin, studioId);
    // Constraint: an unreadable request refuses as an unlisted studio always has, so the allowlist alarm still fires.
    if (request.kind === "unreadable") {
      console.error(JSON.stringify({ event: "sms_shared_number_request_unreadable", timestamp: new Date().toISOString() }));
    }
    if (request.kind !== "approved") return { ok: false, reason: "no_active_sender" };
  }
  const countries = sharedSenderCountries(env);
  if (!countries.ok) {
    await alertMalformedSharedCountries(env);
    return { ok: false, reason: "no_active_sender" };
  }
  const country = await readStudioSmsCountry(admin, studioId);
  if (country === "read_failed") return { ok: false, reason: "read_failed" };
  // Security: the shared number is Canadian; no configuration admits another country's studio.
  if (country !== "CA" || !countries.countries.has(country)) {
    console.error(JSON.stringify({ event: "sms_shared_sender_not_canadian_studio", country, timestamp: new Date().toISOString() }));
    return { ok: false, reason: "no_active_sender" };
  }
  const service = currentMessagingServiceSid(env);
  const raw = env.TWILIO_FROM_NUMBER || syntheticSharedSender();
  if (raw === undefined || !SHARED_CA_FROM.test(raw)) return { ok: false, reason: "no_active_sender" };
  const from = currentSmsSender({ ...env, TWILIO_FROM_NUMBER: raw });
  // Security: use the same verified number for consent and provider delivery.
  if (from !== raw) return { ok: false, reason: "no_active_sender" };
  const pause = await readStudioSmsPauseState(admin, studioId);
  if (pause === "unknown") return { ok: false, reason: "read_failed" };
  if (pause === "paused") return { ok: false, reason: "no_active_sender" };
  // Security: once a studio's own number has a keyword row or a carry marker, no shared fallback.
  const own = await rpcAcrossStackSignatures(admin, "studio_sms_shared_fallback_refused", [{ p_studio_id: studioId }]);
  if (!own.ok && !own.notApplied) return { ok: false, reason: "read_failed" };
  if (own.ok && own.data !== false) return own.data === true ? { ok: false, reason: "no_active_sender" } : { ok: false, reason: "read_failed" };
  const legacy = await readLegacyStopSender(admin);
  if (!legacy.ok) return { ok: false, reason: "read_failed" };
  // Security: pre-stack STOPs are keyed to the number the operator named; any other shared number would skip them.
  if (legacy.sender !== null && legacy.sender !== from) return { ok: false, reason: "no_active_sender" };
  return { ok: true, source: "shared", account: "ca", messagingServiceSid: service, senderE164: from };
}

let alertedAllowlist: string | undefined;
async function alertMalformedAllowlist(env: Record<string, string | undefined>): Promise<void> {
  const raw = env[SMS_STUDIO_ALLOWLIST_ENV];
  console.error(JSON.stringify({ event: "sms_studio_allowlist_malformed", timestamp: new Date().toISOString() }));
  if (alertedAllowlist === raw) return;
  alertedAllowlist = raw;
  try {
    const { recordOpsAlert } = await import("@/lib/ops/alerts");
    await recordOpsAlert({
      severity: "critical",
      event: "sms_studio_allowlist_malformed",
      message: "HONE_SMS_STUDIO_ALLOWLIST is set but malformed, so no studio texts from the shared sender. Fix it or unset it.",
      route: "lib/sms/studio-sender",
      safeDetails: {},
    });
  } catch {
  }
}

// Security: the shared number texts only phones in its configured countries; a malformed list admits none.
const OWN_SENDER_SCOPE: SmsDestinationScope = new Set(["CA", "US"] as const);
const NO_DESTINATIONS: SmsDestinationScope = new Set();
export function smsDestinationScope(
  sender: Pick<Extract<StudioSenderResolution, { ok: true }>, "source">,
  env: Record<string, string | undefined> = process.env,
): SmsDestinationScope {
  if (sender.source === "studio") return OWN_SENDER_SCOPE;
  const countries = sharedSenderCountries(env);
  // Security: the shared number is Canadian and texts Canadian phones only (owner, 13 Dec); no setting widens it.
  return countries.ok && countries.countries.has("CA") ? CANADA_ONLY : NO_DESTINATIONS;
}

let alertedUnset = false;
async function alertUnsetAllowlist(env: Record<string, string | undefined>): Promise<void> {
  if (env.VERCEL_ENV !== "production") return;
  console.error(JSON.stringify({ event: "sms_studio_allowlist_unset", timestamp: new Date().toISOString() }));
  if (alertedUnset) return;
  alertedUnset = true;
  try {
    const { recordOpsAlert } = await import("@/lib/ops/alerts");
    await recordOpsAlert({
      severity: "critical",
      event: "sms_studio_allowlist_unset",
      message: "HONE_SMS_STUDIO_ALLOWLIST is unset in production, so only a studio whose request Hone approved texts from the shared notification number. Set it to the studios approved for it.",
      route: "lib/sms/studio-sender",
      safeDetails: {},
    });
  } catch {
  }
}

let alertedCountries: string | undefined;
async function alertMalformedSharedCountries(env: Record<string, string | undefined>): Promise<void> {
  const raw = env[SMS_SHARED_SENDER_COUNTRIES_ENV];
  console.error(JSON.stringify({ event: "sms_shared_sender_countries_malformed", timestamp: new Date().toISOString() }));
  if (alertedCountries === raw) return;
  alertedCountries = raw;
  try {
    const { recordOpsAlert } = await import("@/lib/ops/alerts");
    await recordOpsAlert({
      severity: "critical",
      event: "sms_shared_sender_countries_malformed",
      message: "HONE_SMS_SHARED_SENDER_COUNTRIES is set but malformed, so no studio texts from the shared sender. Fix it or unset it.",
      route: "lib/sms/studio-sender",
      safeDetails: {},
    });
  } catch {
  }
}

export function skipReasonForSenderRefusal(
  reason: StudioSenderRefusal,
): "no_approved_sender" | "sender_read_failed" {
  return reason === "no_active_sender" ? "no_approved_sender" : "sender_read_failed";
}

export function studioSenderAllowsSend(
  resolution: StudioSenderResolution,
): resolution is Extract<StudioSenderResolution, { ok: true }> {
  return resolution.ok === true;
}
