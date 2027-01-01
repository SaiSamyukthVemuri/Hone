import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { HONE_ENV, LEGACY_ENV, PARENT_SID, PARENT_TOKEN, US_SUB_SID } from "../../fixtures/twilio-accounts";
const alerts = vi.hoisted(() => [] as Array<{ event: string; studioId?: string | null }>);
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: async (a: { event: string }) => void alerts.push(a) }));
import { twilioSubaccountProvider } from "@/lib/sms/provider/twilio-subaccounts";
import { ensureStudioSubaccount } from "@/lib/sms/studio-subaccount";

const REFERENCE = "hone-11111111-2222-4333-8444-555555555555";
const OWN = { sid: US_SUB_SID, friendly_name: REFERENCE, owner_account_sid: PARENT_SID, status: "active" };
let begin: { result: string; reference?: string | null; account_sid?: string | null };
let saved: string;
let atTwilio: Array<Record<string, unknown>>;
let requests: Array<{ method: string; auth: string; form: string }>;
let down: "find" | "create" | null;
const rpcs: string[] = [];
const admin = {
  rpc: async (fn: string, args: Record<string, unknown>) => {
    rpcs.push(fn);
    if (fn === "begin_studio_twilio_account") return { data: [begin], error: null };
    return { data: saved === "broken" ? null : saved, error: saved === "broken" ? { code: "08006" } : null, args };
  },
} as unknown as SupabaseClient;
const press = () => ensureStudioSubaccount({ admin, provider: twilioSubaccountProvider, studioId: "studio" });

beforeEach(() => {
  alerts.length = 0;
  rpcs.length = 0;
  requests = [];
  atTwilio = [];
  down = null;
  begin = { result: "make", reference: REFERENCE, account_sid: null };
  saved = "saved";
  for (const [name, value] of Object.entries({ ...LEGACY_ENV, ...HONE_ENV })) vi.stubEnv(name, value);
  vi.stubGlobal("fetch", async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    expect(new URL(url).pathname).toBe("/2010-04-01/Accounts.json");
    requests.push({ method: init.method, auth: Buffer.from(init.headers.Authorization!.slice(6), "base64").toString(), form: init.body ?? new URL(url).search.slice(1) });
    if (init.method === "GET") return down === "find" ? new Response("{}", { status: 503 }) : Response.json({ accounts: atTwilio });
    if (down === "create") throw new Error("connection lost");
    atTwilio.push(OWN);
    return Response.json(OWN, { status: 201 });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
const MADE = { ok: true, account: { owner: "hone", accountSid: US_SUB_SID } };
const asked = () => requests.map((r) => r.method);

describe("a studio's own Twilio account is made once", () => {
  it("looks first, makes it under Hone's parent with the reference as its name, then saves it", async () => {
    expect(await press()).toEqual(MADE);
    expect(asked()).toEqual(["GET", "POST"]);
    expect(new Set(requests.map((r) => r.auth))).toEqual(new Set([`${PARENT_SID}:${PARENT_TOKEN}`]));
    expect(requests[1]!.form).toBe(new URLSearchParams({ FriendlyName: REFERENCE }).toString());
    expect(rpcs).toEqual(["begin_studio_twilio_account", "save_studio_twilio_account"]);
  });
  it("one made but not saved is found again, not made twice", async () => {
    saved = "broken";
    expect(await press()).toEqual({ ok: false, reason: "unavailable" });
    saved = "saved";
    expect(await press()).toEqual(MADE);
    expect(asked()).toEqual(["GET", "POST", "GET"]);
    expect(atTwilio).toHaveLength(1);
  });
  it.each([
    ["active", { result: "active", account_sid: US_SUB_SID }, MADE],
    ["being made by another press", { result: "busy" }, { ok: false, reason: "busy" }],
    ["suspended", { result: "suspended", account_sid: US_SUB_SID }, { ok: false, reason: "stopped" }],
    ["closed", { result: "closed", account_sid: US_SUB_SID }, { ok: false, reason: "stopped" }],
    ["of no confirmed country", { result: "no_country" }, { ok: false, reason: "country_not_confirmed" }],
  ])("one that is %s: Twilio is not asked", async (_name, answer, out) => {
    begin = answer;
    expect(await press()).toEqual(out);
    expect(asked()).toEqual([]);
  });
  it("two with one reference stop the setup and tell Hone", async () => {
    atTwilio = [OWN, { ...OWN, sid: `AC${"8".repeat(32)}` }];
    expect(await press()).toEqual({ ok: false, reason: "stopped" });
    expect(asked()).toEqual(["GET"]);
    expect(alerts.map((a) => a.event)).toEqual(["sms_studio_subaccount_unclear"]);
  });
  it("one that belongs to another studio stops the setup and tells Hone", async () => {
    saved = "conflict";
    expect(await press()).toEqual({ ok: false, reason: "stopped" });
    expect(alerts).toHaveLength(1);
  });
  it("a lease lost meanwhile is somebody else's turn", async () => {
    saved = "lease_lost";
    expect(await press()).toEqual({ ok: false, reason: "busy" });
  });
  it.each(["find", "create"] as const)("Twilio fails at %s: it can be tried again and nothing is saved", async (at) => {
    down = at;
    expect(await press()).toEqual({ ok: false, reason: "unavailable" });
    expect(rpcs).toEqual(["begin_studio_twilio_account"]);
  });
  it("an answer with another name, another parent or the parent itself is not taken for the studio's", async () => {
    atTwilio = [{ ...OWN, friendly_name: "Maple" }, { ...OWN, owner_account_sid: `AC${"7".repeat(32)}` }, { ...OWN, sid: PARENT_SID }];
    expect(await press()).toEqual(MADE);
    expect(asked()).toEqual(["GET", "POST"]);
  });
  it("without Hone's parent settings nothing is asked", async () => {
    vi.stubEnv("TWILIO_HONE_AUTH_TOKEN", "");
    expect(await press()).toEqual({ ok: false, reason: "unavailable" });
    expect(asked()).toEqual([]);
  });
});
