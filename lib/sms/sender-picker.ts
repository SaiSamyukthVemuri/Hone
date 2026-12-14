import "server-only";
import { parseHelpContact, parseSmsDisplayName } from "./sms-identity";
import { consumeOwnerTestVerification, type TestVerificationStore } from "./test-phone-verification";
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
import { pickerConsentFor } from "./sender-picker-copy";
import type { OwnerConsentRecorder } from "./owner-consent";
import { senderPricing } from "./sender-pricing";
import { TOLL_FREE_E164, type SenderNumberType, type SmsProvisioningProvider } from "./provider/types";


export const SENDER_PICKER_COUNTRIES = ["US", "CA"] as const;
export type SenderPickerCountry = (typeof SENDER_PICKER_COUNTRIES)[number];

export const INBOUND_SMS_PATH = "/api/twilio/inbound-sms";
// Security: Twilio retries a 5xx only when asked; an unrecorded STOP answers 500.
export const INBOUND_SMS_RETRY_OVERRIDE = "#rc=3&rp=ct,5xx";

export type PickerActor = { role: string; userId: string; studioId: string; studioName: string };

export type PickerEnv = Record<string, string | undefined>;

export type PickerContext = {
  actor: PickerActor;
  env: PickerEnv;
  provider: SmsProvisioningProvider | null;
  store: ProvisioningStore;
  consents: OwnerConsentRecorder;
  testVerifications: TestVerificationStore;
};

export { PICKER_CONSENT_VERSION, PICKER_CONSENT_WORDING } from "./sender-picker-copy";
export type PickerConsent = { testText: boolean; clientsOptIn: boolean };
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

export function pickerProviderKind(env: PickerEnv): "live" | "fake" | null {
  const liveArmed =
    env.HONE_SMS_PROVISIONING_LIVE === "true" && Boolean(env.TWILIO_ACCOUNT_SID) && Boolean(env.TWILIO_AUTH_TOKEN);
  if (liveArmed) return "live";
  // Security: the fake provider writes sender rows; local or CI only, never a Vercel deployment.
  if (env.HONE_SMS_PROVISIONING_FAKE === "allow" && !env.VERCEL_ENV) return "fake";
  return null;
}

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
  return { inbound: `${origin}${INBOUND_SMS_PATH}${INBOUND_SMS_RETRY_OVERRIDE}`, status: `${origin}${SMS_STATUS_CALLBACK_PATH}` };
}

function isCountry(value: string): value is SenderPickerCountry {
  return (SENDER_PICKER_COUNTRIES as readonly string[]).includes(value);
}

export function pickerTestBody(studioName: string): string {
  const name = studioName.trim() || "your studio";
  return `Hone: this number is now set up to send ${name}'s appointment texts. No reply needed.`;
}

function gate(ctx: PickerContext): PickerRefusal | null {
  if (ctx.actor.role !== "owner") return "not_owner";
  if (!ctx.provider) return "not_available";
  return null;
}

async function preClaimGate(
  ctx: PickerContext,
  consent: PickerConsent | undefined,
  action: "select" | "connect",
  test: { destination: string; verificationId: string } | null,
  identity: PickerIdentity | undefined,
): Promise<PickerRefusal | null> {
  if (!senderPricing(ctx.env).payer) return "pricing_not_confirmed";
  if (!consent || consent.testText !== true || consent.clientsOptIn !== true) return "consent_required";
  const name = parseSmsDisplayName(identity?.displayName ?? "");
  const contact = parseHelpContact(identity?.helpContact ?? "");
  if (!name.ok || !contact.ok) return "identity_invalid";
  if (identity?.confirmed !== true) return "identity_not_confirmed";
  if (test) {
    const proved = await consumeOwnerTestVerification({
      store: ctx.testVerifications,
      env: ctx.env,
      studioId: ctx.actor.studioId,
      ownerUserId: ctx.actor.userId,
      verificationId: test.verificationId,
      phone: test.destination,
    });
    if (!proved.ok) return "test_number_not_verified";
  }
  const shown = pickerConsentFor(test === null);
  const written = await ctx.consents.record({
    studioId: ctx.actor.studioId,
    ownerUserId: ctx.actor.userId,
    version: shown.version,
    text: { testText: shown.wording.testText, clientsOptIn: shown.wording.clientsOptIn },
    acceptedTestText: consent.testText,
    acceptedClientsOptIn: consent.clientsOptIn,
    action,
    smsDisplayName: name.value,
    helpContact: contact.value,
  });
  return written.ok ? null : "consent_record_failed";
}

// Constraint: a US studio's own number is toll-free (verified in Hone); US local numbers wait for 10DLC.
export function senderNumberTypeFor(country: SenderPickerCountry): SenderNumberType {
  return country === "US" ? "toll_free" : "local";
}

export async function pickerSearch(
  ctx: PickerContext,
  input: { country: string; areaCode: string | null },
): Promise<PickerSearchResult> {
  const refused = gate(ctx);
  if (refused) return { ok: false, reason: refused };
  const country = input.country.trim().toUpperCase();
  if (!isCountry(country)) return { ok: false, reason: "invalid_input" };
  return searchAvailableSenderNumbers({ provider: ctx.provider!, country, areaCode: input.areaCode, numberType: senderNumberTypeFor(country) });
}

export async function pickerSelect(
  ctx: PickerContext,
  input: { country: string; areaCode: string | null; phoneNumber: string; testDestination: string; testVerificationId: string; consent: PickerConsent; identity: PickerIdentity },
): Promise<PickerSelectResult> {
  const refused = gate(ctx);
  if (refused) return { ok: false, result: "refused", reason: refused };
  const urls = pickerWebhookUrls(ctx.env);
  if (!urls) return { ok: false, result: "refused", reason: "webhook_base_missing" };
  const country = input.country.trim().toUpperCase();
  if (!isCountry(country)) return { ok: false, result: "refused", reason: "invalid_input" };
  const chosen = normalizePhoneForSms(input.phoneNumber);
  if (!chosen || (senderNumberTypeFor(country) === "toll_free") !== TOLL_FREE_E164.test(chosen)) {
    return { ok: false, result: "refused", reason: "invalid_input" };
  }
  const tollFree = TOLL_FREE_E164.test(chosen);
  const testDestination = tollFree ? null : normalizePhoneForSms(input.testDestination);
  if (!tollFree && !testDestination) return { ok: false, result: "refused", reason: "invalid_input" };
  const noConsent = await preClaimGate(
    ctx,
    input.consent,
    "select",
    testDestination ? { destination: testDestination, verificationId: input.testVerificationId } : null,
    input.identity,
  );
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
    testDestination: testDestination ?? "",
    serviceLabel: `Hone studio ${ctx.actor.studioId}`,
    testBody: pickerTestBody(ctx.actor.studioName),
  });
}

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
  const tollFree = phoneNumber !== null && TOLL_FREE_E164.test(phoneNumber);
  const testDestination = tollFree ? null : normalizePhoneForSms(input.testDestination);
  const service = input.messagingServiceSid.trim();
  if (
    !isCountry(country) ||
    !phoneNumber ||
    (senderNumberTypeFor(country) === "toll_free") !== tollFree ||
    (!tollFree && !testDestination) ||
    !MESSAGING_SERVICE_SID.test(service)
  ) {
    return { ok: false, result: "refused", reason: "invalid_input" };
  }
  const noConsent = await preClaimGate(
    ctx,
    input.consent,
    "connect",
    testDestination ? { destination: testDestination, verificationId: input.testVerificationId } : null,
    input.identity,
  );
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
    testDestination: testDestination ?? "",
    testBody: pickerTestBody(ctx.actor.studioName),
  });
}
