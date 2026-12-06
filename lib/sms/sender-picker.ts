import "server-only";
import {
  provisionStudioSmsSender,
  searchAvailableSenderNumbers,
  type ProvisionOutcome,
  type ProvisioningStore,
  type SearchOutcome,
} from "./provisioning";
import { adoptExistingStudioSmsSender, type AdoptionOutcome } from "./adoption";
import { SMS_STATUS_CALLBACK_PATH } from "./delivery-ledger";
import { normalizePhoneForSms } from "./phone";
import { PICKER_CONSENT_VERSION } from "./sender-picker-copy";
import type { SmsProvisioningProvider } from "./provider/types";

// HON-93 (e): the owner selects a new number or connects one the studio already holds.
//
// This file decides only WHO may ask, WHICH provider answers, and WHERE Twilio is pointed. Every provider effect and every state change
// stays in provisionStudioSmsSender / adoptExistingStudioSmsSender and 0191's claim, lease and finalize. 0191 already keeps ONE live
// sender per studio (studio_sms_senders_one_live_per_studio): a second request while one is live is `already_active` or `in_progress`,
// never a second number.
//
// A sender made here is ACTIVE but not yet APPROVED: 0423 sends only once its A2P campaign binding is `verified`. So nothing here can
// make a studio text a client.
//
// Provider choice, fail closed:
//   - live Twilio only when the deployment armed it (HONE_SMS_PROVISIONING_LIVE=true plus account credentials);
//   - the in-process fake only when explicitly allowed (HONE_SMS_PROVISIONING_FAKE=allow), and never on a production deployment, so a
//     fake SID can never be recorded where real texts would follow;
//   - otherwise `not_available`: the page says number setup is not switched on, and nothing is claimed.

export const SENDER_PICKER_COUNTRIES = ["US", "CA"] as const;
export type SenderPickerCountry = (typeof SENDER_PICKER_COUNTRIES)[number];

export const INBOUND_SMS_PATH = "/api/twilio/inbound-sms";

export type PickerActor = { role: string; userId: string; studioId: string; studioName: string };

export type PickerEnv = Record<string, string | undefined>;

export type PickerContext = {
  actor: PickerActor;
  env: PickerEnv;
  /** Resolves the provider the env allows, or null. Injected so tests never construct the live client. */
  provider: SmsProvisioningProvider | null;
  store: ProvisioningStore;
};

export { PICKER_CONSENT_VERSION, PICKER_CONSENT_WORDING } from "./sender-picker-copy";
export type PickerConsent = { testText: boolean; clientsOptIn: boolean };

export type PickerRefusal =
  | "not_owner"
  | "consent_required"
  | "not_available"
  | "webhook_base_missing"
  | "invalid_input";

export type PickerSearchResult = SearchOutcome | { ok: false; reason: PickerRefusal };
export type PickerSelectResult = ProvisionOutcome | { ok: false; result: "refused"; reason: PickerRefusal };
export type PickerConnectResult = AdoptionOutcome | { ok: false; result: "refused"; reason: PickerRefusal };

const MESSAGING_SERVICE_SID = /^MG[0-9a-fA-F]{32}$/;

/** Which provider this deployment may use for number setup, or null (fail closed). */
export function pickerProviderKind(env: PickerEnv): "live" | "fake" | null {
  const liveArmed =
    env.HONE_SMS_PROVISIONING_LIVE === "true" && Boolean(env.TWILIO_ACCOUNT_SID) && Boolean(env.TWILIO_AUTH_TOKEN);
  if (liveArmed) return "live";
  if (env.HONE_SMS_PROVISIONING_FAKE === "allow" && env.VERCEL_ENV !== "production") return "fake";
  return null;
}

/** The two URLs Twilio must call for this deployment, from TWILIO_WEBHOOK_BASE_URL only. Null when unset or not http(s). */
export function pickerWebhookUrls(env: PickerEnv): { inbound: string; status: string } | null {
  const base = env.TWILIO_WEBHOOK_BASE_URL;
  if (!base) return null;
  let parsed: URL;
  try {
    parsed = new URL(base);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  const origin = base.replace(/\/+$/, "");
  return { inbound: `${origin}${INBOUND_SMS_PATH}`, status: `${origin}${SMS_STATUS_CALLBACK_PATH}` };
}

function isCountry(value: string): value is SenderPickerCountry {
  return (SENDER_PICKER_COUNTRIES as readonly string[]).includes(value);
}

/** The provisioning test text. Names the studio and nothing else; it goes only to the number the owner typed. */
export function pickerTestBody(studioName: string): string {
  const name = studioName.trim() || "your studio";
  return `Hone: this number is now set up to send ${name}'s appointment texts. No reply needed.`;
}

function gate(ctx: PickerContext): PickerRefusal | null {
  if (ctx.actor.role !== "owner") return "not_owner";
  if (!ctx.provider) return "not_available";
  return null;
}

/**
 * Both confirmations, or nothing is claimed. The accepted consent is recorded as a structured event (studio, actor, wording version, time,
 * action) BEFORE the claim, with no phone number in it. A durable database record of it would need a migration; this is the log record.
 */
function consentGate(ctx: PickerContext, consent: PickerConsent | undefined, action: "select" | "connect"): PickerRefusal | null {
  if (!consent || consent.testText !== true || consent.clientsOptIn !== true) return "consent_required";
  console.log(
    JSON.stringify({
      event: "sms_sender_owner_consent",
      studioId: ctx.actor.studioId,
      actorUserId: ctx.actor.userId,
      version: PICKER_CONSENT_VERSION,
      action,
      timestamp: new Date().toISOString(),
    }),
  );
  return null;
}

/** Search numbers to choose from. Read-only at the provider: nothing is claimed, bought or held. */
export async function pickerSearch(
  ctx: PickerContext,
  input: { country: string; areaCode: string | null },
): Promise<PickerSearchResult> {
  const refused = gate(ctx);
  if (refused) return { ok: false, reason: refused };
  const country = input.country.trim().toUpperCase();
  if (!isCountry(country)) return { ok: false, reason: "invalid_input" };
  return searchAvailableSenderNumbers({ provider: ctx.provider!, country, areaCode: input.areaCode });
}

/** Select one searched number: 0191's claim, then purchase, service, webhooks and a real test, then `active` only on proof. */
export async function pickerSelect(
  ctx: PickerContext,
  input: { country: string; areaCode: string | null; phoneNumber: string; testDestination: string; consent: PickerConsent },
): Promise<PickerSelectResult> {
  const refused = gate(ctx);
  if (refused) return { ok: false, result: "refused", reason: refused };
  const urls = pickerWebhookUrls(ctx.env);
  if (!urls) return { ok: false, result: "refused", reason: "webhook_base_missing" };
  const country = input.country.trim().toUpperCase();
  const testDestination = normalizePhoneForSms(input.testDestination);
  if (!isCountry(country) || !testDestination) return { ok: false, result: "refused", reason: "invalid_input" };
  const noConsent = consentGate(ctx, input.consent, "select");
  if (noConsent) return { ok: false, result: "refused", reason: noConsent };
  return provisionStudioSmsSender({
    store: ctx.store,
    provider: ctx.provider!,
    studioId: ctx.actor.studioId,
    actorUserId: ctx.actor.userId,
    country,
    areaCode: input.areaCode,
    phoneNumber: input.phoneNumber,
    inboundWebhookUrl: urls.inbound,
    statusCallbackUrl: urls.status,
    testDestination,
    serviceLabel: `Hone studio ${ctx.actor.studioId}`,
    testBody: pickerTestBody(ctx.actor.studioName),
  });
}

/** Connect a number and Messaging Service the studio already holds. Proves ownership and membership; never buys, never reconfigures. */
export async function pickerConnect(
  ctx: PickerContext,
  input: { country: string; phoneNumber: string; messagingServiceSid: string; testDestination: string; consent: PickerConsent },
): Promise<PickerConnectResult> {
  const refused = gate(ctx);
  if (refused) return { ok: false, result: "refused", reason: refused };
  const urls = pickerWebhookUrls(ctx.env);
  if (!urls) return { ok: false, result: "refused", reason: "webhook_base_missing" };
  const country = input.country.trim().toUpperCase();
  const phoneNumber = normalizePhoneForSms(input.phoneNumber);
  const testDestination = normalizePhoneForSms(input.testDestination);
  const service = input.messagingServiceSid.trim();
  if (!isCountry(country) || !phoneNumber || !testDestination || !MESSAGING_SERVICE_SID.test(service)) {
    return { ok: false, result: "refused", reason: "invalid_input" };
  }
  const noConsent = consentGate(ctx, input.consent, "connect");
  if (noConsent) return { ok: false, result: "refused", reason: noConsent };
  return adoptExistingStudioSmsSender({
    store: ctx.store,
    provider: ctx.provider!,
    studioId: ctx.actor.studioId,
    actorUserId: ctx.actor.userId,
    country,
    phoneNumber,
    messagingServiceSid: service,
    requiredInboundWebhookUrl: urls.inbound,
    requiredStatusCallbackUrl: urls.status,
    testDestination,
    testBody: pickerTestBody(ctx.actor.studioName),
  });
}
