import "server-only";
import { outboundSmsFence } from "../twilio";
import { accountCredentials, credentialsError, registrationCredentials, sendingCredentials } from "../account-credentials";
import { forgetSubaccountKey } from "../subaccount-key";
import type { TwilioAccount, TwilioCredentials } from "../twilio-account";
import { isSupportedSmsDestination } from "../phone";
import { classifyAssociation } from "./association";
import {
  asArray,
  asBoolean,
  asE164,
  asInstant,
  asMessagingServiceSid,
  asPhoneNumberSid,
  asRecord,
  asString,
  claimFriendlyName,
  providerError,
  type AvailableNumberCandidate,
  type CampaignReading,
  type CampaignStatusReader,
  type ClaimedResources,
  type MessagingServiceConfig,
  type OwnedNumberFacts,
  type ProviderError,
  type ProviderAck,
  type NumberOrder,
  type ProviderResult,
  type SearchNumbersInput,
  type SmsProvisioningProvider,
  type TollfreeInquiryStarter,
  type CustomerProfileProvider,
  type CustomerProfileStatus,
  CUSTOMER_ID,
  PROFILE_SID,
  type TollfreeVerificationReading,
  PROVIDER_REQUEST_TIMEOUT_MS,
  TOLL_FREE_E164,
} from "./types";


const API_BASE = "https://api.twilio.com/2010-04-01";
const MESSAGING_BASE = "https://messaging.twilio.com/v1";
const TRUSTHUB_BASE = "https://trusthub.twilio.com/v1";

const SERVICE_PAGE_LIMIT = 50;

const NUMBER_UNAVAILABLE_CODES = new Set<number>([21421, 21422, 21452]);

function httpError(status: number): ProviderError {
  if (status === 401 || status === 403) {
    return providerError("provider_unauthorized", false);
  }
  if (status === 429) return providerError("provider_rate_limited", true);
  if (status >= 500) return providerError("provider_unavailable", true);
  return providerError("provider_rejected", false);
}

type RawResponse = { status: number; json: unknown };

// Constraint: Twilio documents no code for an empty balance, so every refused purchase is told, with its code.
async function tellPurchaseRefused(accountSid: string, status: number, code: number | null): Promise<void> {
  const { recordOpsAlert } = await import("@/lib/ops/alerts");
  await recordOpsAlert({
    severity: "critical",
    event: "sms_number_not_bought",
    message: "Twilio refused to sell a studio its texting number. Look at the balance of Hone's Twilio account first. Nothing was bought, and the studio can press again.",
    route: "lib/sms/provider/twilio-provider",
    safeDetails: { status, twilio_code: code },
    dedupeKey: `${accountSid}:${new Date().toISOString().slice(0, 10)}`,
  });
}

async function tellFormNotOpened(form: "toll_free" | "business_profile", accountSid: string, status: number): Promise<void> {
  const { recordOpsAlert } = await import("@/lib/ops/alerts");
  await recordOpsAlert({
    severity: "critical",
    event: "sms_form_not_opened",
    message: "Twilio did not open the approval form for a studio's texting number. Nothing was sent to Twilio, the studio's emails go on, and its owner can press again.",
    route: "lib/sms/provider/twilio-provider",
    safeDetails: { form, status },
    dedupeKey: `${form}:${accountSid}:${new Date().toISOString().slice(0, 10)}`,
  });
}

async function request(
  creds: TwilioCredentials,
  url: string,
  init: { method: "GET" | "POST"; form?: URLSearchParams },
): Promise<ProviderResult<RawResponse>> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), PROVIDER_REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: init.method,
      headers: {
        Authorization: `Basic ${Buffer.from(
          `${creds.accountSid}:${creds.authToken}`,
        ).toString("base64")}`,
        Accept: "application/json",
        ...(init.form
          ? { "Content-Type": "application/x-www-form-urlencoded" }
          : {}),
      },
      body: init.form ? init.form.toString() : undefined,
      signal: controller.signal,
    });
    if (res.status === 401) forgetSubaccountKey(creds.accountSid);
    let json: unknown = null;
    try {
      json = await res.json();
    } catch {
    }
    return { ok: true, status: res.status, json };
  } catch (err) {
    const timedOut = err instanceof Error && err.name === "AbortError";
    return providerError(
      timedOut ? "provider_timeout" : "provider_network",
      true,
    );
  } finally {
    clearTimeout(timeout);
  }
}

function parseCandidate(raw: unknown, country: string): AvailableNumberCandidate | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const phoneNumber = asE164(rec.phone_number);
  if (!phoneNumber) return null;
  const capabilities = asRecord(rec.capabilities) ?? {};
  const smsCapable = asBoolean(capabilities.SMS ?? capabilities.sms);
  if (!smsCapable) return null;
  return {
    phoneNumber,
    formatted: asString(rec.friendly_name) ?? phoneNumber,
    locality: asString(rec.locality),
    region: asString(rec.region),
    country: asString(rec.iso_country) ?? country,
    smsCapable: true,
    mmsCapable: asBoolean(capabilities.MMS ?? capabilities.mms),
  };
}

export const twilioProvisioningProvider = (account: TwilioAccount, authorize?: () => Promise<boolean>): SmsProvisioningProvider => ({
  name: "twilio",

  async searchAvailableNumbers(
    input: SearchNumbersInput,
  ): Promise<ProviderResult<{ candidates: AvailableNumberCandidate[] }>> {
    const creds = await accountCredentials(account);
    if (!creds.ok) return credentialsError(creds);

    const params = new URLSearchParams();
    params.set("SmsEnabled", "true");
    params.set("PageSize", String(input.limit));
    if (input.areaCode) params.set("AreaCode", input.areaCode);

    const url =
      `${API_BASE}/Accounts/${encodeURIComponent(creds.accountSid)}` +
      `/AvailablePhoneNumbers/${encodeURIComponent(input.country)}/${input.numberType === "toll_free" ? "TollFree" : "Local"}.json` +
      `?${params.toString()}`;

    if (authorize && !(await authorize())) return providerError("provider_not_configured", false);
    const res = await request(creds, url, { method: "GET" });
    if (!res.ok) return res;
    if (res.status !== 200) return httpError(res.status);

    const body = asRecord(res.json);
    const list = body ? asArray(body.available_phone_numbers) : null;
    if (!list) return providerError("provider_response_unparseable", false);

    const candidates: AvailableNumberCandidate[] = [];
    for (const raw of list) {
      const candidate = parseCandidate(raw, input.country);
      if (candidate && (input.numberType === "toll_free") === TOLL_FREE_E164.test(candidate.phoneNumber)) candidates.push(candidate);
      if (candidates.length >= input.limit) break;
    }
    if (candidates.length === 0) {
      return providerError("no_numbers_available", false);
    }
    return { ok: true, candidates };
  },

  async isNumberAvailable(input: {
    country: string;
    phoneNumber: string;
  }): Promise<ProviderResult<{ available: boolean }>> {
    const creds = await accountCredentials(account);
    if (!creds.ok) return credentialsError(creds);

    const params = new URLSearchParams();
    params.set("Contains", input.phoneNumber.replace(/\D/g, ""));
    params.set("SmsEnabled", "true");
    params.set("PageSize", "1");

    const url =
      `${API_BASE}/Accounts/${encodeURIComponent(creds.accountSid)}` +
      `/AvailablePhoneNumbers/${encodeURIComponent(input.country)}/${TOLL_FREE_E164.test(input.phoneNumber) ? "TollFree" : "Local"}.json` +
      `?${params.toString()}`;

    if (authorize && !(await authorize())) return providerError("provider_not_configured", false);
    const res = await request(creds, url, { method: "GET" });
    if (!res.ok) return res;
    if (res.status !== 200) return httpError(res.status);

    const body = asRecord(res.json);
    const list = body ? asArray(body.available_phone_numbers) : null;
    if (!list) return providerError("provider_response_unparseable", false);

    const available = list.some((raw) => {
      const rec = asRecord(raw);
      return rec !== null && asE164(rec.phone_number) === input.phoneNumber;
    });
    return { ok: true, available };
  },

  async lookupOwnedNumber(input: {
    phoneNumber: string;
    expectedMessagingServiceSid: string;
  }): Promise<ProviderResult<{ facts: OwnedNumberFacts }>> {
    const creds = await accountCredentials(account);
    if (!creds.ok) return credentialsError(creds);

    const url =
      `${API_BASE}/Accounts/${encodeURIComponent(creds.accountSid)}` +
      `/IncomingPhoneNumbers.json?PhoneNumber=${encodeURIComponent(input.phoneNumber)}&PageSize=2`;
    const res = await request(creds, url, { method: "GET" });
    if (!res.ok) return res;
    if (res.status !== 200) return httpError(res.status);

    const body = asRecord(res.json);
    const numbers = body ? asArray(body.incoming_phone_numbers) : null;
    if (!numbers) return providerError("provider_response_unparseable", false);

    const unowned: OwnedNumberFacts = {
      phoneNumberSid: null,
      phoneNumber: null,
      association: { kind: "unavailable", reason: "number_not_owned" },
    };
    if (numbers.length === 0) return { ok: true, facts: unowned };
    if (numbers.length > 1) {
      return providerError("provider_resource_mismatch", false);
    }

    const rec = asRecord(numbers[0]);
    const sid = rec ? asPhoneNumberSid(rec.sid) : null;
    const num = rec ? asE164(rec.phone_number) : null;
    if (!sid || !num) return providerError("provider_response_unparseable", false);
    if (num !== input.phoneNumber) return providerError("provider_resource_mismatch", false);

    const services: string[] = [];
    let nextUrl: string | null = `${MESSAGING_BASE}/Services?PageSize=100`;
    let pagesFetched = 0;

    while (nextUrl) {
      if (pagesFetched >= SERVICE_PAGE_LIMIT) {
        return {
          ok: true,
          facts: { phoneNumberSid: sid, phoneNumber: num, association: { kind: "unavailable", reason: "service_page_limit" } },
        };
      }
      pagesFetched += 1;

      const page: ProviderResult<RawResponse> = await request(creds, nextUrl, { method: "GET" });
        if (!page.ok) return page;
        if (page.status !== 200) return httpError(page.status);
      const pageBody = asRecord(page.json);
      const list = pageBody ? asArray(pageBody.services) : null;
      if (!list) {
        return {
          ok: true,
          facts: { phoneNumberSid: sid, phoneNumber: num, association: { kind: "unavailable", reason: "service_page_unparseable" } },
        };
      }
      for (const raw of list) {
        const svc = asRecord(raw);
        const svcSid = svc ? asMessagingServiceSid(svc.sid) : null;
        if (!svcSid) {
          return {
            ok: true,
            facts: {
              phoneNumberSid: sid,
              phoneNumber: num,
              association: { kind: "unavailable", reason: "service_page_unparseable" },
            },
          };
        }
        services.push(svcSid);
      }

      const meta = pageBody ? asRecord(pageBody.meta) : null;
      const cursor = meta ? meta.next_page_url : undefined;
      if (cursor === null) {
        nextUrl = null;
      } else if (typeof cursor === "string" && cursor.startsWith(MESSAGING_BASE)) {
        nextUrl = cursor;
      } else {
        return {
          ok: true,
          facts: { phoneNumberSid: sid, phoneNumber: num, association: { kind: "unavailable", reason: "service_pagination_unreadable" } },
        };
      }
    }

    const holders: string[] = [];
    for (const svcSid of services) {
      const probe = await request(
        creds,
        `${MESSAGING_BASE}/Services/${encodeURIComponent(svcSid)}/PhoneNumbers/${encodeURIComponent(sid)}`,
        { method: "GET" },
      );
        if (!probe.ok) return probe;
        if (probe.status === 200) {
          holders.push(svcSid);
        } else if (probe.status !== 404) {
          return httpError(probe.status);
        }
    }

    return {
      ok: true,
      facts: { phoneNumberSid: sid, phoneNumber: num, association: classifyAssociation(holders, input.expectedMessagingServiceSid) },
    };
  },

  // Constraint: Hone buys nothing on the older account, and that one holds the shared numbers.
  async accountHoldsNumber(): Promise<ProviderResult<{ holds: boolean }>> {
    if (account.owner === "legacy") return providerError("provider_not_configured", false);
    const creds = await accountCredentials(account);
    if (!creds.ok) return credentialsError(creds);
    const url = `${API_BASE}/Accounts/${encodeURIComponent(creds.accountSid)}/IncomingPhoneNumbers.json?PageSize=1`;
    if (authorize && !(await authorize())) return providerError("provider_not_configured", false);
    const res = await request(creds, url, { method: "GET" });
    if (!res.ok) return res;
    if (res.status !== 200) return httpError(res.status);
    const body = asRecord(res.json);
    const numbers = asArray(body?.incoming_phone_numbers);
    if (!numbers || (!numbers.length && body?.next_page_uri !== null)) return providerError("provider_response_unparseable", false);
    return { ok: true, holds: numbers.length > 0 };
  },

  async readMessagingServiceConfig(input: {
    messagingServiceSid: string;
  }): Promise<ProviderResult<{ config: MessagingServiceConfig }>> {
    const creds = await accountCredentials(account);
    if (!creds.ok) return credentialsError(creds);

    const res = await request(
      creds,
      `${MESSAGING_BASE}/Services/${encodeURIComponent(input.messagingServiceSid)}`,
      { method: "GET" },
    );
    if (!res.ok) return res;
    if (res.status !== 200) return httpError(res.status);

    const body = asRecord(res.json);
    if (!body) return providerError("provider_response_unparseable", false);
    return {
      ok: true,
      config: {
        inboundRequestUrl: asString(body.inbound_request_url),
        statusCallbackUrl: asString(body.status_callback),
      },
    };
  },

  async lookupResourcesByClaim(
    claimKey: string,
  ): Promise<ProviderResult<{ found: ClaimedResources }>> {
    const creds = await accountCredentials(account);
    if (!creds.ok) return credentialsError(creds);

    const tag = claimFriendlyName(claimKey);
    const found: ClaimedResources = {
      phoneNumber: null,
      phoneNumberSid: null,
      messagingServiceSid: null,
    };

    const numbersUrl =
      `${API_BASE}/Accounts/${encodeURIComponent(creds.accountSid)}` +
      `/IncomingPhoneNumbers.json?FriendlyName=${encodeURIComponent(tag)}&PageSize=2`;
    if (authorize && !(await authorize())) return providerError("provider_not_configured", false);
    const numbersRes = await request(creds, numbersUrl, { method: "GET" });
    if (!numbersRes.ok) return numbersRes;
    if (numbersRes.status !== 200) return httpError(numbersRes.status);

    const numbersBody = asRecord(numbersRes.json);
    const numbers = numbersBody ? asArray(numbersBody.incoming_phone_numbers) : null;
    if (!numbers) return providerError("provider_response_unparseable", false);
    if (numbers.length > 1) {
      return providerError("provider_resource_mismatch", false);
    }
    if (numbersBody?.next_page_uri !== null) return providerError("provider_response_unparseable", false);
    if (numbers.length === 1) {
      const rec = asRecord(numbers[0]);
      const sid = rec ? asPhoneNumberSid(rec.sid) : null;
      const num = rec ? asE164(rec.phone_number) : null;
      if (!sid || !num) return providerError("provider_response_unparseable", false);
      if (rec?.account_sid !== creds.accountSid || rec.friendly_name !== tag) {
        return providerError("provider_resource_mismatch", false);
      }
      found.phoneNumberSid = sid;
      found.phoneNumber = num;
    }

    const matches: unknown[] = [];
    let nextUrl: string | null = `${MESSAGING_BASE}/Services?PageSize=100`;
    let pagesFetched = 0;

    while (nextUrl) {
      if (pagesFetched >= SERVICE_PAGE_LIMIT) {
        return providerError("provider_response_unparseable", false);
      }
      pagesFetched += 1;

      if (authorize && !(await authorize())) return providerError("provider_not_configured", false);
      const servicesRes: ProviderResult<RawResponse> = await request(
        creds,
        nextUrl,
        { method: "GET" },
      );
      if (!servicesRes.ok) return servicesRes;
      if (servicesRes.status !== 200) return httpError(servicesRes.status);

      const servicesBody = asRecord(servicesRes.json);
      const services = servicesBody ? asArray(servicesBody.services) : null;
      if (!services) return providerError("provider_response_unparseable", false);

      for (const raw of services) {
        const rec = asRecord(raw);
        if (!rec || !asString(rec.friendly_name) || !asMessagingServiceSid(rec.sid)) {
          return providerError("provider_response_unparseable", false);
        }
        if (rec.account_sid !== creds.accountSid) return providerError("provider_resource_mismatch", false);
        if (rec.friendly_name === tag) matches.push(rec);
      }

      const meta = servicesBody ? asRecord(servicesBody.meta) : null;
      if (!meta || !("next_page_url" in meta)) {
        return providerError("provider_response_unparseable", false);
      }
      const rawNext = meta.next_page_url;
      if (rawNext === null) {
        nextUrl = null;
      } else {
        const next = asString(rawNext);
        if (!next || !next.startsWith(MESSAGING_BASE)) {
          return providerError("provider_response_unparseable", false);
        }
        nextUrl = next;
      }
    }

    if (matches.length > 1) {
      return providerError("provider_resource_mismatch", false);
    }
    if (matches.length === 1) {
      const rec = asRecord(matches[0]);
      const sid = rec ? asMessagingServiceSid(rec.sid) : null;
      if (!sid) return providerError("provider_response_unparseable", false);
      found.messagingServiceSid = sid;
    }

    return { ok: true, found };
  },

  async createMessagingService(input: {
    claimKey: string;
    serviceLabel: string;
  }): Promise<ProviderResult<{ messagingServiceSid: string }>> {
    const creds = await registrationCredentials(account);
    if (!creds.ok) return credentialsError(creds);

    const form = new URLSearchParams();
    form.set("FriendlyName", claimFriendlyName(input.claimKey));

    if (authorize && !(await authorize())) return providerError("provider_not_configured", false);
    const res = await request(creds, `${MESSAGING_BASE}/Services`, {
      method: "POST",
      form,
    });
    if (!res.ok) return res;
    if (res.status !== 201 && res.status !== 200) return httpError(res.status);

    const body = asRecord(res.json);
    const sid = asMessagingServiceSid(body?.sid);
    if (!sid) return providerError("provider_response_unparseable", false);
    if (body?.account_sid !== creds.accountSid || body.friendly_name !== claimFriendlyName(input.claimKey)) {
      return providerError("provider_resource_mismatch", false);
    }
    return { ok: true, messagingServiceSid: sid };
  },

  async purchaseNumber(input: NumberOrder): Promise<ProviderResult<{ phoneNumberSid: string; phoneNumber: string }>> {
    const creds = await registrationCredentials(account);
    if (!creds.ok) return credentialsError(creds);

    const form = new URLSearchParams();
    form.set("PhoneNumber", input.phoneNumber);
    form.set("FriendlyName", claimFriendlyName(input.claimKey));

    if (authorize && !(await authorize())) return providerError("provider_not_configured", false);
    if ((await input.authorize()) !== true) return providerError("purchase_refused", true);
    const res = await request(
      creds,
      `${API_BASE}/Accounts/${encodeURIComponent(creds.accountSid)}/IncomingPhoneNumbers.json`,
      { method: "POST", form },
    );
    if (!res.ok) return res;

    if ([400, 402, 403, 404].includes(res.status)) {
      const rejection = asRecord(res.json);
      const code = rejection?.code;
      if (input.recordRefusal) {
        if (rejection?.status !== res.status || typeof code !== "number" || !Number.isSafeInteger(code) || code < 10000 || code > 99999) {
          return providerError("provider_response_unparseable", false);
        }
        if ((await input.recordRefusal(res.status, code)) !== true) return providerError("provider_resource_mismatch", false);
      }
      if (typeof code === "number" && NUMBER_UNAVAILABLE_CODES.has(code)) return providerError("number_no_longer_available", false);
      await tellPurchaseRefused(creds.accountSid, res.status, typeof code === "number" ? code : null);
      return providerError("purchase_refused", true);
    }
    if (res.status !== 201 && res.status !== 200) return httpError(res.status);

    const rec = asRecord(res.json);
    const sid = asPhoneNumberSid(rec?.sid);
    const number = asE164(rec?.phone_number);
    if (!sid || !number) return providerError("provider_response_unparseable", false);
    if (rec?.account_sid !== creds.accountSid || rec.friendly_name !== claimFriendlyName(input.claimKey) || number !== input.phoneNumber) {
      return providerError("provider_resource_mismatch", false);
    }
    return { ok: true, phoneNumberSid: sid, phoneNumber: number };
  },

  async attachNumberToService(input: {
    messagingServiceSid: string;
    phoneNumberSid: string;
    phoneNumber: string;
  }): Promise<ProviderAck> {
    const creds = await registrationCredentials(account);
    if (!creds.ok) return credentialsError(creds);

    const form = new URLSearchParams();
    form.set("PhoneNumberSid", input.phoneNumberSid);

    if (authorize && !(await authorize())) return providerError("provider_not_configured", false);
    const url = `${MESSAGING_BASE}/Services/${encodeURIComponent(input.messagingServiceSid)}/PhoneNumbers`;
    const res = await request(creds, url, { method: "POST", form });
    if (!res.ok) return res;
    let membership = asRecord(res.json);
    if (res.status === 409) {
      if (authorize && !(await authorize())) return providerError("provider_not_configured", false);
      const read = await request(creds, `${url}/${encodeURIComponent(input.phoneNumberSid)}`, { method: "GET" });
      if (!read.ok || read.status !== 200) return providerError("provider_resource_mismatch", false);
      membership = asRecord(read.json);
    } else if (res.status !== 201 && res.status !== 200) {
      return httpError(res.status);
    }
    if (membership?.account_sid !== creds.accountSid || membership.service_sid !== input.messagingServiceSid
        || membership.sid !== input.phoneNumberSid || membership.phone_number !== input.phoneNumber) {
      return providerError("provider_resource_mismatch", false);
    }
    return { ok: true };
  },

  async configureInboundWebhook(input: {
    messagingServiceSid: string;
    inboundWebhookUrl: string;
  }): Promise<ProviderAck> {
    const creds = await registrationCredentials(account);
    if (!creds.ok) return credentialsError(creds);

    const form = new URLSearchParams();
    form.set("InboundRequestUrl", input.inboundWebhookUrl);
    form.set("InboundMethod", "POST");

    if (authorize && !(await authorize())) return providerError("provider_not_configured", false);
    const res = await request(
      creds,
      `${MESSAGING_BASE}/Services/${encodeURIComponent(input.messagingServiceSid)}`,
      { method: "POST", form },
    );
    if (!res.ok) return res;
    if (res.status !== 200) return httpError(res.status);
    return { ok: true };
  },

  async configureStatusCallback(input: {
    messagingServiceSid: string;
    statusCallbackUrl: string;
  }): Promise<ProviderAck> {
    const creds = await registrationCredentials(account);
    if (!creds.ok) return credentialsError(creds);

    const form = new URLSearchParams();
    form.set("StatusCallback", input.statusCallbackUrl);

    if (authorize && !(await authorize())) return providerError("provider_not_configured", false);
    const res = await request(
      creds,
      `${MESSAGING_BASE}/Services/${encodeURIComponent(input.messagingServiceSid)}`,
      { method: "POST", form },
    );
    if (!res.ok) return res;
    if (res.status !== 200) return httpError(res.status);
    return { ok: true };
  },

  async sendProvisioningTest(input: {
    messagingServiceSid: string;
    to: string;
    body: string;
      fromPhoneNumber?: string;
  }): Promise<ProviderResult<{ messageSid: string; sentFrom: string | null }>> {
    if (!outboundSmsFence().allowed) return providerError("provider_not_configured", false);
    if (!isSupportedSmsDestination(input.to)) return providerError("provider_rejected", false);
    const creds = await sendingCredentials(account);
    if (!creds.ok) return credentialsError(creds);

    const form = new URLSearchParams();
    form.set("MessagingServiceSid", input.messagingServiceSid);
    form.set("To", input.to);
    form.set("Body", input.body);
      if (input.fromPhoneNumber) form.set("From", input.fromPhoneNumber);

    const res = await request(
      creds,
      `${API_BASE}/Accounts/${encodeURIComponent(creds.accountSid)}/Messages.json`,
      { method: "POST", form },
    );
    if (!res.ok) return res;
    if (res.status !== 201 && res.status !== 200) return httpError(res.status);

      const rec = asRecord(res.json);
      const sid = asString(rec?.sid);
    if (!sid) return providerError("provider_response_unparseable", false);
      return { ok: true, messageSid: sid, sentFrom: asE164(rec?.from) };
  },
});

export const twilioCampaignStatusReader = (account: TwilioAccount): CampaignStatusReader => ({
  async readCampaignStatus(input: {
    messagingServiceSid: string;
  }): Promise<ProviderResult<{ campaign: CampaignReading }>> {
    const creds = await accountCredentials(account);
    if (!creds.ok) return credentialsError(creds);

    const res = await request(
      creds,
      `${MESSAGING_BASE}/Services/${encodeURIComponent(input.messagingServiceSid)}/Compliance/Usa2p`,
      { method: "GET" },
    );
    if (!res.ok) return res;
    if (res.status !== 200) return httpError(res.status);

    const list = asArray(asRecord(res.json)?.compliance);
    if (!list || list.length > 1) return providerError("provider_response_unparseable", false);
    if (list.length === 0) return { ok: true, campaign: { campaignSid: null, status: null } };
    const row = asRecord(list[0]);
    if (!row) return providerError("provider_response_unparseable", false);
    return { ok: true, campaign: { campaignSid: asString(row.sid), status: asString(row.campaign_status) } };
  },

  async readTollfreeVerification(input: {
    phoneNumber: string;
  }): Promise<ProviderResult<{ verification: TollfreeVerificationReading }>> {
    const creds = await accountCredentials(account);
    if (!creds.ok) return credentialsError(creds);
    const none: TollfreeVerificationReading = { verificationSid: null, status: null, editAllowed: false, editExpiration: null, errorCodes: [], numberOwned: true };

    const owned = await request(
      creds,
      `${API_BASE}/Accounts/${encodeURIComponent(creds.accountSid)}` +
        `/IncomingPhoneNumbers.json?PhoneNumber=${encodeURIComponent(input.phoneNumber)}&PageSize=2`,
      { method: "GET" },
    );
    if (!owned.ok) return owned;
    if (owned.status !== 200) return httpError(owned.status);
    const numbers = asArray(asRecord(owned.json)?.incoming_phone_numbers);
    if (!numbers) return providerError("provider_response_unparseable", false);
    if (numbers.length === 0) return { ok: true, verification: { ...none, numberOwned: false } };
    if (numbers.length > 1) return providerError("provider_resource_mismatch", false);
    const numberRec = asRecord(numbers[0]);
    const pnSid = numberRec ? asPhoneNumberSid(numberRec.sid) : null;
    if (!pnSid || asE164(numberRec?.phone_number) !== input.phoneNumber) return providerError("provider_response_unparseable", false);

    const res = await request(
      creds,
      `${MESSAGING_BASE}/Tollfree/Verifications?TollfreePhoneNumberSid=${encodeURIComponent(pnSid)}&PageSize=2`,
      { method: "GET" },
    );
    if (!res.ok) return res;
    if (res.status !== 200) return httpError(res.status);
    const list = asArray(asRecord(res.json)?.verifications);
    if (!list || list.length > 1) return providerError("provider_response_unparseable", false);
    if (list.length === 0) return { ok: true, verification: none };
    const row = asRecord(list[0]);
    const status = asString(row?.status);
    if (!row || !status) return providerError("provider_response_unparseable", false);
    const codes = [row.error_code, ...(asArray(row.rejection_reasons) ?? []).map((r) => asRecord(r)?.code)]
      .map((c) => (typeof c === "number" ? c : typeof c === "string" && /^[0-9]{1,6}$/.test(c) ? Number(c) : null))
      .filter((c): c is number => c !== null && Number.isInteger(c) && c > 0);
    return {
      ok: true,
      verification: {
        verificationSid: asString(row.sid),
        status,
        editAllowed: row.edit_allowed === true,
        editExpiration: asInstant(row.edit_expiration),
        errorCodes: [...new Set(codes)],
        numberOwned: true,
      },
    };
  },
});

export const twilioTollfreeInquiryStarter = (
  account: TwilioAccount, authorize?: (stage: "filing" | "correction") => Promise<boolean>,
): TollfreeInquiryStarter => ({
  async startTollfreeInquiry(input) {
    const creds = await registrationCredentials(account);
    if (!creds.ok) return credentialsError(creds);
    const form = new URLSearchParams();
    form.set("TollfreePhoneNumber", input.phoneNumber);
    form.set("NotificationEmail", input.notificationEmail);
    if (input.businessType === "sole_proprietor") form.set("BusinessType", "SOLE_PROPRIETOR");
    if (input.customerProfileSid && PROFILE_SID.test(input.customerProfileSid)) form.set("CustomerProfileSid", input.customerProfileSid);
    if (authorize && !(await authorize(input.businessType === null ? "correction" : "filing"))) return providerError("provider_not_configured", false);
    const res = await request(creds, `${TRUSTHUB_BASE}/ComplianceInquiries/Tollfree/Initialize`, { method: "POST", form });
    if (!res.ok) return res;
    if (res.status === 409) return { ok: false, code: "tollfree_request_closed", retryable: false };
    const rec = asRecord(res.json);
    const inquiryId = asString(rec?.inquiry_id);
    const sessionToken = asString(rec?.inquiry_session_token);
    const opened = res.status === 200 || res.status === 201;
    if (!opened || !inquiryId || !sessionToken) {
      await tellFormNotOpened("toll_free", creds.accountSid, res.status);
      return opened ? providerError("provider_response_unparseable", false) : httpError(res.status);
    }
    return { ok: true, session: { inquiryId, sessionToken, registrationId: asString(rec?.registration_id) } };
  },
});

const CUSTOMER_PROFILE_STATUS: Record<string, CustomerProfileStatus> = {
  "draft": "draft",
  "pending-review": "pending_review",
  "in-review": "in_review",
  "twilio-approved": "approved",
  "twilio-rejected": "rejected",
};

export const twilioCustomerProfileProvider = (account: TwilioAccount, authorize?: () => Promise<boolean>): CustomerProfileProvider => ({
  async startCustomerProfileInquiry(input) {
    const creds = await registrationCredentials(account);
    if (!creds.ok) return credentialsError(creds);
    if (input.resumeCustomerId !== null && !CUSTOMER_ID.test(input.resumeCustomerId)) return providerError("provider_rejected", false);
    const form = new URLSearchParams();
    form.set("PrimaryProfileSid", input.primaryProfileSid);
    form.set("NotificationEmail", input.notificationEmail);
    const path = input.resumeCustomerId
      ? `/ComplianceInquiries/Customers/${encodeURIComponent(input.resumeCustomerId)}/Initialize`
      : "/ComplianceInquiries/Customers/Initialize";
    if (authorize && !(await authorize())) return providerError("provider_not_configured", false);
    const res = await request(creds, `${TRUSTHUB_BASE}${path}`, { method: "POST", form });
    if (!res.ok) return res;
    const rec = asRecord(res.json);
    const inquiryId = asString(rec?.inquiry_id);
    const sessionToken = asString(rec?.inquiry_session_token);
    const customerId = asString(rec?.customer_id);
    const opened = res.status === 200 || res.status === 201;
    if (!opened || !inquiryId || !sessionToken || !customerId || !CUSTOMER_ID.test(customerId)) {
      await tellFormNotOpened("business_profile", creds.accountSid, res.status);
      return opened ? providerError("provider_response_unparseable", false) : httpError(res.status);
    }
    if (input.resumeCustomerId && customerId !== input.resumeCustomerId) return providerError("provider_resource_mismatch", false);
    return { ok: true, session: { inquiryId, sessionToken, customerId } };
  },

  async readCustomerProfile(input) {
    const creds = await accountCredentials(account);
    if (!creds.ok) return credentialsError(creds);
    if (!PROFILE_SID.test(input.customerProfileSid)) return providerError("provider_rejected", false);
    const res = await request(creds, `${TRUSTHUB_BASE}/CustomerProfiles/${encodeURIComponent(input.customerProfileSid)}`, { method: "GET" });
    if (!res.ok) return res;
    if (res.status !== 200) return httpError(res.status);
    const rec = asRecord(res.json);
    if (!rec || asString(rec.sid) !== input.customerProfileSid) return providerError("provider_response_unparseable", false);
    const raw = asString(rec.status);
    return { ok: true, status: raw ? (CUSTOMER_PROFILE_STATUS[raw] ?? null) : null };
  },
});
