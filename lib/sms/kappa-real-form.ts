import "server-only";
import { onSyntheticKappa } from "./kappa-simulation";
import { CUSTOMER_ID, PROFILE_SID, TOLL_FREE_E164 } from "./provider/types";

export type RealFormSetup = { studioId: string; accountSid: string; authToken: string; primaryProfileSid: string; notificationEmail: string; canadianSid: string };
export type RealFormState = { kind: "off" } | { kind: "incomplete"; names: string[] } | { kind: "same_account" } | { kind: "ready"; setup: RealFormSetup };

const ACCOUNT_SID = /^AC[0-9a-fA-F]{32}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const VALUES = {
  KAPPA_FORM_STUDIO_ID: UUID,
  KAPPA_FORM_ACCOUNT_SID: ACCOUNT_SID,
  KAPPA_FORM_AUTH_TOKEN: /^[0-9a-fA-F]{32}$/,
  KAPPA_FORM_PRIMARY_PROFILE_SID: PROFILE_SID,
  KAPPA_FORM_NOTIFICATION_EMAIL: EMAIL,
  KAPPA_FORM_CANADIAN_ACCOUNT_SID: ACCOUNT_SID,
} as const;

// Security: names of its own that no other code reads, so these values never open buying or sending.
export function realFormState(env: Readonly<Record<string, string | undefined>> = process.env): RealFormState {
  if (!onSyntheticKappa() || env.KAPPA_FORM_ENABLED !== "true") return { kind: "off" };
  const value = (name: keyof typeof VALUES) => env[name]?.trim() ?? "";
  const names = (Object.keys(VALUES) as Array<keyof typeof VALUES>).filter((name) => !VALUES[name].test(value(name)));
  if (names.length > 0) return { kind: "incomplete", names };
  const setup = {
    studioId: value("KAPPA_FORM_STUDIO_ID"),
    accountSid: value("KAPPA_FORM_ACCOUNT_SID"),
    authToken: value("KAPPA_FORM_AUTH_TOKEN"),
    primaryProfileSid: value("KAPPA_FORM_PRIMARY_PROFILE_SID"),
    notificationEmail: value("KAPPA_FORM_NOTIFICATION_EMAIL"),
    canadianSid: value("KAPPA_FORM_CANADIAN_ACCOUNT_SID"),
  };
  return sameId(setup.accountSid, setup.canadianSid) ? { kind: "same_account" } : { kind: "ready", setup };
}

const sameId = (a: unknown, b: string) => typeof a === "string" && a.toLowerCase() === b.toLowerCase();

// Security: the whole list of what may go out. Nothing here buys, sends, submits, changes or deletes.
type Call =
  | { kind: "account" }
  | { kind: "primary_profile" }
  | { kind: "toll_free_numbers" }
  | { kind: "profile_session"; customerId: string | null }
  | { kind: "toll_free_session"; phoneNumber: string };

const TRUSTHUB = "https://trusthub.twilio.com/v1";

function requestFor(setup: RealFormSetup, call: Call): { method: "GET" | "POST"; url: string; form?: Record<string, string> } {
  const account = `https://api.twilio.com/2010-04-01/Accounts/${setup.accountSid}`;
  switch (call.kind) {
    case "account":
      return { method: "GET", url: `${account}.json` };
    case "primary_profile":
      return { method: "GET", url: `${TRUSTHUB}/CustomerProfiles/${setup.primaryProfileSid}` };
    case "toll_free_numbers":
      return { method: "GET", url: `${account}/IncomingPhoneNumbers/TollFree.json?PageSize=20` };
    case "profile_session":
      return {
        method: "POST",
        url: `${TRUSTHUB}/ComplianceInquiries/Customers/${call.customerId ? `${encodeURIComponent(call.customerId)}/` : ""}Initialize`,
        form: { PrimaryProfileSid: setup.primaryProfileSid, NotificationEmail: setup.notificationEmail },
      };
    case "toll_free_session":
      return {
        method: "POST",
        url: `${TRUSTHUB}/ComplianceInquiries/Tollfree/Initialize`,
        form: { TollfreePhoneNumber: call.phoneNumber, NotificationEmail: setup.notificationEmail },
      };
  }
}

type Answer = { ok: true; body: Record<string, unknown> } | { ok: false; status: number; code?: number };

async function ask(setup: RealFormSetup, call: Call): Promise<Answer> {
  const { method, url, form } = requestFor(setup, call);
  try {
    const res = await fetch(url, {
      method,
      headers: { Authorization: `Basic ${Buffer.from(`${setup.accountSid}:${setup.authToken}`).toString("base64")}` },
      ...(form ? { body: new URLSearchParams(form) } : {}),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (res.ok && body && typeof body === "object") return { ok: true, body };
    return { ok: false, status: res.status, ...(typeof body?.code === "number" ? { code: body.code } : {}) };
  } catch {
    return { ok: false, status: 0 };
  }
}

export type RealAccount = { name: string; subaccount: boolean; primaryProfile: string | null; tollFreeNumbers: string[] };
export type RealFormRefusal = "no_answer" | "sign_in_refused" | "not_this_account" | "canadian_account" | "trial_account" | "not_active" | "not_owned" | "already_decided" | "form_refused";
type Refused = { ok: false; reason: RealFormRefusal; status?: number; code?: number };

const str = (v: unknown) => (typeof v === "string" && v ? v : null);
const refusedAs = (reason: RealFormRefusal, { status, code }: { status: number; code?: number }): Refused => ({
  ok: false, reason: status === 0 ? "no_answer" : status === 401 ? "sign_in_refused" : reason, status, code,
});

// Constraint: the account is read again before each opening, so a changed value cannot open a form elsewhere.
async function checkAccount(setup: RealFormSetup): Promise<{ ok: true; name: string; subaccount: boolean } | Refused> {
  const read = await ask(setup, { kind: "account" });
  if (!read.ok) return refusedAs("not_this_account", read);
  const { sid, owner_account_sid: owner, type, status, friendly_name: name } = read.body;
  if (!sameId(sid, setup.accountSid)) return { ok: false, reason: "not_this_account" };
  if (sameId(sid, setup.canadianSid) || sameId(owner, setup.canadianSid)) return { ok: false, reason: "canadian_account" };
  if (type === "Trial") return { ok: false, reason: "trial_account" };
  if (status !== "active") return { ok: false, reason: "not_active" };
  return { ok: true, name: str(name) ?? "", subaccount: str(owner) !== null && !sameId(owner, setup.accountSid) };
}

async function ownedTollFreeNumbers(setup: RealFormSetup): Promise<{ ok: true; numbers: string[] } | Refused> {
  const read = await ask(setup, { kind: "toll_free_numbers" });
  if (!read.ok) return refusedAs("form_refused", read);
  const rows = Array.isArray(read.body.incoming_phone_numbers) ? (read.body.incoming_phone_numbers as Array<Record<string, unknown> | null>) : [];
  return { ok: true, numbers: rows.map((row) => str(row?.phone_number)).filter((n): n is string => n !== null && TOLL_FREE_E164.test(n)) };
}

export async function readRealAccount(setup: RealFormSetup): Promise<{ ok: true; account: RealAccount } | Refused> {
  const account = await checkAccount(setup);
  if (!account.ok) return account;
  const [profile, owned] = await Promise.all([ask(setup, { kind: "primary_profile" }), ownedTollFreeNumbers(setup)]);
  if (!owned.ok) return owned;
  return {
    ok: true,
    account: { name: account.name, subaccount: account.subaccount, primaryProfile: profile.ok ? str(profile.body.status) : null, tollFreeNumbers: owned.numbers },
  };
}

export type RealSession = { ok: true; sessionId: string; sessionToken: string };

function sessionFrom(body: Record<string, unknown>): RealSession | Refused {
  const [sessionId, sessionToken] = [str(body.inquiry_id), str(body.inquiry_session_token)];
  return sessionId && sessionToken ? { ok: true, sessionId, sessionToken } : { ok: false, reason: "form_refused" };
}

const refusedForm = (read: { status: number; code?: number }) => refusedAs(read.status === 409 ? "already_decided" : "form_refused", read);

export async function openProfileForm(setup: RealFormSetup, draft: string | null): Promise<(RealSession & { customerId: string }) | Refused> {
  const account = await checkAccount(setup);
  if (!account.ok) return account;
  const mine = draft !== null && CUSTOMER_ID.test(draft) && draft.toLowerCase().includes(setup.accountSid.toLowerCase()) ? draft : null;
  const read = await ask(setup, { kind: "profile_session", customerId: mine });
  if (!read.ok) return refusedForm(read);
  const customerId = str(read.body.customer_id);
  if (!customerId || !CUSTOMER_ID.test(customerId)) return { ok: false, reason: "form_refused" };
  const session = sessionFrom(read.body);
  return session.ok ? { ...session, customerId } : session;
}

export async function openTollFreeForm(setup: RealFormSetup, phoneNumber: string): Promise<RealSession | Refused> {
  const account = await checkAccount(setup);
  if (!account.ok) return account;
  const owned = await ownedTollFreeNumbers(setup);
  if (!owned.ok) return owned;
  if (!owned.numbers.includes(phoneNumber)) return { ok: false, reason: "not_owned" };
  const read = await ask(setup, { kind: "toll_free_session", phoneNumber });
  return read.ok ? sessionFrom(read.body) : refusedForm(read);
}
