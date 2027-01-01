import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withNoProviderStop } from "@/tests/lib/sms/helpers/twilio-stop-read";
import type { SupabaseClient } from "@supabase/supabase-js";
import { permissionRpc } from "@/tests/lib/sms/helpers/permission-facts";
import { pagedSource } from "@/tests/lib/sms/helpers/postgrest-pages";
vi.unmock("@/lib/sms/studio-allowlist");
vi.unmock("@/lib/sms/studio-country");
vi.unmock("@/lib/sms/studio-pause");
const alerts = vi.hoisted(() => [] as unknown[]);
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: (a: unknown) => Promise.resolve(void alerts.push(a)) }));
import { SMS_STUDIO_ALLOWLIST_ENV } from "@/lib/sms/studio-allowlist";
import { sendWaitlistInvitationSms } from "@/lib/waitlist/delivery/sms";
import { sendWaitlistJoinAckSms } from "@/lib/waitlist/delivery/join-ack-sms";

const STUDIO = "a1111111-1111-4111-8111-111111111111";
const OTHER_STUDIO = "b2222222-2222-4222-8222-222222222222";
const ROW = "0b8f1c1e-6a52-4c0e-9f3e-2f6c3c1a7d10";
const SHARED_FROM = "+16045550100";
const OWN = { messaging_service_sid: `MG${"7".repeat(32)}`, phone_number: "+16045550111" };
const OTHER_OWN = { messaging_service_sid: `MG${"8".repeat(32)}`, phone_number: "+16045550122" };
type Read = { data: unknown; error: unknown };
const BROKEN: Read = { data: null, error: { code: "08006", message: "connection refused" } };
const ok = (data: unknown): Read => ({ data, error: null });
const rule = (state: string) => ok([{ state, by_itself: true }]);

let db: { own: Read | "throw"; pause: Read; rule: Read; country: Read };
let posts: URLSearchParams[];
let settled: Record<string, unknown>[];
const claimed = {
  result: "claimed", message_id: ROW, phone: "(604) 555-0199", sms_consent_at: "2026-09-01T00:00:00Z",
  sms_opted_out_at: null, mobile_verified_at: null, expires_at: "2026-10-09T17:00:00.000Z",
};
const nobody = pagedSource(() => []);
const admin = {
  from: (table: string) => {
    if (table === "clients") return nobody.query();
    if (table !== "studio_payment_jurisdictions") throw new Error(`unexpected table ${table}`);
    return { select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve(db.country) }) }) };
  },
  rpc: (fn: string, args: Record<string, unknown>) => {
    if (fn === "resolve_approved_studio_sms_sender") {
      if (db.own === "throw") throw new Error("down");
      return Promise.resolve(db.own);
    }
    if (fn === "studio_sms_pause_state") return Promise.resolve(db.pause);
    if (fn === "shared_texting_state") return Promise.resolve(db.rule);
    if (fn === "reserve_shared_texts" || fn === "shared_texting_limit_state") return Promise.resolve(ok([{ decision: "open", reached: [] }]));
    if (fn === "studio_sms_shared_fallback_refused") return Promise.resolve(ok(false));
    if (fn === "sms_legacy_stop_sender") return Promise.resolve(ok({ sender: null }));
    if (fn === "claim_waitlist_invitation_sms" || fn === "claim_waitlist_join_ack_sms") return Promise.resolve(ok([claimed]));
    if (fn === "waitlist_prospect_suppression_candidates") return nobody.query();
    if (fn === "settle_sms_message") return Promise.resolve(ok((settled.push(args), "settled")));
    return Promise.resolve(permissionRpc(fn, args) ?? { data: null, error: { message: `unexpected ${fn}` } });
  },
} as unknown as SupabaseClient;

const SENDERS = {
  "waitlist invitation": (sleep: () => Promise<void>) =>
    sendWaitlistInvitationSms({
      admin, studio: { id: STUDIO, name: "Maple", timezone: "America/Toronto" }, invitationId: "inv-1",
      invitationUrl: "https://hone.care/invitation/token", nowMs: Date.parse("2026-10-08T16:00:00.000Z"), sleep,
    }),
  "waitlist join acknowledgement": (sleep: () => Promise<void>) =>
    sendWaitlistJoinAckSms({ admin, studio: { id: STUDIO, name: "Maple" }, entryId: "entry-1", sleep }),
};

const ENV_KEYS = [
  SMS_STUDIO_ALLOWLIST_ENV, "HONE_SMS_SHARED_SENDER_COUNTRIES", "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN",
  "TWILIO_FROM_NUMBER", "TWILIO_MESSAGING_SERVICE_SID", "VERCEL_ENV",
];
const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
beforeEach(() => {
  for (const k of ENV_KEYS) delete process.env[k];
  process.env[SMS_STUDIO_ALLOWLIST_ENV] = STUDIO;
  process.env.TWILIO_ACCOUNT_SID = `AC${"1".repeat(32)}`;
  process.env.TWILIO_AUTH_TOKEN = "synthetic-token";
  process.env.TWILIO_FROM_NUMBER = SHARED_FROM;
  db = {
    own: ok([]),
    pause: ok({ paused: false }),
    rule: rule("off"),
    country: ok({ payment_country: "CA", payment_currency: "cad" }),
  };
  posts = [];
  settled = [];
  alerts.length = 0;
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.stubGlobal("fetch", withNoProviderStop((_url: string, init?: RequestInit) => {
    posts.push(new URLSearchParams(String(init?.body)));
    return Promise.resolve(
      posts.length === 1
        ? new Response(JSON.stringify({ code: 20429 }), { status: 429 })
        : new Response(JSON.stringify({ sid: `SM${"ab".repeat(16)}` }), { status: 201 }),
    );
  }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

const useOwnNumber = () => { db.own = ok([OWN]); };
const byTheRule = () => {
  process.env[SMS_STUDIO_ALLOWLIST_ENV] = OTHER_STUDIO;
  db.rule = rule("on");
};
const pauseIt = () => { db.pause = ok({ paused: true }); };
const shared = () => undefined;

describe.each(Object.entries(SENDERS))("%s: Twilio is busy on the first try, and the studio's permission changes before the second", (_name, send) => {
  it.each([
    ["the studio is paused", shared, pauseIt, "no_approved_sender"],
    ["the studio is taken off the allowlist", shared, () => { process.env[SMS_STUDIO_ALLOWLIST_ENV] = OTHER_STUDIO; }, "no_approved_sender"],
    ["Hone closes the shared number for Canada", byTheRule, () => { db.rule = rule("not_open"); }, "no_approved_sender"],
    ["the studio's plan ends", byTheRule, () => { db.rule = rule("no_plan"); }, "no_approved_sender"],
    ["the rule of the shared number cannot be read", byTheRule, () => { db.rule = BROKEN; }, "sender_read_failed"],
    ["the studio's own number loses its approval", useOwnNumber, () => { db.own = ok([]); process.env[SMS_STUDIO_ALLOWLIST_ENV] = OTHER_STUDIO; }, "no_approved_sender"],
    ["the studio's own number is approved in place of the shared one", shared, useOwnNumber, "no_approved_sender"],
    ["the studio moves from one own number to another", useOwnNumber, () => { db.own = ok([OTHER_OWN]); }, "no_approved_sender"],
    ["the same number moves to another messaging service", useOwnNumber, () => { db.own = ok([{ ...OWN, messaging_service_sid: OTHER_OWN.messaging_service_sid }]); }, "no_approved_sender"],
    ["the pause cannot be read", shared, () => { db.pause = BROKEN; }, "sender_read_failed"],
    ["the approved number cannot be read", useOwnNumber, () => { db.own = BROKEN; }, "sender_read_failed"],
    ["the database connection throws", useOwnNumber, () => { db.own = "throw"; }, "sender_read_failed"],
    ["the studio's country cannot be read", shared, () => { db.country = BROKEN; }, "sender_read_failed"],
  ] as const)("%s: no second try", async (_label, before, during, reason) => {
    before();
    expect(await send(async () => during())).toEqual({ state: "skipped", reason });
    expect(posts).toHaveLength(1);
    expect(settled).toEqual([expect.objectContaining({ p_message_id: ROW, p_outcome: "skipped", p_skip_reason: reason })]);
    expect(alerts).toEqual([]);
  });
  it.each([
    ["the shared number", shared, SHARED_FROM],
    ["the studio's own number", useOwnNumber, OWN.phone_number],
  ] as const)("nothing changes: the second try goes once, from %s", async (_label, before, from) => {
    before();
    expect(await send(async () => undefined)).toEqual({ state: "accepted" });
    expect(posts.map((p) => [p.get("From"), p.get("To")])).toEqual([[from, "+16045550199"], [from, "+16045550199"]]);
    expect(settled).toEqual([expect.objectContaining({ p_outcome: "accepted" })]);
  });
});
