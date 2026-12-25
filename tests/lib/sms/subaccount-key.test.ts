import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { madeUpTwilio } from "@/tests/lib/sms/helpers/made-up-twilio";
import { HONE_ENV, LEGACY_ENV, LEGACY_SID, PARENT_SID, PARENT_TOKEN, US_SUB_SID, US_SUB_TOKEN } from "../../fixtures/twilio-accounts";
vi.unmock("@/lib/sms/subaccount-key");
import { FAILED_READ_GAP_MS, forgetAllSubaccountKeys, KEY_LIFETIME_MS, REREAD_GAP_MS, subaccountKey } from "@/lib/sms/subaccount-key";

let state: string | null | "broken";
let reads: number;
let twilio: ReturnType<typeof madeUpTwilio>;
let printed: string[];
const admin = {
  rpc: async (_fn: string, args: { p_account_sid: string }) => {
    reads += 1;
    if (state === "broken") return { data: null, error: { code: "08006", message: "connection lost" } };
    return { data: args.p_account_sid === US_SUB_SID && state ? [{ studio_id: "studio", account_sid: US_SUB_SID, state }] : [], error: null };
  },
} as unknown as SupabaseClient;
const ask = (now: number, options: { reread?: boolean; evenIfSuspended?: boolean } = {}, sid = US_SUB_SID) => subaccountKey(sid, { admin, now, ...options });
const KEY = { ok: true, authToken: US_SUB_TOKEN, studioId: "studio", state: "active" };

beforeEach(() => {
  forgetAllSubaccountKeys();
  state = "active";
  reads = 0;
  printed = [];
  twilio = madeUpTwilio({});
  vi.stubGlobal("fetch", twilio.fetch);
  for (const level of ["log", "error", "warn"] as const) vi.spyOn(console, level).mockImplementation((...a: unknown[]) => void printed.push(a.map(String).join(" ")));
  for (const [name, value] of Object.entries({ ...LEGACY_ENV, ...HONE_ENV })) vi.stubEnv(name, value);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("a studio's own key", () => {
  it("is read from the parent once, kept ten minutes, then read again", async () => {
    expect(await ask(0)).toEqual(KEY);
    expect(await ask(KEY_LIFETIME_MS - 1)).toEqual(KEY);
    expect(twilio.calls).toEqual(["parent"]);
    expect(await ask(KEY_LIFETIME_MS)).toEqual(KEY);
    expect(twilio.calls).toEqual(["parent", "parent"]);
  });
  it("many askers at once share one question", async () => {
    expect(await Promise.all(Array.from({ length: 20 }, () => ask(0)))).toEqual(Array(20).fill(KEY));
    expect(twilio.calls).toEqual(["parent"]);
  });
  it("Hone's own table is asked every time, so a stopped account loses its key at once", async () => {
    await ask(0);
    state = "suspended";
    expect(await ask(1)).toEqual({ ok: false, reason: "stopped" });
    state = "active";
    await ask(REREAD_GAP_MS);
    expect(twilio.calls).toHaveLength(2);
    expect(reads).toBe(3);
  });
  it.each(["suspended", "closed"] as const)("%s: no key for buying, reading or texting", async (now) => {
    state = now;
    expect(await ask(0)).toEqual({ ok: false, reason: "stopped" });
    expect(twilio.calls).toEqual([]);
  });
  it("an unreadable table gives no key", async () => {
    await ask(0);
    state = "broken";
    expect(await ask(1)).toEqual({ ok: false, reason: "unavailable" });
  });
  it.each([["never made by Hone", `AC${"9".repeat(32)}`], ["the parent", PARENT_SID], ["the older account", LEGACY_SID]])("an account %s: Twilio is not asked, and a flood asks the table once a minute", async (_name, sid) => {
    for (let i = 0; i < 50; i += 1) expect(await ask(i, {}, sid)).toEqual({ ok: false, reason: "unknown" });
    expect([twilio.calls, reads]).toEqual([[], 1]);
    await ask(REREAD_GAP_MS, {}, sid);
    expect(reads).toBe(2);
  });
  it("text that is no account id asks nobody", async () => {
    expect(await ask(0, {}, "../Accounts")).toEqual({ ok: false, reason: "unknown" });
    expect(reads).toBe(0);
  });
  it("a second look is allowed once a minute, a failed one every five seconds", async () => {
    await ask(0);
    expect(await ask(1, { reread: true })).toEqual({ ok: false, reason: "asked_too_soon" });
    expect(await ask(REREAD_GAP_MS, { reread: true })).toEqual(KEY);
    forgetAllSubaccountKeys();
    twilio.goDown("parent", "timeout");
    expect(await ask(0)).toEqual({ ok: false, reason: "unavailable" });
    expect(await ask(1)).toEqual({ ok: false, reason: "asked_too_soon" });
    twilio.comeBack();
    expect(await ask(FAILED_READ_GAP_MS)).toEqual(KEY);
  });
  it.each([
    ["another account", { sid: PARENT_SID }],
    ["an account of another owner", { owner_account_sid: LEGACY_SID }],
    ["no key", { auth_token: undefined }],
    ["a key of no known shape", { auth_token: "short" }],
  ])("an answer naming %s is not taken", async (_name, over) => {
    vi.stubGlobal("fetch", async () => Response.json({ sid: US_SUB_SID, owner_account_sid: PARENT_SID, auth_token: US_SUB_TOKEN, ...over }));
    expect(await ask(0)).toEqual({ ok: false, reason: "unavailable" });
  });
  it("nothing printed ever holds a key or an account", async () => {
    await ask(0);
    vi.stubGlobal("fetch", async () => Response.json({ message: `bad ${US_SUB_TOKEN}` }, { status: 401 }));
    await ask(KEY_LIFETIME_MS);
    vi.stubGlobal("fetch", async () => { throw new Error(`https://x:${PARENT_TOKEN}@api`); });
    await ask(KEY_LIFETIME_MS + FAILED_READ_GAP_MS);
    expect(printed).toHaveLength(2);
    expect(printed.join()).not.toMatch(/AC[0-9a-f]{32}|[a-f0-9]{32}/);
  });
});
