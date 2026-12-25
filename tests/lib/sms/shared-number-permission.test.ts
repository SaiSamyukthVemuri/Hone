import { readdirSync, readFileSync } from "node:fs";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LEGACY } from "@/tests/fixtures/twilio-accounts";
vi.unmock("@/lib/sms/studio-allowlist");
vi.unmock("@/lib/sms/studio-country");
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: async () => {} }));
import { readSharedTexting, turnOnSharedTexting } from "@/lib/sms/shared-texting";
import { resolveStudioSmsSender } from "@/lib/sms/studio-sender";

const LISTED = "11111111-1111-4111-8111-111111111111";
const NEW = "33333333-3333-4333-8333-333333333333";
const FROM = "+16045550100";
const KAPPA_FROM = "+14165550100";
const ENV = { TWILIO_FROM_NUMBER: FROM, HONE_SMS_STUDIO_ALLOWLIST: LISTED };
const NO_SENDER = { ok: false, reason: "no_active_sender" };
const UNREAD = { ok: false, reason: "read_failed" };
const listedSender = (senderE164: string) => ({ ok: true, source: "shared", account: LEGACY, messagingServiceSid: null, senderE164 });
const counted = (senderE164: string) => ({ ...listedSender(senderE164), account: { ...LEGACY, countedStudio: NEW } });

type Answer = { data: unknown; error: unknown };
const rule = (state: string, by_itself = true): Answer => ({ data: [{ state, by_itself }], error: null });
const ABSENT: Answer = { data: null, error: { code: "PGRST202", message: "Could not find the function public.shared_texting_state(p_studio_id) in the schema cache", hint: null, details: null } };
const REFUSING: Array<[string, Answer]> = ["off", "no_plan", "not_open", "paused", "studio_closed", "own_number", "not_canadian"].map((state) => [state, rule(state)]);
const UNREADABLE: Array<[string, Answer]> = [
  ["a failed read", { data: null, error: { code: "57014", message: "timeout" } }],
  ["an unknown state", rule("maybe")],
  ["no row", { data: [], error: null }],
  ["half a row", { data: [{ state: "on" }], error: null }],
];

function admin(answer: Answer, over: { country?: string | null; paused?: boolean; fallbackRefused?: boolean } = {}) {
  const calls: string[] = [];
  const country = over.country === undefined ? "CA" : over.country;
  const answers: Record<string, unknown> = {
    resolve_approved_studio_sms_sender: [],
    studio_sms_pause_state: { paused: over.paused === true },
    studio_sms_shared_fallback_refused: over.fallbackRefused === true,
    sms_legacy_stop_sender: { sender: null },
  };
  const query = {
    select: () => query,
    eq: () => query,
    maybeSingle: async () => ({ data: country && { payment_country: country, payment_currency: country === "CA" ? "cad" : "usd" }, error: null }),
  };
  const client = {
    rpc: async (fn: string) => {
      calls.push(fn);
      return fn === "shared_texting_state" ? answer : { data: answers[fn], error: null };
    },
    from: () => query,
  };
  return { db: client as unknown as SupabaseClient, calls };
}

beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => {}); });
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("continuity: the studio on Hone's list texts exactly as before, whatever the rule says", () => {
  it.each([...REFUSING, ...UNREADABLE, ["on", rule("on")] as [string, Answer], ["not applied", ABSENT] as [string, Answer]])("%s: the same sender, uncounted, and the rule is never asked", async (_name, answer) => {
    const { db, calls } = admin(answer);
    expect(await resolveStudioSmsSender(db, LISTED, ENV)).toEqual(listedSender(FROM));
    expect(calls).toEqual(["resolve_approved_studio_sms_sender", "studio_sms_pause_state", "studio_sms_shared_fallback_refused", "sms_legacy_stop_sender"]);
  });
  it("its other refusals stand", async () => {
    expect(await resolveStudioSmsSender(admin(rule("on"), { paused: true }).db, LISTED, ENV)).toEqual(NO_SENDER);
    expect(await resolveStudioSmsSender(admin(rule("on"), { country: "US" }).db, LISTED, ENV)).toEqual(NO_SENDER);
  });
});

describe("every other Canadian studio texts only while the one rule says on", () => {
  it("on: the shared number, counted for that studio, with an unset list too", async () => {
    expect(await resolveStudioSmsSender(admin(rule("on")).db, NEW, ENV)).toEqual(counted(FROM));
    expect(await resolveStudioSmsSender(admin(rule("on")).db, NEW, { TWILIO_FROM_NUMBER: FROM })).toEqual(counted(FROM));
  });
  it.each([...REFUSING, ["not applied", ABSENT] as [string, Answer]])("%s: no sender", async (_name, answer) => {
    expect(await resolveStudioSmsSender(admin(answer).db, NEW, ENV)).toEqual(NO_SENDER);
  });
  it.each(UNREADABLE)("%s: not sent and said to be unread", async (_name, answer) => {
    expect(await resolveStudioSmsSender(admin(answer).db, NEW, ENV)).toEqual(UNREAD);
  });
  it.each([
    ["US studio", { country: "US" }, ENV],
    ["no verified country", { country: null }, ENV],
    ["paused by Hone", { paused: true }, ENV],
    ["its own number already holds client replies", { fallbackRefused: true }, ENV],
    ["Canada not configured", {}, { ...ENV, HONE_SMS_SHARED_SENDER_COUNTRIES: "US" }],
    ["malformed country list", {}, { ...ENV, HONE_SMS_SHARED_SENDER_COUNTRIES: "Canada" }],
    ["no sending number", {}, { HONE_SMS_STUDIO_ALLOWLIST: LISTED }],
  ])("on, but %s: no sender", async (_name, over, env) => {
    expect((await resolveStudioSmsSender(admin(rule("on"), over).db, NEW, env)).ok).toBe(false);
  });
  it("a malformed list refuses before the rule is asked", async () => {
    const { db, calls } = admin(rule("on"));
    expect(await resolveStudioSmsSender(db, NEW, { ...ENV, HONE_SMS_STUDIO_ALLOWLIST: "nope" })).toEqual(NO_SENDER);
    expect(calls).not.toContain("shared_texting_state");
  });
});

describe("nobody edits a setting for a new studio", () => {
  it("a studio nobody ever wrote down texts with the settings production has today", async () => {
    for (const studio of [NEW, "44444444-4444-4444-8444-444444444444"]) {
      expect(await resolveStudioSmsSender(admin(rule("on")).db, studio, ENV)).toMatchObject({ ok: true, account: { countedStudio: studio } });
    }
  });
  it("the switch that opened requests is gone from code, scripts and docs", () => {
    const files = ["app", "lib", "scripts", "docs/runbooks", "e2e"].flatMap((dir) =>
      readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && /\.(tsx?|mjs|md)$/.test(f.name)).map((f) => `${f.parentPath}/${f.name}`));
    expect(files.length).toBeGreaterThan(1000);
    const gone = ["HONE_SMS_SHARED_NUMBER", "REQUESTS_ENABLED"].join("_");
    expect([...files, ".env.local.example", "docs/10_DEPLOYMENT_AND_ENV.md"].filter((f) => readFileSync(f, "utf8").includes(gone))).toEqual([]);
  });
});

describe("what the pages read", () => {
  it("tells the rule's answer apart from no answer", async () => {
    expect(await readSharedTexting(admin(rule("no_plan")).db, NEW)).toEqual({ state: "no_plan", byItself: true });
    expect(await readSharedTexting(admin(ABSENT).db, NEW)).toEqual({ state: "not_available", byItself: false });
    for (const [, answer] of UNREADABLE) expect(await readSharedTexting(admin(answer).db, NEW)).toEqual({ state: "unreadable", byItself: false });
  });
  it.each<[unknown, unknown, string]>([["turned_on", null, "turned_on"], ["not_open", null, "not_open"], ["constructor", null, "failed"], [null, { code: "08006" }, "failed"]])("turning on: %j is %s", async (data, error, expected) => {
    const rpc = vi.fn(async () => ({ data, error }));
    expect(await turnOnSharedTexting({ rpc } as unknown as SupabaseClient, { studioId: NEW, ownerUserId: LISTED })).toBe(expected);
    expect(rpc).toHaveBeenCalledWith("turn_on_shared_texting", expect.objectContaining({ p_studio_id: NEW, p_owner_user_id: LISTED, p_version: "shared_texting_agreement_v1" }));
  });
});

describe("the fictional shared number exists on synthetic Kappa only", () => {
  const without = { HONE_SMS_STUDIO_ALLOWLIST: LISTED };
  it.each(["", "false", "TRUE", "1"])("flag %j: a missing number stays missing", async (flag) => {
    vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", flag);
    expect(await resolveStudioSmsSender(admin(rule("on")).db, LISTED, without)).toEqual(NO_SENDER);
    expect(await resolveStudioSmsSender(admin(rule("on")).db, NEW, without)).toEqual(NO_SENDER);
  });
  it("on Kappa it fills a missing or blank number, never replaces a configured one, and the rule decides for a listed studio too", async () => {
    vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", "true");
    expect(await resolveStudioSmsSender(admin(rule("on")).db, NEW, without)).toEqual(counted(KAPPA_FROM));
    expect(await resolveStudioSmsSender(admin(rule("on")).db, NEW, { ...without, TWILIO_FROM_NUMBER: "" })).toEqual(counted(KAPPA_FROM));
    expect(await resolveStudioSmsSender(admin(rule("on")).db, NEW, ENV)).toEqual(counted(FROM));
    expect(await resolveStudioSmsSender(admin(rule("off")).db, NEW, without)).toEqual(NO_SENDER);
    expect(await resolveStudioSmsSender(admin(rule("off", false)).db, LISTED, without)).toEqual(NO_SENDER);
  });
});
