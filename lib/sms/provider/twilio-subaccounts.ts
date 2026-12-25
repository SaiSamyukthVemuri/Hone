import "server-only";
import { honeParentCredentials } from "../twilio-account";
import { ACCOUNT_SID, AUTH_TOKEN, asArray, asRecord, PROVIDER_REQUEST_TIMEOUT_MS, providerError, type ProviderResult } from "./types";

// Constraint: a subaccount is found again by its reference, so one made but not saved is never made twice.
export interface SubaccountProvider {
  findByReference(reference: string): Promise<ProviderResult<{ accountSids: string[] }>>;
  create(reference: string): Promise<ProviderResult<{ accountSid: string }>>;
}

const ACCOUNTS = "https://api.twilio.com/2010-04-01/Accounts.json";

async function parentRequest(url: string, form?: URLSearchParams): Promise<ProviderResult<{ status: number; json: unknown }>> {
  const parent = honeParentCredentials();
  if (!parent) return providerError("provider_not_configured", false);
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), PROVIDER_REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: form ? "POST" : "GET",
      headers: {
        Authorization: `Basic ${Buffer.from(`${parent.accountSid}:${parent.authToken}`).toString("base64")}`,
        Accept: "application/json",
        ...(form ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
      },
      body: form?.toString(),
      signal: stop.signal,
      cache: "no-store",
    });
    if (res.status === 401 || res.status === 403) return providerError("provider_unauthorized", false);
    if (res.status !== 200 && res.status !== 201) return providerError(res.status === 429 || res.status >= 500 ? "provider_unavailable" : "provider_rejected", res.status === 429 || res.status >= 500);
    return { ok: true, status: res.status, json: await res.json() };
  } catch {
    return providerError("provider_network", true);
  } finally {
    clearTimeout(timer);
  }
}

// Security: an answer that is not a subaccount of Hone's own parent under this very reference is never taken.
function ownSubaccount(raw: unknown, reference: string): string | null {
  const row = asRecord(raw);
  const sid = row?.sid;
  return typeof sid === "string" && ACCOUNT_SID.test(sid) && row?.friendly_name === reference && row.owner_account_sid === honeParentCredentials()?.accountSid && sid !== row.owner_account_sid
    ? sid
    : null;
}

// Security: only the key of the very account that was asked for, and only one that sits under Hone's own parent.
export async function readSubaccountKey(accountSid: string): Promise<ProviderResult<{ authToken: string }>> {
  const res = await parentRequest(`${ACCOUNTS.slice(0, -".json".length)}/${accountSid}.json`);
  if (!res.ok) return res;
  const row = asRecord(res.json);
  return row?.sid === accountSid && row.owner_account_sid === honeParentCredentials()?.accountSid && typeof row.auth_token === "string" && AUTH_TOKEN.test(row.auth_token)
    ? { ok: true, authToken: row.auth_token }
    : providerError("provider_response_unparseable", false);
}

export const twilioSubaccountProvider: SubaccountProvider = {
  async findByReference(reference) {
    const res = await parentRequest(`${ACCOUNTS}?${new URLSearchParams({ FriendlyName: reference, PageSize: "20" })}`);
    if (!res.ok) return res;
    const list = asArray(asRecord(res.json)?.accounts);
    if (!list) return providerError("provider_response_unparseable", false);
    return { ok: true, accountSids: list.map((row) => ownSubaccount(row, reference)).filter((sid): sid is string => sid !== null) };
  },
  async create(reference) {
    const res = await parentRequest(ACCOUNTS, new URLSearchParams({ FriendlyName: reference }));
    if (!res.ok) return res;
    const accountSid = ownSubaccount(res.json, reference);
    return accountSid ? { ok: true, accountSid } : providerError("provider_response_unparseable", false);
  },
};
