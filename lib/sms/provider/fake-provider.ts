import "server-only";
import crypto from "node:crypto";
import { classifyAssociation } from "./association";
import { asMessagingServiceSid } from "./types";
import {
  type CampaignReading,
  type CampaignStatusReader,
  type TollfreeBusinessType,
  type TollfreeInquirySession,
  type TollfreeInquiryStarter,
  type TollfreeRequestClosed,
  type CustomerProfileProvider,
  type CustomerProfileSession,
  type CustomerProfileStatus,
  type TollfreeVerificationReading,
  claimFriendlyName,
  providerError,
  type AvailableNumberCandidate,
  type ClaimedResources,
  type MessagingServiceConfig,
  type OwnedNumberFacts,
  type ProviderErrorCode,
  type ProviderAck,
  type NumberOrder,
  type ProviderResult,
  type SearchNumbersInput,
  type SmsProvisioningProvider,
  TOLL_FREE_E164,
} from "./types";



function hex32(seed: string): string {
  return crypto.createHash("sha256").update(seed).digest("hex").slice(0, 32);
}

export function fakePhoneNumberSid(claimKey: string): string {
  return `PN${hex32(`pn:${claimKey}`)}`;
}

export function fakeMessagingServiceSid(claimKey: string): string {
  return `MG${hex32(`mg:${claimKey}`)}`;
}


export type FakeProviderScript = {
  campaigns?: Record<string, CampaignReading>;
  campaignReadFails?: ProviderErrorCode;
  tollfreeVerifications?: Record<string, TollfreeVerificationReading>;
  tollfreeReadFails?: ProviderErrorCode;
  tollfreeInquiryFails?: ProviderErrorCode;
  tollfreeRequestClosed?: boolean;
  customerProfileFails?: ProviderErrorCode;
  customerProfileStatuses?: Record<string, CustomerProfileStatus>;
  searchFails?: ProviderErrorCode;
  availabilityFails?: ProviderErrorCode;
  lookupFails?: ProviderErrorCode;
  createServiceFails?: ProviderErrorCode;
  purchaseFails?: ProviderErrorCode;
  purchaseThenLoseResponse?: boolean;
  attachFails?: ProviderErrorCode;
  webhookFails?: ProviderErrorCode;
  statusCallbackFails?: ProviderErrorCode;
  testSendFails?: ProviderErrorCode;
  preOwnedNumbers?: Record<string, string>;
  accountServices?: Array<{
    sid: string | null | undefined;
    numbers: string[];
    inboundUrl?: string | null;
    statusUrl?: string | null;
  } | null>;
  servicePageSize?: number;
  failServicePage?: number;
  failServicePageCode?: ProviderErrorCode;
  unparseableServicePage?: number;
  membershipProbeFails?: boolean;
  ownedLookupFails?: ProviderErrorCode;
  testSendFrom?: string;
  rejectExplicitFrom?: boolean;
  reportContradictorySender?: string;
  testSendFromMissing?: boolean;
  serviceConfigFails?: ProviderErrorCode;
  unavailableNumbers?: string[];
  accountHoldsNumber?: boolean;
};

type PurchasedNumber = { phoneNumber: string; phoneNumberSid: string };

type StoredResources = {
  numbers: PurchasedNumber[];
  messagingServiceSid: string | null;
  friendlyName: string;
};

const RETRYABLE: ReadonlySet<ProviderErrorCode> = new Set<ProviderErrorCode>([
  "provider_timeout",
  "purchase_refused",
  "provider_network",
  "provider_unavailable",
  "provider_rate_limited",
]);

export class FakeSmsProvisioningProvider implements SmsProvisioningProvider, CampaignStatusReader, TollfreeInquiryStarter, CustomerProfileProvider {
  readonly name = "fake" as const;

  private readonly store = new Map<string, StoredResources>();

  readonly calls = {
    search: 0,
    availability: 0,
    lookup: 0,
    ownedLookup: 0,
    serviceConfigRead: 0,
    campaignRead: 0,
    tollfreeRead: 0,
    servicePages: 0,
    createService: 0,
    purchase: 0,
    attach: 0,
    inboundWebhook: 0,
    statusCallback: 0,
    testSend: 0,
    tollfreeInquiry: 0,
    customerProfileInquiry: 0,
    customerProfileRead: 0,
  };

  readonly inquiries: Array<{ phoneNumber: string; notificationEmail: string; businessType: TollfreeBusinessType | null; customerProfileSid?: string | null }> = [];

  readonly profileInquiries: Array<{ primaryProfileSid: string; notificationEmail: string; resumeCustomerId: string | null }> = [];

  script: FakeProviderScript = {};

  constructor(script: FakeProviderScript = {}) {
    this.script = script;
  }

  ownedNumbers(): string[] {
    const fromClaims = [...this.store.values()].flatMap((r) =>
      r.numbers.map((n) => n.phoneNumber),
    );
    const preOwned = Object.keys(this.script.preOwnedNumbers ?? {});
    return [...new Set([...fromClaims, ...preOwned])];
  }

  reset(script: FakeProviderScript = {}): void {
    this.store.clear();
    this.script = script;
    for (const key of Object.keys(this.calls) as Array<keyof typeof this.calls>) {
      this.calls[key] = 0;
    }
    this.inquiries.length = 0;
    this.profileInquiries.length = 0;
  }

  private fail(code: ProviderErrorCode) {
    return providerError(code, RETRYABLE.has(code));
  }

  private slot(claimKey: string): StoredResources {
    const existing = this.store.get(claimKey);
    if (existing) return existing;
    const created: StoredResources = {
      numbers: [],
      messagingServiceSid: null,
      friendlyName: claimFriendlyName(claimKey),
    };
    this.store.set(claimKey, created);
    return created;
  }

  async searchAvailableNumbers(
    input: SearchNumbersInput,
  ): Promise<ProviderResult<{ candidates: AvailableNumberCandidate[] }>> {
    this.calls.search += 1;
    if (this.script.searchFails) return this.fail(this.script.searchFails);

    const tollFree = input.numberType === "toll_free";
    const area = input.areaCode ?? (tollFree ? "844" : "416");
    const taken = new Set([
      ...(this.script.unavailableNumbers ?? []),
      ...this.ownedNumbers(),
    ]);

    const candidates: AvailableNumberCandidate[] = [];
    for (let i = 0; candidates.length < input.limit && i < 50; i += 1) {
      const line = String(5550100 + i).slice(-7);
      const phoneNumber = `+1${area}${line}`;
      if (taken.has(phoneNumber)) continue;
      candidates.push({
        phoneNumber,
        formatted: `(${area}) ${line.slice(0, 3)}-${line.slice(3)}`,
        locality: tollFree ? null : "Testville",
        region: tollFree ? null : "ON",
        country: input.country,
        smsCapable: true,
        mmsCapable: true,
      });
    }
    if (candidates.length === 0) return this.fail("no_numbers_available");
    return { ok: true, candidates };
  }

  async isNumberAvailable(input: {
    country: string;
    phoneNumber: string;
  }): Promise<ProviderResult<{ available: boolean }>> {
    this.calls.availability += 1;
    if (this.script.availabilityFails) {
      return this.fail(this.script.availabilityFails);
    }
    const taken = new Set([
      ...(this.script.unavailableNumbers ?? []),
      ...this.ownedNumbers(),
    ]);
    return { ok: true, available: !taken.has(input.phoneNumber) };
  }

  // Constraint: one stand-in serves every made-up studio, so its own purchases say nothing about one account.
  async accountHoldsNumber(): Promise<ProviderResult<{ holds: boolean }>> {
    return { ok: true, holds: this.script.accountHoldsNumber === true };
  }

  async lookupOwnedNumber(input: {
    phoneNumber: string;
    expectedMessagingServiceSid: string;
  }): Promise<ProviderResult<{ facts: OwnedNumberFacts }>> {
    this.calls.ownedLookup += 1;
    if (this.script.ownedLookupFails) return this.fail(this.script.ownedLookupFails);

    const sid = this.script.preOwnedNumbers?.[input.phoneNumber];
    if (!sid) {
      return {
        ok: true,
        facts: {
          phoneNumberSid: null,
          phoneNumber: null,
          association: { kind: "unavailable", reason: "number_not_owned" },
        },
      };
    }

    const services = this.script.accountServices ?? [];
    const pageSize = this.script.servicePageSize ?? 100;
    const holders: string[] = [];
    let page = 0;

    for (let i = 0; i < services.length || i === 0; i += pageSize) {
      page += 1;
      this.calls.servicePages += 1;
      if (this.script.failServicePage === page) {
        return this.fail(this.script.failServicePageCode ?? "provider_unavailable");
      }
      if (this.script.unparseableServicePage === page) {
        return {
          ok: true,
          facts: {
            phoneNumberSid: sid,
            phoneNumber: input.phoneNumber,
            association: { kind: "unavailable", reason: "service_page_unparseable" },
          },
        };
      }
      for (const svc of services.slice(i, i + pageSize)) {
        const svcSid = asMessagingServiceSid(svc?.sid ?? null);
        if (!svcSid) {
          return {
            ok: true,
            facts: {
              phoneNumberSid: sid,
              phoneNumber: input.phoneNumber,
              association: { kind: "unavailable", reason: "service_page_unparseable" },
            },
          };
        }
        if (this.script.membershipProbeFails) {
          return this.fail(this.script.failServicePageCode ?? "provider_unavailable");
        }
        if (svc!.numbers.includes(input.phoneNumber)) holders.push(svcSid);
      }
      if (services.length === 0) break;
    }

    return {
      ok: true,
      facts: {
        phoneNumberSid: sid,
        phoneNumber: input.phoneNumber,
        association: classifyAssociation(holders, input.expectedMessagingServiceSid),
      },
    };
  }

  async readCampaignStatus(input: {
    messagingServiceSid: string;
  }): Promise<ProviderResult<{ campaign: CampaignReading }>> {
    this.calls.campaignRead += 1;
    if (this.script.campaignReadFails) return this.fail(this.script.campaignReadFails);
    return { ok: true, campaign: this.script.campaigns?.[input.messagingServiceSid] ?? { campaignSid: null, status: null } };
  }

  async startTollfreeInquiry(input: {
    phoneNumber: string;
    notificationEmail: string;
    businessType: TollfreeBusinessType | null;
    customerProfileSid?: string | null;
  }): Promise<ProviderResult<{ session: TollfreeInquirySession }> | TollfreeRequestClosed> {
    this.calls.tollfreeInquiry += 1;
    if (this.script.tollfreeRequestClosed) return { ok: false, code: "tollfree_request_closed", retryable: false };
    if (this.script.tollfreeInquiryFails) return this.fail(this.script.tollfreeInquiryFails);
    this.inquiries.push({ ...input });
    const id = crypto.createHash("sha256").update(`${input.phoneNumber}:${this.calls.tollfreeInquiry}`).digest("hex").slice(0, 24);
    return { ok: true, session: { inquiryId: `inq_fake${id}`, sessionToken: `fake-session-${id}`, registrationId: null } };
  }

  async startCustomerProfileInquiry(input: {
    primaryProfileSid: string;
    notificationEmail: string;
    resumeCustomerId: string | null;
  }): Promise<ProviderResult<{ session: CustomerProfileSession }>> {
    this.calls.customerProfileInquiry += 1;
    if (this.script.customerProfileFails) return this.fail(this.script.customerProfileFails);
    this.profileInquiries.push({ ...input });
    const hex = crypto.createHash("sha256").update(`profile:${this.calls.customerProfileInquiry}`).digest("hex");
    const customerId = input.resumeCustomerId ?? `tri1.us1.trusthub.AC${"0".repeat(32)}.customer.BU${hex.slice(0, 32)}`;
    return { ok: true, session: { inquiryId: `inq_fake${hex.slice(32, 56)}`, sessionToken: `fake-session-${hex.slice(0, 12)}`, customerId } };
  }

  async readCustomerProfile(input: { customerProfileSid: string }): Promise<ProviderResult<{ status: CustomerProfileStatus | null }>> {
    this.calls.customerProfileRead += 1;
    if (this.script.customerProfileFails) return this.fail(this.script.customerProfileFails);
    return { ok: true, status: this.script.customerProfileStatuses?.[input.customerProfileSid] ?? "draft" };
  }

  async readTollfreeVerification(input: {
    phoneNumber: string;
  }): Promise<ProviderResult<{ verification: TollfreeVerificationReading }>> {
    this.calls.tollfreeRead += 1;
    if (this.script.tollfreeReadFails) return this.fail(this.script.tollfreeReadFails);
    return {
      ok: true,
      verification: this.script.tollfreeVerifications?.[input.phoneNumber] ?? { verificationSid: null, status: null, editAllowed: false, editExpiration: null, errorCodes: [], numberOwned: true },
    };
  }

  async readMessagingServiceConfig(input: {
    messagingServiceSid: string;
  }): Promise<ProviderResult<{ config: MessagingServiceConfig }>> {
    this.calls.serviceConfigRead += 1;
    if (this.script.serviceConfigFails) return this.fail(this.script.serviceConfigFails);
    const svc = (this.script.accountServices ?? []).find((x) => x?.sid === input.messagingServiceSid);
    if (!svc) return this.fail("provider_resource_mismatch");
    return {
      ok: true,
      config: {
        inboundRequestUrl: svc.inboundUrl ?? null,
        statusCallbackUrl: svc.statusUrl ?? null,
      },
    };
  }

  async lookupResourcesByClaim(
    claimKey: string,
  ): Promise<ProviderResult<{ found: ClaimedResources }>> {
    this.calls.lookup += 1;
    if (this.script.lookupFails) return this.fail(this.script.lookupFails);

    const found = this.store.get(claimKey);
    if (found && found.numbers.length > 1) {
      return this.fail("provider_resource_mismatch");
    }
    const only = found?.numbers[0] ?? null;
    return {
      ok: true,
      found: {
        phoneNumber: only?.phoneNumber ?? null,
        phoneNumberSid: only?.phoneNumberSid ?? null,
        messagingServiceSid: found?.messagingServiceSid ?? null,
      },
    };
  }

  async createMessagingService(input: {
    claimKey: string;
    serviceLabel: string;
  }): Promise<ProviderResult<{ messagingServiceSid: string }>> {
    this.calls.createService += 1;
    if (this.script.createServiceFails) {
      return this.fail(this.script.createServiceFails);
    }
    const slot = this.slot(input.claimKey);
    slot.messagingServiceSid ??= fakeMessagingServiceSid(input.claimKey);
    return { ok: true, messagingServiceSid: slot.messagingServiceSid };
  }

  async purchaseNumber(input: NumberOrder): Promise<ProviderResult<{ phoneNumberSid: string; phoneNumber: string }>> {
    if ((await input.authorize()) !== true) return providerError("purchase_refused", true);
    this.calls.purchase += 1;

    if (this.script.unavailableNumbers?.includes(input.phoneNumber)) {
      return this.fail("number_no_longer_available");
    }
    if (this.script.preOwnedNumbers && input.phoneNumber in this.script.preOwnedNumbers) {
      return this.fail("number_no_longer_available");
    }
    if (this.script.purchaseFails) return this.fail(this.script.purchaseFails);

    const slot = this.slot(input.claimKey);
    let purchased = slot.numbers.find(
      (n) => n.phoneNumber === input.phoneNumber,
    );
    if (!purchased) {
      purchased = {
        phoneNumber: input.phoneNumber,
        phoneNumberSid: fakePhoneNumberSid(`${input.claimKey}:${input.phoneNumber}`),
      };
      slot.numbers.push(purchased);
    }

    if (this.script.purchaseThenLoseResponse) {
      return this.fail("provider_timeout");
    }

    return {
      ok: true,
      phoneNumberSid: purchased.phoneNumberSid,
      phoneNumber: purchased.phoneNumber,
    };
  }

  async attachNumberToService(): Promise<ProviderAck> {
    this.calls.attach += 1;
    if (this.script.attachFails) return this.fail(this.script.attachFails);
    return { ok: true };
  }

  async configureInboundWebhook(): Promise<ProviderAck> {
    this.calls.inboundWebhook += 1;
    if (this.script.webhookFails) return this.fail(this.script.webhookFails);
    return { ok: true };
  }

  async configureStatusCallback(): Promise<ProviderAck> {
    this.calls.statusCallback += 1;
    if (this.script.statusCallbackFails) {
      return this.fail(this.script.statusCallbackFails);
    }
    return { ok: true };
  }

  async sendProvisioningTest(input: {
    messagingServiceSid: string;
    to: string;
    body: string;
    fromPhoneNumber?: string;
  }): Promise<ProviderResult<{ messageSid: string; sentFrom: string | null }>> {
    this.calls.testSend += 1;
    if (this.script.testSendFails) return this.fail(this.script.testSendFails);

    const svc = (this.script.accountServices ?? []).find(
      (x) => x?.sid === input.messagingServiceSid,
    );

    const claimed =
      [...this.store.values()].find((r) => r.messagingServiceSid === input.messagingServiceSid)?.numbers[0]?.phoneNumber ?? null;
    const sendingNumber = input.fromPhoneNumber ?? svc?.numbers[0] ?? claimed;
    // Constraint: carriers block a toll-free number until its verification is approved (Twilio 30032).
    if (sendingNumber && TOLL_FREE_E164.test(sendingNumber) && this.script.tollfreeVerifications?.[sendingNumber]?.status !== "TWILIO_APPROVED") {
      return this.fail("provider_rejected");
    }

    if (input.fromPhoneNumber) {
      const inPool = svc?.numbers.includes(input.fromPhoneNumber) ?? false;
      if (this.script.rejectExplicitFrom || (svc && !inPool)) {
        return this.fail("provider_rejected");
      }
      return {
        ok: true,
        messageSid: `SM${hex32(`test:${input.fromPhoneNumber}`)}`,
        sentFrom: this.script.testSendFromMissing
          ? null
          : (this.script.reportContradictorySender ?? input.fromPhoneNumber),
      };
    }

    const fromOwned = svc?.numbers[0] ?? null;
    const fromClaim =
      [...this.store.values()].find((r) => r.messagingServiceSid === input.messagingServiceSid)
        ?.numbers[0]?.phoneNumber ?? null;
    const sentFrom = this.script.testSendFromMissing
      ? null
      : (this.script.testSendFrom ?? fromOwned ?? fromClaim);

    return { ok: true, messageSid: `SM${hex32(`test:${input.messagingServiceSid}`)}`, sentFrom };
  }

}
