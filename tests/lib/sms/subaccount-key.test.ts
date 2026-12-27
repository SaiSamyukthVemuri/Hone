import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { madeUpTwilio } from "@/tests/lib/sms/helpers/made-up-twilio";
import { HONE_ENV, LEGACY_ENV, LEGACY_SID, PARENT_SID, PARENT_TOKEN, US_SUB_SID, US_SUB_TOKEN } from "../../fixtures/twilio-accounts";
vi.unmock("@/lib/sms/subaccount-key");
import { KEY_READ_LIMIT_MS } from "@/lib/sms/provider/twilio-subaccounts";
import { SMS_RETRY_DELAY_MS } from "@/lib/waitlist/delivery/retry";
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
const ask = (now: number, options: { reread?: boolean; incoming?: boolean } = {}, sid = US_SUB_SID) => {
  vi.setSystemTime(now);
  return subaccountKey(sid, { admin, ...options });
};
const KEY = { ok: true, authToken: US_SUB_TOKEN, studioId: "studio", state: "active" };

beforeEach(() => {
  vi.useFakeTimers({ now: 0, toFake: ["Date"] });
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
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("a studio's own key", () => {
  it("is read from the parent once, kept ten minutes, then read again", async () => {
    expect(await ask(0)).toMatchObject(KEY);
    expect(await ask(KEY_LIFETIME_MS - 1)).toMatchObject(KEY);
    expect(twilio.calls).toEqual(["parent"]);
    expect(await ask(KEY_LIFETIME_MS)).toMatchObject(KEY);
    expect(twilio.calls).toEqual(["parent", "parent"]);
  });
  it("many askers at once share one question", async () => {
    expect(await Promise.all(Array.from({ length: 20 }, () => ask(0)))).toMatchObject(Array(20).fill(KEY));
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
  it("a second look within a minute gives the key just read; a text to be sent waits half a second after a failed read, an incoming one never", async () => {
    await ask(0);
    expect(await ask(1, { reread: true })).toMatchObject({ ...KEY, justRead: true });
    expect(twilio.calls).toHaveLength(1);
    expect(await ask(REREAD_GAP_MS)).toMatchObject({ ...KEY, justRead: false });
    expect(await ask(REREAD_GAP_MS, { reread: true })).toMatchObject({ ...KEY, justRead: true });
    expect(twilio.calls).toHaveLength(2);
    forgetAllSubaccountKeys();
    twilio.goDown("parent", "timeout");
    expect(await ask(0)).toEqual({ ok: false, reason: "unavailable" });
    const asked = twilio.calls.length;
    expect(await ask(1)).toEqual({ ok: false, reason: "unavailable" });
    expect(twilio.calls).toHaveLength(asked);
    expect(await ask(1, { incoming: true })).toEqual({ ok: false, reason: "unavailable" });
    expect(twilio.calls).toHaveLength(asked + 1);
    twilio.comeBack();
    expect(await ask(1, { incoming: true })).toMatchObject(KEY);
    expect(FAILED_READ_GAP_MS).toBeLessThan(SMS_RETRY_DELAY_MS);
  });
  it.each(["suspended", "closed"] as const)("%s: an incoming text gets the key each time, and it is never kept", async (now) => {
    state = now;
    for (let i = 0; i < 3; i += 1) expect(await ask(i, { incoming: true })).toMatchObject({ ...KEY, state: now });
    expect(twilio.calls).toHaveLength(3);
    expect(await ask(4)).toEqual({ ok: false, reason: "stopped" });
  });
  it("a Twilio that does not answer is given up after four seconds, for everybody who waits", async () => {
    vi.useFakeTimers({ now: 0 });
    twilio.goDown("parent", "slow");
    const waiting = Promise.all([subaccountKey(US_SUB_SID, { admin }), subaccountKey(US_SUB_SID, { admin, incoming: true })]);
    await vi.advanceTimersByTimeAsync(KEY_READ_LIMIT_MS);
    expect(await waiting).toEqual([{ ok: false, reason: "unavailable" }, { ok: false, reason: "unavailable" }]);
    expect(KEY_READ_LIMIT_MS * 3).toBeLessThan(15_000);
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
