import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LEGACY } from "@/tests/fixtures/twilio-accounts";
import type { SupabaseClient } from "@supabase/supabase-js";
vi.unmock("@/lib/sms/studio-allowlist");
vi.unmock("@/lib/sms/studio-country");
const alerts = vi.hoisted(() => [] as Array<{ event: string }>);
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: async (a: { event: string }) => { alerts.push(a); } }));
import { readSharedNumberRequest, readSharedNumberSetup } from "@/lib/sms/shared-number-setup";
import { resolveStudioSmsSender } from "@/lib/sms/studio-sender";

const LISTED = "11111111-1111-4111-8111-111111111111";
const UNLISTED = "33333333-3333-4333-8333-333333333333";
const FROM = "+16045550100";
const KAPPA_FROM = "+14165550100";
const AT = "2026-12-21T12:00:00+00:00";
const ENV = { TWILIO_FROM_NUMBER: FROM, HONE_SMS_STUDIO_ALLOWLIST: LISTED };
const shared = (senderE164: string) => ({ ok: true, source: "shared", account: LEGACY, messagingServiceSid: null, senderE164 });
const NO_SENDER = { ok: false, reason: "no_active_sender" };

type Answer = { data: unknown; error: unknown };
const absent = (hint: string | null = null): Answer => ({
  data: null,
  error: { code: "PGRST202", message: "Could not find the function public.studio_sms_shared_number_state(p_studio_id) in the schema cache", hint, details: null },
});
const row = (state: string, reason: string | null = null): Answer => ({ data: { state, request_id: "r-1", requested_at: AT, reason }, error: null });
const RECORDS: Array<[string, Answer]> = [
  ["not requested", { data: { state: "not_requested" }, error: null }],
  ["waiting", row("awaiting_approval")],
  ["declined", row("declined", "Not a match")],
  ["not applied", absent()],
  ["unreadable", { data: null, error: { code: "57014", message: "timeout" } }],
  ["unknown state", row("paused")],
  ["another signature", absent("Perhaps you meant to call the function public.studio_sms_shared_number_state(p_id)")],
];

function admin(request: Answer | Error, over: { country?: string | null; paused?: boolean; fallbackRefused?: boolean } = {}) {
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
      if (fn !== "studio_sms_shared_number_state") return { data: answers[fn], error: null };
      if (request instanceof Error) throw request;
      return request;
    },
    from: () => query,
  };
  return { db: client as unknown as SupabaseClient, calls };
}

beforeEach(() => { alerts.length = 0; vi.spyOn(console, "error").mockImplementation(() => {}); });
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("continuity: a listed studio texts exactly as before, whatever its request says", () => {
  it.each([...RECORDS, ["approved", row("approved")] as [string, Answer]])("record %s: same sender, and the record is never read", async (_name, answer) => {
    const { db, calls } = admin(answer);
    expect(await resolveStudioSmsSender(db, LISTED, ENV)).toEqual(shared(FROM));
    expect(calls).toEqual(["resolve_approved_studio_sms_sender", "studio_sms_pause_state", "studio_sms_shared_fallback_refused", "sms_legacy_stop_sender"]);
  });
  it("a listed studio's other refusals stand", async () => {
    expect(await resolveStudioSmsSender(admin(row("approved"), { paused: true }).db, LISTED, ENV)).toEqual(NO_SENDER);
    expect(await resolveStudioSmsSender(admin(row("approved"), { country: "US" }).db, LISTED, ENV)).toEqual(NO_SENDER);
  });
});

describe("an unlisted studio uses the shared number only once Hone approved it", () => {
  it("approved: the shared number, with an unset list too", async () => {
    expect(await resolveStudioSmsSender(admin(row("approved")).db, UNLISTED, ENV)).toEqual(shared(FROM));
    expect(await resolveStudioSmsSender(admin(row("approved")).db, UNLISTED, { TWILIO_FROM_NUMBER: FROM })).toEqual(shared(FROM));
  });
  it.each(RECORDS)("%s: no sender", async (_name, answer) => {
    expect(await resolveStudioSmsSender(admin(answer).db, UNLISTED, ENV)).toEqual(NO_SENDER);
  });
  it("a read that throws: no sender", async () => {
    expect(await resolveStudioSmsSender(admin(new Error("network")).db, UNLISTED, ENV)).toEqual(NO_SENDER);
  });
  it.each([
    ["US studio", { country: "US" }, ENV],
    ["no verified country", { country: null }, ENV],
    ["paused by Hone", { paused: true }, ENV],
    ["its own number already holds client replies", { fallbackRefused: true }, ENV],
    ["Canada not configured", {}, { ...ENV, HONE_SMS_SHARED_SENDER_COUNTRIES: "US" }],
    ["malformed country list", {}, { ...ENV, HONE_SMS_SHARED_SENDER_COUNTRIES: "Canada" }],
    ["no sending number", {}, { HONE_SMS_STUDIO_ALLOWLIST: LISTED }],
  ])("approved but %s: no sender", async (_name, over, env) => {
    expect((await resolveStudioSmsSender(admin(row("approved"), over).db, UNLISTED, env)).ok).toBe(false);
  });
  it("a malformed list refuses before the record is read", async () => {
    const { db, calls } = admin(row("approved"));
    expect(await resolveStudioSmsSender(db, UNLISTED, { ...ENV, HONE_SMS_STUDIO_ALLOWLIST: "nope" })).toEqual(NO_SENDER);
    expect(calls).not.toContain("studio_sms_shared_number_state");
  });
});

describe("what the screens read", () => {
  it.each<[string, Answer, unknown]>([
    ["not requested", RECORDS[0]![1], { kind: "not_requested" }],
    ["not applied", absent(), { kind: "not_available" }],
    ["waiting", row("awaiting_approval"), { kind: "awaiting_approval", requestedAt: AT }],
    ["declined", row("declined", "Not a match"), { kind: "declined", reason: "Not a match" }],
    ["declined, no reason", row("declined"), { kind: "declined", reason: null }],
    ["approved", row("approved"), { kind: "approved" }],
    ["error", RECORDS[4]![1], { kind: "unreadable" }],
    ["unknown state", row("paused"), { kind: "unreadable" }],
    ["empty answer", { data: null, error: null }, { kind: "unreadable" }],
  ])("%s", async (_name, answer, expected) => {
    expect(await readSharedNumberSetup(admin(answer).db, UNLISTED)).toEqual(expected);
  });
  it("carries the request id only for a real request", async () => {
    expect((await readSharedNumberRequest(admin(row("awaiting_approval")).db, UNLISTED)).requestId).toBe("r-1");
    expect((await readSharedNumberRequest(admin(absent()).db, UNLISTED)).requestId).toBeNull();
  });
});

describe("the fictional shared number exists on synthetic Kappa only", () => {
  const without = { HONE_SMS_STUDIO_ALLOWLIST: LISTED };
  it.each(["", "false", "TRUE", "1"])("flag %j: a missing number stays missing", async (flag) => {
    vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", flag);
    expect(await resolveStudioSmsSender(admin(row("approved")).db, LISTED, without)).toEqual(NO_SENDER);
    expect(await resolveStudioSmsSender(admin(row("approved")).db, UNLISTED, without)).toEqual(NO_SENDER);
  });
  it("on Kappa it fills a missing or blank number and never replaces a configured one", async () => {
    vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", "true");
    expect(await resolveStudioSmsSender(admin(row("approved")).db, UNLISTED, without)).toEqual(shared(KAPPA_FROM));
    expect(await resolveStudioSmsSender(admin(row("approved")).db, UNLISTED, { ...without, TWILIO_FROM_NUMBER: "" })).toEqual(shared(KAPPA_FROM));
    expect(await resolveStudioSmsSender(admin(row("approved")).db, UNLISTED, ENV)).toEqual(shared(FROM));
    expect(await resolveStudioSmsSender(admin(row("awaiting_approval")).db, UNLISTED, without)).toEqual(NO_SENDER);
  });
});
