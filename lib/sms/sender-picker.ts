import "server-only";
import { parseHelpContact, parseSmsDisplayName } from "./sms-identity";
import { consumeOwnerTestVerification, type TestVerificationStore } from "./test-phone-verification";
import {
  provisionStudioSmsSender,
  searchAvailableSenderNumbers,
  type ProvisionOutcome,
  type ProvisioningStore,
} from "./provisioning";
import { adoptExistingStudioSmsSender, type AdoptionOutcome } from "./adoption";
import { SMS_STATUS_CALLBACK_PATH } from "./delivery-ledger";
import { normalizePhoneForSms } from "./phone";
import { pickerConsentFor } from "./sender-picker-copy";
import { ownNumberPath } from "./own-number-countries";
import type { UsSetupAccess } from "./us-texting-access";
import type { NumberPlan } from "./number-plan";
import type { OwnerConsentRecord, OwnerConsentRecorder } from "./owner-consent";
import { SEARCH_LIMITS, TOLL_FREE_E164, type AvailableNumberCandidate, type SenderNumberType, type SmsProvisioningProvider } from "./provider/types";
import type { RateLimitResult } from "@/lib/rate-limit/public";
import { STUDIO_NOT_ALLOWLISTED, studioMaySetUpTexts } from "./studio-allowlist";
import { honeRegistrationOpen } from "./twilio-account";


export const SENDER_PICKER_COUNTRIES = ["US", "CA"] as const;
export type SenderPickerCountry = (typeof SENDER_PICKER_COUNTRIES)[number];

export const INBOUND_SMS_PATH = "/api/twilio/inbound-sms";
// Security: Twilio retries a 5xx only when asked; an unrecorded STOP answers 500.
export const INBOUND_SMS_RETRY_OVERRIDE = "#rc=3&rp=ct,5xx";

export type PickerActor = { usAccess?: UsSetupAccess; role: string; userId: string; studioId: string; studioCreatedAt: string; studioName: string };

export type PickerEnv = Record<string, string | undefined>;

export type PickerContext = {
  actor: PickerActor;
  env: PickerEnv;
  provider: SmsProvisioningProvider | null;
  savedRetry?: { senderId: string; phoneNumber: string; messagingServiceSid: string };
  recoverLocal?: () => Promise<{ senderId: string; phoneNumber: string; areaCode: string | null } | null>;
  testVerifications: TestVerificationStore;
  confirmedCountry: SenderPickerCountry | null;
  holdsClaim: boolean;
  rateLimit: (action: PickerRateLimitedAction) => Promise<RateLimitResult>;
  planForPurchase: () => Promise<NumberPlan>;
} & (
  | { approvedStore: (agreement: OwnerConsentRecord) => ProvisioningStore }
  | { store: ProvisioningStore; consents: OwnerConsentRecorder }
);

export type PickerRateLimitedAction = "refresh" | "submit";

export const PICKER_PAGE_SIZE = 5;

export type PickerConsent = { testText: boolean; clientsOptIn: boolean };
export type PickerIdentity = { displayName: string; helpContact: string; confirmed: boolean };

export type PickerRefusal =
  | "not_owner"
  | "consent_required"
  | "consent_record_failed"
  | "test_number_not_verified"
  | "identity_invalid"
  | "identity_not_confirmed"
  | "not_available"
  | "webhook_base_missing"
  | "invalid_input"
  | "country_not_confirmed"
  | "rate_limited"
  | "number_taken"
  | "selection_held"
  | "no_number_free"
  | "search_failed"
  | typeof STUDIO_NOT_ALLOWLISTED;

export type PickerSearchResult =
  | { ok: true; candidates: AvailableNumberCandidate[]; hasMore: boolean }
  | { ok: false; reason: PickerRefusal };
export type PickerSelectResult = ProvisionOutcome | { ok: false; result: "refused"; reason: PickerRefusal };
export type PickerConnectResult = AdoptionOutcome | { ok: false; result: "refused"; reason: PickerRefusal };

const MESSAGING_SERVICE_SID = /^MG[0-9a-fA-F]{32}$/;

export function pickerProviderKind(env: PickerEnv): "live" | "fake" | null {
  if (honeRegistrationOpen(env)) return "live";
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

export function pickerRefusal(ctx: Pick<PickerContext, "actor"> & { provider: unknown }): PickerRefusal | null {
  if (ctx.actor.role !== "owner") return "not_owner";
  if (!ctx.provider) return "not_available";
  // Constraint: checked before the agreement, the texting name or any question to Twilio.
  return studioMaySetUpTexts(ctx.actor) ? null : STUDIO_NOT_ALLOWLISTED;
}

async function preClaimGate(
  ctx: PickerContext,
  consent: PickerConsent | undefined,
  action: "select" | "connect",
  test: { destination: string; verificationId: string } | null,
  identity: PickerIdentity | undefined,
): Promise<PickerRefusal | ProvisioningStore> {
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
  const agreement: OwnerConsentRecord = {
    studioId: ctx.actor.studioId,
    ownerUserId: ctx.actor.userId,
    version: shown.version,
    text: { testText: shown.wording.testText, clientsOptIn: shown.wording.clientsOptIn },
    acceptedTestText: consent.testText,
    acceptedClientsOptIn: consent.clientsOptIn,
    action,
    smsDisplayName: name.value,
    helpContact: contact.value,
  };
  if ("approvedStore" in ctx) return ctx.approvedStore(agreement);
  const written = await ctx.consents.record(agreement);
  return written.ok ? ctx.store : "consent_record_failed";
}

export const senderNumberTypeFor = (country: SenderPickerCountry): SenderNumberType => (ownNumberPath(country) === "toll_free" ? "toll_free" : "local");

// Security: the country comes from the studio's confirmed jurisdiction; a posted one may only agree with it.
function confirmedCountry(ctx: Pick<PickerContext, "confirmedCountry">, posted: string): SenderPickerCountry | "country_not_confirmed" | "invalid_input" {
  if (!ctx.confirmedCountry) return "country_not_confirmed";
  const country = posted.trim().toUpperCase();
  return country === "" || country === ctx.confirmedCountry ? ctx.confirmedCountry : "invalid_input";
}

export function formatNanp(e164: string): string {
  const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(e164);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : e164;
}

const MAX_PAGES = Math.floor(SEARCH_LIMITS.max / PICKER_PAGE_SIZE);

// Constraint: invalid queries must fail before any subaccount can be created.
export function pickerSearchInputs(
  confirmed: SenderPickerCountry | null,
  input: { country: string; areaCode: string | null; page?: number },
) {
  const country = confirmedCountry({ confirmedCountry: confirmed }, input.country);
  if (country === "country_not_confirmed" || country === "invalid_input") return { ok: false, reason: country } as const;
  const numberType = senderNumberTypeFor(country);
  const page = input.page ?? 0;
  if (!Number.isInteger(page) || page < 0 || page >= MAX_PAGES) return { ok: false, reason: "invalid_input" } as const;
  // Constraint: only the lowest-cost standard toll-free numbers; no area-code, vanity or premium search.
  if (numberType === "toll_free" && input.areaCode) return { ok: false, reason: "invalid_input" } as const;
  return { ok: true, country, numberType, page } as const;
}

export async function pickerSearch(
  ctx: PickerContext,
  input: { country: string; areaCode: string | null; page?: number },
): Promise<PickerSearchResult> {
  const refused = pickerRefusal(ctx);
  if (refused) return { ok: false, reason: refused };
  const valid = pickerSearchInputs(ctx.confirmedCountry, input);
  if (!valid.ok) return valid;
  const { country, numberType, page } = valid;
  if (!(await ctx.rateLimit("refresh")).allowed) return { ok: false, reason: "rate_limited" };
  const limit = PICKER_PAGE_SIZE * (page + 1);
  const found = await searchAvailableSenderNumbers({
    provider: ctx.provider!,
    country,
    areaCode: numberType === "toll_free" ? null : input.areaCode,
    numberType,
    limit: Math.max(limit, SEARCH_LIMITS.min),
  });
  if (!found.ok) return { ok: false, reason: found.reason === "no_numbers_available" ? "no_number_free" : "search_failed" };
  const candidates = found.candidates.slice(page * PICKER_PAGE_SIZE, limit).map((c) => ({ ...c, formatted: formatNanp(c.phoneNumber) }));
  return { ok: true, candidates, hasMore: page + 1 < MAX_PAGES && found.candidates.length >= limit };
}

async function numberStillAvailable(ctx: PickerContext, country: SenderPickerCountry, phoneNumber: string): Promise<boolean> {
  if (ctx.holdsClaim) return true;
  const check = await ctx.provider!.isNumberAvailable({ country, phoneNumber });
  return !check.ok || check.available;
}

export async function pickerSelect(
  ctx: PickerContext,
  input: { country: string; areaCode: string | null; phoneNumber: string; testDestination: string; testVerificationId: string; consent: PickerConsent; identity: PickerIdentity },
): Promise<PickerSelectResult> {
  const refused = pickerRefusal(ctx);
  if (refused) return { ok: false, result: "refused", reason: refused };
  const urls = pickerWebhookUrls(ctx.env);
  if (!urls) return { ok: false, result: "refused", reason: "webhook_base_missing" };
  const country = confirmedCountry(ctx, input.country);
  if (country === "country_not_confirmed" || country === "invalid_input") return { ok: false, result: "refused", reason: country };
  const wantsTollFree = senderNumberTypeFor(country) === "toll_free";
  const chosen = normalizePhoneForSms(input.phoneNumber);
  if (!chosen) return { ok: false, result: "refused", reason: "invalid_input" };
  const localRetry = wantsTollFree && !TOLL_FREE_E164.test(chosen);
  if (ctx.actor.usAccess && (country !== "US" || localRetry)) return { ok: false, result: "refused", reason: "invalid_input" };
  const retry = localRetry ? await ctx.recoverLocal?.() : null;
  if (localRetry ? retry?.phoneNumber !== chosen : wantsTollFree !== TOLL_FREE_E164.test(chosen)) {
    return { ok: false, result: "refused", reason: "invalid_input" };
  }
  const tollFree = TOLL_FREE_E164.test(chosen);
  if (tollFree && input.areaCode) return { ok: false, result: "refused", reason: "invalid_input" };
  if (!(await ctx.rateLimit("submit")).allowed) return { ok: false, result: "refused", reason: "rate_limited" };
  const testDestination = tollFree ? null : normalizePhoneForSms(input.testDestination);
  if (!tollFree && !testDestination) return { ok: false, result: "refused", reason: "invalid_input" };
  const store = await preClaimGate(
    ctx,
    input.consent,
    "select",
    testDestination ? { destination: testDestination, verificationId: input.testVerificationId } : null,
    input.identity,
  );
  if (typeof store === "string") return { ok: false, result: "refused", reason: store };
  const taken = async (): Promise<PickerSelectResult> => {
    const held = ctx.actor.usAccess && (await ctx.actor.usAccess.recheck("setup")) !== "ok";
    return { ok: false, result: "refused", reason: held ? "selection_held" : "number_taken" };
  };
  if (!(await numberStillAvailable(ctx, country, chosen))) return taken();
  const outcome = await provisionStudioSmsSender({
    ...(ctx.actor.usAccess ? { usAccess: ctx.actor.usAccess } : {}),
    store,
    provider: ctx.provider!,
    studioId: ctx.actor.studioId,
    studioCreatedAt: ctx.actor.studioCreatedAt,
    actorUserId: ctx.actor.userId,
    country,
    areaCode: wantsTollFree ? retry?.areaCode ?? null : input.areaCode,
    recoverySenderId: retry?.senderId,
    phoneNumber: chosen,
    inboundWebhookUrl: urls.inbound,
    statusCallbackUrl: urls.status,
    testDestination: testDestination ?? "",
    serviceLabel: `Hone studio ${ctx.actor.studioId}`,
    testBody: pickerTestBody(ctx.actor.studioName),
    planForPurchase: ctx.planForPurchase,
  });
  // Constraint: a number taken meanwhile gives its claim back; another one is never bought in its place.
  return outcome.result === "failed" && outcome.claimReleased ? taken() : outcome;
}

export async function pickerConnect(
  ctx: PickerContext,
  input: { country: string; phoneNumber: string; messagingServiceSid: string; testDestination: string; testVerificationId: string; consent: PickerConsent; identity: PickerIdentity },
): Promise<PickerConnectResult> {
  const refused = pickerRefusal(ctx);
  if (refused) return { ok: false, result: "refused", reason: refused };
  const urls = pickerWebhookUrls(ctx.env);
  if (!urls) return { ok: false, result: "refused", reason: "webhook_base_missing" };
  const resolved = confirmedCountry(ctx, input.country);
  if (resolved === "country_not_confirmed") return { ok: false, result: "refused", reason: resolved };
  const country = resolved === "invalid_input" ? "" : resolved;
  const phoneNumber = normalizePhoneForSms(input.phoneNumber);
  const tollFree = phoneNumber !== null && TOLL_FREE_E164.test(phoneNumber);
  const testDestination = tollFree ? null : normalizePhoneForSms(input.testDestination);
  const service = input.messagingServiceSid.trim();
  // Security: Only server-loaded retries fenced by sender ID may retain a legacy number type.
  const retry = ctx.savedRetry;
  if (ctx.actor.usAccess && (country !== "US" || !tollFree || !retry)) {
    return { ok: false, result: "refused", reason: "invalid_input" };
  }
  if (
    !isCountry(country) ||
    !phoneNumber ||
    (retry
      ? !retry.senderId || retry.phoneNumber !== phoneNumber || retry.messagingServiceSid !== service
      : (senderNumberTypeFor(country) === "toll_free") !== tollFree) ||
    (!tollFree && !testDestination) ||
    !MESSAGING_SERVICE_SID.test(service)
  ) {
    return { ok: false, result: "refused", reason: "invalid_input" };
  }
  if (!(await ctx.rateLimit("submit")).allowed) return { ok: false, result: "refused", reason: "rate_limited" };
  const store = await preClaimGate(
    ctx,
    input.consent,
    "connect",
    testDestination ? { destination: testDestination, verificationId: input.testVerificationId } : null,
    input.identity,
  );
  if (typeof store === "string") return { ok: false, result: "refused", reason: store };
  return adoptExistingStudioSmsSender({
    ...(ctx.actor.usAccess ? { usAccess: ctx.actor.usAccess } : {}),
    store,
    provider: ctx.provider!,
    studioId: ctx.actor.studioId,
    studioCreatedAt: ctx.actor.studioCreatedAt,
    actorUserId: ctx.actor.userId,
    country,
    phoneNumber,
    messagingServiceSid: service,
    recoverySenderId: retry?.senderId,
    requiredInboundWebhookUrl: urls.inbound,
    requiredStatusCallbackUrl: urls.status,
    testDestination: testDestination ?? "",
    testBody: pickerTestBody(ctx.actor.studioName),
  });
}
