import "server-only";
import { parseHelpContact, parseSmsDisplayName } from "./sms-identity";
import { consumeOwnerTestVerification, type TestVerificationStore, type VerificationCodeSender } from "./test-phone-verification";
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
import { PICKER_CONSENT_VERSION, PICKER_CONSENT_WORDING } from "./sender-picker-copy";
import type { OwnerConsentRecorder } from "./owner-consent";
import { senderPricing } from "./sender-pricing";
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
  /** The durable owner-consent write (0425). Injected; a failed write refuses the claim. */
  consents: OwnerConsentRecorder;
  /** 0425's one-time-code verifications of the owner's test number. A setup must consume one for the number it will text. */
  testVerifications: TestVerificationStore;
};

export { PICKER_CONSENT_VERSION, PICKER_CONSENT_WORDING } from "./sender-picker-copy";
export type PickerConsent = { testText: boolean; clientsOptIn: boolean };
/** Sam, 6 Dec (option A): the short name texts carry and the HELP contact, each typed or prefilled, and explicitly confirmed. */
export type PickerIdentity = { displayName: string; helpContact: string; confirmed: boolean };

export type PickerRefusal =
  | "not_owner"
  | "consent_required"
  | "consent_record_failed"
  | "test_number_not_verified"
  | "identity_invalid"
  | "identity_not_confirmed"
  | "pricing_not_confirmed"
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

/**
 * Who texts the owner's one-time code. NONE yet, in every mode, so the picker cannot complete anywhere (fail closed). The live sender waits
 * on the sms-controls lane's outbound allowlist and fence and on the Twilio Verify vs Hone-sender decision; the fake provider has no
 * channel a person could read a code from, and a code is never logged. A sender added here MUST pass the same controls as every other
 * text (#1998): either go through the gated mobile-verification flow, or check studioMaySendSms before any provider call and fence with
 * outboundSmsFence inside its live adapter, and be added to tests/source-guards/sms-verify-and-test-send-controls-guard.test.ts.
 */
export function pickerCodeSender(_env: PickerEnv): VerificationCodeSender | null {
  return null;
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
 * Before anything is claimed: who pays must be configured (Sam, 6 Dec), both confirmations must be ticked, and the owner's consent must be
 * DURABLY recorded (0425). Any failure refuses here, before the claim and before any provider call. No phone number is recorded.
 */
async function preClaimGate(
  ctx: PickerContext,
  consent: PickerConsent | undefined,
  action: "select" | "connect",
  test: { destination: string; verificationId: string },
  identity: PickerIdentity | undefined,
): Promise<PickerRefusal | null> {
  if (!senderPricing(ctx.env).payer) return "pricing_not_confirmed";
  if (!consent || consent.testText !== true || consent.clientsOptIn !== true) return "consent_required";
  // Checked before the verification is spent, so a correctable mistake costs the owner no new code.
  const name = parseSmsDisplayName(identity?.displayName ?? "");
  const contact = parseHelpContact(identity?.helpContact ?? "");
  if (!name.ok || !contact.ok) return "identity_invalid";
  if (identity?.confirmed !== true) return "identity_not_confirmed";
  // Sam, 6 Dec: the number the test text goes to was proved by a one-time code, for this owner and studio, within ten minutes, and the
  // proof is spent here. Before the consent record, so an unverified attempt leaves nothing behind.
  const proved = await consumeOwnerTestVerification({
    store: ctx.testVerifications,
    env: ctx.env,
    studioId: ctx.actor.studioId,
    ownerUserId: ctx.actor.userId,
    verificationId: test.verificationId,
    phone: test.destination,
  });
  if (!proved.ok) return "test_number_not_verified";
  const written = await ctx.consents.record({
    studioId: ctx.actor.studioId,
    ownerUserId: ctx.actor.userId,
    version: PICKER_CONSENT_VERSION,
    text: { testText: PICKER_CONSENT_WORDING.testText, clientsOptIn: PICKER_CONSENT_WORDING.clientsOptIn },
    acceptedTestText: consent.testText,
    acceptedClientsOptIn: consent.clientsOptIn,
    action,
    smsDisplayName: name.value,
    helpContact: contact.value,
  });
  return written.ok ? null : "consent_record_failed";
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
  input: { country: string; areaCode: string | null; phoneNumber: string; testDestination: string; testVerificationId: string; consent: PickerConsent; identity: PickerIdentity },
): Promise<PickerSelectResult> {
  const refused = gate(ctx);
  if (refused) return { ok: false, result: "refused", reason: refused };
  const urls = pickerWebhookUrls(ctx.env);
  if (!urls) return { ok: false, result: "refused", reason: "webhook_base_missing" };
  const country = input.country.trim().toUpperCase();
  const testDestination = normalizePhoneForSms(input.testDestination);
  if (!isCountry(country) || !testDestination) return { ok: false, result: "refused", reason: "invalid_input" };
  const noConsent = await preClaimGate(ctx, input.consent, "select", { destination: testDestination, verificationId: input.testVerificationId }, input.identity);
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
  input: { country: string; phoneNumber: string; messagingServiceSid: string; testDestination: string; testVerificationId: string; consent: PickerConsent; identity: PickerIdentity },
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
  const noConsent = await preClaimGate(ctx, input.consent, "connect", { destination: testDestination, verificationId: input.testVerificationId }, input.identity);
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
