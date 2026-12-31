import "server-only";



export const PROVIDER_ERROR_CODES = [
  "provider_not_configured",
  "provider_timeout",
  "provider_network",
  "provider_unavailable",
  "provider_rate_limited",
  "provider_unauthorized",
  "number_no_longer_available",
  "no_numbers_available",
  "provider_response_unparseable",
  "provider_resource_mismatch",
  "provider_rejected",
  "purchase_refused",
  "provider_error_unspecified",
  "lease_lost",
] as const;

export type ProviderErrorCode = (typeof PROVIDER_ERROR_CODES)[number];

export type ProviderError = {
  ok: false;
  code: ProviderErrorCode;
  retryable: boolean;
};

export type ProviderResult<T> = ({ ok: true } & T) | ProviderError;

export type ProviderAck = ProviderResult<Record<never, never>>;

export function providerError(
  code: ProviderErrorCode,
  retryable: boolean,
): ProviderError {
  return { ok: false, code, retryable };
}


export type AvailableNumberCandidate = {
  phoneNumber: string;
  formatted: string;
  locality: string | null;
  region: string | null;
  country: string;
  smsCapable: boolean;
  mmsCapable: boolean;
};

export type ProvisionedSender = {
  phoneNumber: string;
  phoneNumberSid: string;
  messagingServiceSid: string;
};

export type ClaimedResources = {
  phoneNumber: string | null;
  phoneNumberSid: string | null;
  messagingServiceSid: string | null;
};

export type NumberAssociation =
  | { kind: "in_expected_service"; messagingServiceSid: string }
  | { kind: "in_other_service"; messagingServiceSid: string }
  | { kind: "not_associated" }
  | { kind: "ambiguous"; messagingServiceSids: string[] }
  | { kind: "unavailable"; reason: string };

export type OwnedNumberFacts = {
  phoneNumberSid: string | null;
  phoneNumber: string | null;
  association: NumberAssociation;
};

export type MessagingServiceConfig = {
  inboundRequestUrl: string | null;
  statusCallbackUrl: string | null;
};


export type CampaignReading = { campaignSid: string | null; status: string | null };

export const PROVIDER_REQUEST_TIMEOUT_MS = 15_000;

export type TollfreeVerificationReading = {
  verificationSid: string | null;
  status: string | null;
  editAllowed: boolean;
  editExpiration: string | null;
  errorCodes: number[];
  numberOwned: boolean;
};

export interface CampaignStatusReader {
  readCampaignStatus(input: { messagingServiceSid: string }): Promise<ProviderResult<{ campaign: CampaignReading }>>;
  readTollfreeVerification(input: { phoneNumber: string }): Promise<ProviderResult<{ verification: TollfreeVerificationReading }>>;
}

export type TollfreeBusinessType = "sole_proprietor" | "business";

export type TollfreeInquirySession = { inquiryId: string; sessionToken: string; registrationId: string | null };

// Constraint: Twilio's 409 is an answer, not an outage: this request takes no changes now, so it is never retried.
export type TollfreeRequestClosed = { ok: false; code: "tollfree_request_closed"; retryable: false };

export interface TollfreeInquiryStarter {
  startTollfreeInquiry(input: {
    phoneNumber: string;
    notificationEmail: string;
    businessType: TollfreeBusinessType | null;
    customerProfileSid?: string | null;
  }): Promise<ProviderResult<{ session: TollfreeInquirySession }> | TollfreeRequestClosed>;
}

export const CUSTOMER_ID = /^[A-Za-z0-9._-]{1,160}\.customer\.BU[0-9a-fA-F]{32}$/;
export const ACCOUNT_SID = /^AC[0-9a-fA-F]{32}$/;
export const AUTH_TOKEN = /^[0-9a-fA-F]{32}$/;
export const PROFILE_SID = /^BU[0-9a-fA-F]{32}$/;

export type CustomerProfileStatus = "draft" | "pending_review" | "in_review" | "approved" | "rejected";

export type CustomerProfileSession = { inquiryId: string; sessionToken: string; customerId: string };

export interface CustomerProfileProvider {
  startCustomerProfileInquiry(input: {
    primaryProfileSid: string;
    notificationEmail: string;
    resumeCustomerId: string | null;
  }): Promise<ProviderResult<{ session: CustomerProfileSession }>>;
  readCustomerProfile(input: { customerProfileSid: string }): Promise<ProviderResult<{ status: CustomerProfileStatus | null }>>;
}

export type SenderNumberType = "local" | "toll_free";

export type SearchNumbersInput = {
  country: string;
  areaCode?: string | null;
  limit: number;
  numberType?: SenderNumberType;
};

export const TOLL_FREE_E164 = /^\+1(800|833|844|855|866|877|888)[2-9][0-9]{6}$/;

export const SEARCH_LIMITS = { min: 3, max: 25 } as const;

export type ProvisionInput = {
  claimKey: string;
  phoneNumber: string;
  serviceLabel: string;
  inboundWebhookUrl: string;
  statusCallbackUrl: string;
};

export type NumberOrder = Pick<ProvisionInput, "claimKey" | "phoneNumber"> & {
  // Constraint: authorize once after preparation, immediately before ordering.
  authorize: () => Promise<boolean>;
  recordRefusal?: (httpStatus: number, refusalCode: number) => Promise<boolean>;
};

export interface SmsProvisioningProvider {
  readonly name: "twilio" | "fake";

  searchAvailableNumbers(
    input: SearchNumbersInput,
  ): Promise<ProviderResult<{ candidates: AvailableNumberCandidate[] }>>;

  isNumberAvailable(input: {
    country: string;
    phoneNumber: string;
  }): Promise<ProviderResult<{ available: boolean }>>;

  lookupResourcesByClaim(
    claimKey: string,
  ): Promise<ProviderResult<{ found: ClaimedResources }>>;

  lookupOwnedNumber(input: {
    phoneNumber: string;
    expectedMessagingServiceSid: string;
  }): Promise<ProviderResult<{ facts: OwnedNumberFacts }>>;

  accountHoldsNumber(): Promise<ProviderResult<{ holds: boolean }>>;

  readMessagingServiceConfig(input: {
    messagingServiceSid: string;
  }): Promise<ProviderResult<{ config: MessagingServiceConfig }>>;

  createMessagingService(
    input: Pick<ProvisionInput, "claimKey" | "serviceLabel">,
  ): Promise<ProviderResult<{ messagingServiceSid: string }>>;

  purchaseNumber(
    input: NumberOrder,
  ): Promise<ProviderResult<{ phoneNumberSid: string; phoneNumber: string }>>;

  attachNumberToService(input: {
    messagingServiceSid: string;
    phoneNumberSid: string;
    phoneNumber: string;
  }): Promise<ProviderAck>;

  configureInboundWebhook(input: {
    messagingServiceSid: string;
    inboundWebhookUrl: string;
  }): Promise<ProviderAck>;

  configureStatusCallback(input: {
    messagingServiceSid: string;
    statusCallbackUrl: string;
  }): Promise<ProviderAck>;

  sendProvisioningTest(input: {
    messagingServiceSid: string;
    to: string;
    body: string;
    fromPhoneNumber?: string;
  }): Promise<ProviderResult<{
    messageSid: string;
    sentFrom: string | null;
  }>>;
}


export function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function asInstant(value: unknown): string | null {
  const at = Date.parse(asString(value) ?? "");
  return Number.isNaN(at) ? null : new Date(at).toISOString();
}

export function asBoolean(value: unknown): boolean {
  return value === true;
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function asArray(value: unknown): unknown[] | null {
  return Array.isArray(value) ? value : null;
}

export function asPhoneNumberSid(value: unknown): string | null {
  const s = asString(value);
  return s && /^PN[0-9a-fA-F]{32}$/.test(s) ? s : null;
}

export function asMessagingServiceSid(value: unknown): string | null {
  const s = asString(value);
  return s && /^MG[0-9a-fA-F]{32}$/.test(s) ? s : null;
}

export function asE164(value: unknown): string | null {
  const s = asString(value);
  return s && /^\+[1-9][0-9]{7,14}$/.test(s) ? s : null;
}

export const CLAIM_FRIENDLY_NAME_PREFIX = "hone-sms-claim:";

export function claimFriendlyName(claimKey: string): string {
  return `${CLAIM_FRIENDLY_NAME_PREFIX}${claimKey}`;
}

export function isClaimKey(value: unknown): value is string {
  const s = asString(value);
  return s !== null && /^hone-sms-[0-9a-f]{32}$/.test(s);
}
