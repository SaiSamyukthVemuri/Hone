import "server-only";
import { onSyntheticKappa, simulatedMissedTexts } from "../kappa-simulation";
import { honeParentCredentials, type TwilioCredentials } from "../twilio-account";
import { ACCOUNT_SID, AUTH_TOKEN, asArray, asRecord, PROVIDER_REQUEST_TIMEOUT_MS, providerError, type ProviderResult } from "./types";

// Constraint: a subaccount is found again by its reference, so one made but not saved is never made twice.
export interface SubaccountProvider {
  findByReference(reference: string): Promise<ProviderResult<{ accountSids: string[] }>>;
  create(reference: string): Promise<ProviderResult<{ accountSid: string }>>;
}

const ACCOUNTS = "https://api.twilio.com/2010-04-01/Accounts.json";

// Constraint: Twilio waits 15 seconds in all for an answer to an incoming text, its repeats included.
export const KEY_READ_LIMIT_MS = 4_000;

type Answer = ProviderResult<{ status: number; json: unknown }>;

async function parentRequest(url: string, form?: URLSearchParams, limitMs = PROVIDER_REQUEST_TIMEOUT_MS): Promise<Answer> {
  const parent = honeParentCredentials();
  return parent ? accountRequest(parent, url, form, limitMs) : providerError("provider_not_configured", false);
}

export async function accountRequest(account: TwilioCredentials, url: string, form: URLSearchParams | undefined, limitMs: number): Promise<Answer> {
  // Security: the test site never asks a real Twilio account, whatever keys it holds.
  if (onSyntheticKappa()) return providerError("provider_not_configured", false);
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), limitMs);
  try {
    const res = await fetch(url, {
      method: form ? "POST" : "GET",
      headers: {
        Authorization: `Basic ${Buffer.from(`${account.accountSid}:${account.authToken}`).toString("base64")}`,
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
  const res = await parentRequest(`${ACCOUNTS.slice(0, -".json".length)}/${accountSid}.json`, undefined, KEY_READ_LIMIT_MS);
  if (!res.ok) return res;
  const row = asRecord(res.json);
  return row?.sid === accountSid && row.owner_account_sid === honeParentCredentials()?.accountSid && typeof row.auth_token === "string" && AUTH_TOKEN.test(row.auth_token)
    ? { ok: true, authToken: row.auth_token }
    : providerError("provider_response_unparseable", false);
}

export type InboundText = { messageSid: string; from: string; body: string; sentAt: number };
const LIST_LIMIT_MS = 8_000;
const LIST_PAGES = 10;
const API = "https://api.twilio.com";

// Constraint: a list that could not be read to its end counts as not read.
export async function listInboundTexts(account: TwilioCredentials, to: string, since: Date): Promise<InboundText[] | null> {
  const simulated = simulatedMissedTexts(to);
  if (simulated !== undefined) return simulated;
  const list = `${ACCOUNTS.slice(0, -".json".length)}/${account.accountSid}/Messages.json`;
  const texts: InboundText[] = [];
  let url: string | null = `${list}?${new URLSearchParams({ To: to, "DateSent>": since.toISOString().slice(0, 10), PageSize: "200" })}`;
  for (let page = 0; url !== null; page += 1) {
    if (page === LIST_PAGES) return null;
    const res: Answer = await accountRequest(account, url, undefined, LIST_LIMIT_MS);
    if (!res.ok) return null;
    const answer = asRecord(res.json);
    const rows = asArray(answer?.messages);
    if (!rows) return null;
    for (const raw of rows) {
      const row = asRecord(raw);
      if (row?.direction !== "inbound" || row.to !== to) continue;
      const sentAt = Date.parse(String(row.date_sent ?? row.date_created));
      if (typeof row.sid !== "string" || typeof row.from !== "string" || typeof row.body !== "string" || Number.isNaN(sentAt)) return null;
      texts.push({ messageSid: row.sid, from: row.from, body: row.body, sentAt });
    }
    const next = answer?.next_page_uri;
    url = typeof next === "string" && next !== "" ? `${API}${next}` : null;
    // Security: the key goes only to this account's own list.
    if (url !== null && !url.startsWith(`${list}?`)) return null;
  }
  return texts;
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
