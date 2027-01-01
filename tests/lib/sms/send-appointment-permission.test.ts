import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { sendBookingConfirmationSmsToClient } from "@/lib/sms/send-appointment";
import { withRowStampFacts } from "@/tests/lib/sms/helpers/permission-facts";
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: () => Promise.resolve() }));
vi.mock("@/lib/sms/phone-suppression-lookup", () => ({ lookupPhoneWideSuppression: async () => ({ ok: true, suppressed: false }) }));
const SENDER = "+15550001111";
const SID = `SM${"0f".repeat(16)}`;
type Facts = { purposes: string[]; withdrawn?: boolean; unworded_consent: boolean; stamp_explained?: boolean; keywords: Array<Record<string, string | null>> };
const providerStops: Array<Record<string, unknown>> = [];
function admin(facts: Facts | "error", senderRows: unknown[] | "error" = [{ messaging_service_sid: `MG${"7".repeat(32)}`, phone_number: SENDER }], versions: unknown[] = []) {
  const rpcs: string[] = [];
  const client = {
    rpc(fn: string, args?: Record<string, unknown>) {
      if (fn === "resolve_approved_studio_sms_sender") {
        return Promise.resolve(senderRows === "error" ? { data: null, error: { code: "08006" } } : { data: senderRows, error: null });
      }
      if (fn === "studio_sms_pause_state") return Promise.resolve({ data: { paused: false }, error: null });
      rpcs.push(fn);
      if (fn === "record_sms_provider_stop") {
        providerStops.push(args ?? {});
        return Promise.resolve({ data: "recorded", error: null });
      }
      if (fn === "sms_client_consent_version") {
        expect(args).toEqual({ p_studio_id: "s", p_appointment_id: "a", p_phone: "+16475550123", p_purpose: "appointment_confirmations" });
        return Promise.resolve({ data: versions.length ? versions.shift() : "appointment_sms_consent_v2", error: null });
      }
      if (fn === "sms_send_permission_facts") {
        if (facts === "error") return Promise.resolve({ data: null, error: { code: "08006" } });
        return Promise.resolve({ data: { phone: "+16475550123", ...facts, keywords: withRowStampFacts(facts.keywords as never[], args?.p_row_stop_at) }, error: null });
      }
      void args;
      if (fn === "shared_texting_state") return Promise.resolve({ data: [{ state: "off", by_itself: true }], error: null });
      return Promise.resolve({ data: fn !== "sms_destination_blocked", error: null });
    },
  } as unknown as SupabaseClient;
  return { client, rpcs };
}
const input = (client: SupabaseClient, clientRow: Record<string, unknown> = {}) => ({
  admin: client,
  appointmentId: "a",
  startsAt: new Date("2026-10-08T15:00:00Z"),
  timezone: "America/Toronto",
  studio: { id: "s", name: "Studio", send_confirmation_sms: true, send_24h_sms_reminders: true, send_2h_sms_reminders: true },
  client: { phone: "+16475550123", sms_consent_at: "2026-10-01T00:00:00Z", sms_opted_out_at: null, ...clientRow },
  intakeUrl: null,
  manageUrl: null,
});
const BOTH = ["appointment_confirmations", "appointment_reminders"];
let fetchMock: ReturnType<typeof vi.fn>;
const ENV_KEYS = ["VERCEL_ENV", "SMS_PHONE_HASH_KEYS", "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM_NUMBER", "TWILIO_MESSAGING_SERVICE_SID"] as const;
const saved: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
beforeEach(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  process.env.VERCEL_ENV = "production";
  process.env.SMS_PHONE_HASH_KEYS = JSON.stringify({ k1: Buffer.alloc(32, 0x5a).toString("base64") });
  process.env.TWILIO_ACCOUNT_SID = `AC${"1".repeat(32)}`;
  process.env.TWILIO_AUTH_TOKEN = "token";
  process.env.TWILIO_FROM_NUMBER = SENDER;
  delete process.env.TWILIO_MESSAGING_SERVICE_SID;
  providerStops.length = 0;
  fetchMock = vi.fn(() => Promise.resolve(new Response(JSON.stringify({ sid: SID }), { status: 201 })));
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});
describe("the booking confirmation asks the send-time verdict before any claim", () => {
  it("control: a worded consent and no STOP sends", async () => {
    const { client, rpcs } = admin({ purposes: BOTH, unworded_consent: false, keywords: [] });
    expect(await sendBookingConfirmationSmsToClient(input(client))).toEqual({ ok: true, messageSid: SID });
    expect(rpcs.slice(0, 4)).toEqual(["sms_send_permission_facts", "sms_client_consent_version", "sms_destination_blocked", "claim_sms_send"]);
    expect(rpcs.filter((fn) => fn === "sms_client_consent_version")).toHaveLength(3);
  });
  it.each([
    ["missing current proof", "", "needs_fresh_consent"],
    ["legacy stamp", "legacy_client_row_v1", "permission_read_failed"],
    ["unreadable", null, "permission_read_failed"],
    ["malformed", 23, "permission_read_failed"],
  ] as const)("a valid agreement for a different client cannot authorize this appointment (%s)", async (_, version, reason) => {
    const { client, rpcs } = admin({ purposes: BOTH, unworded_consent: false, keywords: [] }, undefined, [version]);
    expect(await sendBookingConfirmationSmsToClient(input(client))).toMatchObject({ ok: false, skipped: true, reason });
    expect(rpcs).not.toContain("claim_sms_send");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a practitioner withdrawal during the claim stops the final send with no provider call", async () => {
    const facts = { purposes: BOTH, unworded_consent: false, keywords: [], withdrawn: false };
    const { client, rpcs } = admin(facts);
    const original = client.rpc.bind(client);
    const rpc = (name: string, args: Record<string, unknown> = {}) => {
      if (name === "claim_sms_send") facts.withdrawn = true;
      return original(name, args);
    };
    const result = await sendBookingConfirmationSmsToClient(input({ rpc } as unknown as SupabaseClient));
    expect(result).toMatchObject({ ok: false, skipped: true, reason: "stopped" });
    expect(rpcs).toContain("claim_sms_send");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("withholds even after routing if the appointment loses its own consent before dispatch", async () => {
    const { client, rpcs } = admin({ purposes: BOTH, unworded_consent: false, keywords: [] }, undefined,
      ["appointment_sms_consent_v4", "appointment_sms_consent_v4", ""]);
    expect((await sendBookingConfirmationSmsToClient(input(client))).ok).toBe(false);
    expect(rpcs).toContain("claim_sms_send");
    expect(rpcs.filter((fn) => fn === "sms_client_consent_version")).toHaveLength(3);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rechecks the appointment after the claim and withholds after a change of phone", async () => {
    const { client, rpcs } = admin({ purposes: BOTH, unworded_consent: false, keywords: [] }, undefined, ["v2", ""]);
    expect((await sendBookingConfirmationSmsToClient(input(client))).ok).toBe(false);
    expect(rpcs).toContain("claim_sms_send");
    expect(rpcs.filter((fn) => fn === "sms_client_consent_version")).toHaveLength(2);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("a STOP on this sender: skipped 'stopped', no claim, no request", async () => {
    const { client, rpcs } = admin({
      purposes: BOTH,
      unworded_consent: false,
      keywords: [{ sender: SENDER, last_stop_at: "2026-10-02T00:00:00Z", last_start_at: null }],
    });
    expect(await sendBookingConfirmationSmsToClient(input(client))).toEqual({ ok: false, skipped: true, reason: "stopped" });
    expect(rpcs).toEqual(["sms_send_permission_facts"]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("reminders-only consent: a confirmation is 'no_consent_for_purpose'", async () => {
    const { client } = admin({ purposes: ["appointment_reminders"], unworded_consent: false, keywords: [] });
    expect(await sendBookingConfirmationSmsToClient(input(client))).toEqual({ ok: false, skipped: true, reason: "no_consent_for_purpose" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("an old row-only consent: 'needs_fresh_consent'", async () => {
    const { client } = admin({ purposes: [], unworded_consent: true, keywords: [] });
    expect(await sendBookingConfirmationSmsToClient(input(client))).toEqual({ ok: false, skipped: true, reason: "needs_fresh_consent" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("an unreadable answer fails closed", async () => {
    const { client } = admin("error");
    expect(await sendBookingConfirmationSmsToClient(input(client))).toEqual({ ok: false, skipped: true, reason: "permission_read_failed" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("a Twilio-STOP row stamp lifted by START on this sender sends; a practitioner's withdrawal never does", async () => {
    const lifted = { purposes: BOTH, unworded_consent: false, keywords: [{ sender: SENDER, last_stop_at: "2026-10-02T00:00:00Z", last_start_at: "2026-10-03T00:00:00Z" }] };
    const stamp = { sms_opted_out_at: "2026-10-02T00:00:00Z" };
    expect(await sendBookingConfirmationSmsToClient(input(admin(lifted).client, { ...stamp, sms_opt_out_source: "twilio_stop" }))).toEqual({
      ok: true,
      messageSid: SID,
    });
    expect(await sendBookingConfirmationSmsToClient(input(admin(lifted).client, { ...stamp, sms_opt_out_source: "practitioner" }))).toEqual({
      ok: false,
      skipped: true,
      reason: "client_opted_out",
    });
  });
  it("a row-only Twilio-STOP stamp blocks the confirmation (deploy window); a stamp beside a ledger STOP is lifted by a later START", async () => {
    const stamp = { sms_opted_out_at: "2026-10-02T00:00:00Z", sms_opt_out_source: "twilio_stop" };
    const none = admin({ purposes: BOTH, unworded_consent: false, keywords: [] });
    expect(await sendBookingConfirmationSmsToClient(input(none.client, stamp))).toEqual({ ok: false, skipped: true, reason: "stopped" });
    expect(none.rpcs).toEqual(["sms_send_permission_facts"]);
    const later = admin({ purposes: BOTH, unworded_consent: false, keywords: [{ sender: SENDER, last_stop_at: "2026-10-02T00:00:00Z", last_start_at: "2026-10-03T00:00:00Z" }] });
    expect(await sendBookingConfirmationSmsToClient(input(later.client, stamp))).toEqual({ ok: true, messageSid: SID });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("Twilio 21610 (unsubscribed recipient) is recorded as a STOP on the sender we sent from; other refusals record nothing", async () => {
    const { client } = admin({ purposes: BOTH, unworded_consent: false, keywords: [] });
    fetchMock.mockImplementationOnce(() =>
      Promise.resolve(new Response(JSON.stringify({ code: 21610, message: "unsubscribed" }), { status: 400 })),
    );
    const r = await sendBookingConfirmationSmsToClient(input(client));
    expect(r.ok).toBe(false);
    expect(providerStops).toEqual([expect.objectContaining({ p_sender: SENDER, p_phone: "+16475550123", p_active_key_id: "k1" })]);
    providerStops.length = 0;
    const other = admin({ purposes: BOTH, unworded_consent: false, keywords: [] });
    fetchMock.mockImplementationOnce(() =>
      Promise.resolve(new Response(JSON.stringify({ code: 21211, message: "invalid number" }), { status: 400 })),
    );
    await sendBookingConfirmationSmsToClient(input(other.client));
    expect(providerStops).toEqual([]);
  });
  it("public booking. STOP then START on the same sender; the confirmation SMS is allowed only when the source is passed", async () => {
    const facts = { purposes: BOTH, unworded_consent: false, keywords: [{ sender: SENDER, last_stop_at: "2026-10-02T00:00:00Z", last_start_at: "2026-10-03T00:00:00Z" }] };
    const stamp = { sms_opted_out_at: "2026-10-02T00:00:00Z" };
    expect(await sendBookingConfirmationSmsToClient(input(admin(facts).client, { ...stamp, sms_opt_out_source: "twilio_stop" }))).toEqual({ ok: true, messageSid: SID });
    expect(await sendBookingConfirmationSmsToClient(input(admin(facts).client, stamp))).toEqual({ ok: false, skipped: true, reason: "client_opted_out" });
    const action = readFileSync("app/book/[slug]/actions.ts", "utf8");
    expect(action).toMatch(/sms_consent_at, sms_opted_out_at, sms_opt_out_source`\)\s*\.eq\("studio_id", studio\.id\)/);
    expect(action).toContain("sms_opt_out_source: clientSmsOptOutSource,");
  });
  it("no approved sender and not on a SET allowlist: skipped 'no_approved_sender', no permission read, no claim, no request, no fallback to Hone's number", async () => {
    vi.stubEnv("HONE_SMS_STUDIO_ALLOWLIST", "33333333-3333-4333-8333-333333333333");
    const { client, rpcs } = admin({ purposes: BOTH, unworded_consent: false, keywords: [] }, []);
    expect(await sendBookingConfirmationSmsToClient(input(client))).toEqual({ ok: false, skipped: true, reason: "no_approved_sender" });
    // Constraint: the one read asks the rule of the shared number.
    expect(rpcs).toEqual(["shared_texting_state"]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("an unreadable or ambiguous sender is its own skip reason, and sends nothing", async () => {
    const one = admin({ purposes: BOTH, unworded_consent: false, keywords: [] }, "error");
    expect(await sendBookingConfirmationSmsToClient(input(one.client))).toEqual({ ok: false, skipped: true, reason: "sender_read_failed" });
    const two = admin({ purposes: BOTH, unworded_consent: false, keywords: [] }, [
      { messaging_service_sid: `MG${"7".repeat(32)}`, phone_number: SENDER },
      { messaging_service_sid: `MG${"8".repeat(32)}`, phone_number: "+15550002222" },
    ]);
    expect(await sendBookingConfirmationSmsToClient(input(two.client))).toEqual({ ok: false, skipped: true, reason: "sender_read_failed" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("the text goes through the studio's own Messaging Service and leaves from the studio's approved number, not the environment's", async () => {
    process.env.TWILIO_MESSAGING_SERVICE_SID = `MG${"9".repeat(32)}`;
    const { client } = admin({ purposes: BOTH, unworded_consent: false, keywords: [] });
    expect(await sendBookingConfirmationSmsToClient(input(client))).toEqual({ ok: true, messageSid: SID });
    const form = new URLSearchParams(String(fetchMock.mock.calls[0]![1]!.body));
    expect(form.get("MessagingServiceSid")).toBe(`MG${"7".repeat(32)}`);
    expect(form.get("From")).toBe(SENDER);
  });
  it("owner decision, 11 Dec: a STOP on ANOTHER studio's number does not block this studio's number; this number's own STOP does until a START here; an unknown-sender STOP blocks whatever START", async () => {
    const other = { sender: "+15550009999", last_stop_at: "2026-10-02T00:00:00Z", last_start_at: null };
    const stamp = { sms_opted_out_at: "2026-10-02T00:00:01Z", sms_opt_out_source: "twilio_stop" };
    const elsewhere = admin({ purposes: BOTH, unworded_consent: false, stamp_explained: true, keywords: [other] });
    expect(await sendBookingConfirmationSmsToClient(input(elsewhere.client, stamp))).toEqual({ ok: true, messageSid: SID });
    const own = { ...other, sender: SENDER };
    const stopped = admin({ purposes: BOTH, unworded_consent: false, stamp_explained: true, keywords: [own] });
    expect(await sendBookingConfirmationSmsToClient(input(stopped.client, stamp))).toEqual({ ok: false, skipped: true, reason: "stopped" });
    const startedHere = { ...own, last_start_at: "2026-10-03T00:00:00Z" };
    const { client } = admin({ purposes: BOTH, unworded_consent: false, stamp_explained: true, keywords: [startedHere] });
    expect(await sendBookingConfirmationSmsToClient(input(client, stamp))).toEqual({ ok: true, messageSid: SID });
    const blocked = admin({ purposes: BOTH, unworded_consent: false, stamp_explained: true, keywords: [{ ...other, sender: null as unknown as string }] });
    expect(await sendBookingConfirmationSmsToClient(input(blocked.client, stamp))).toEqual({ ok: false, skipped: true, reason: "stopped" });
  });
  it("a row stamp the ledger does not explain stands, even beside an unrelated STOP on another number (the deploy window)", async () => {
    const other = { sender: "+15550009999", last_stop_at: "2026-10-02T00:00:00Z", last_start_at: null };
    const stamp = { sms_opted_out_at: "2026-10-02T00:00:01Z", sms_opt_out_source: "twilio_stop" };
    const { client } = admin({ purposes: BOTH, unworded_consent: false, stamp_explained: false, keywords: [other] });
    expect(await sendBookingConfirmationSmsToClient(input(client, stamp))).toEqual({ ok: false, skipped: true, reason: "stopped" });
  });
});

describe("the booking confirmation is immediate when consent permits: quiet hours do not hold it (owner, 13 Dec)", () => {
  for (const at of ["2026-10-09T03:00:00.000Z", "2026-10-08T10:30:00.000Z"]) {
    it(`sends at ${at} (night in Toronto and Vancouver)`, async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(at));
      try {
        const { client } = admin({ purposes: BOTH, unworded_consent: false, keywords: [] });
        expect(await sendBookingConfirmationSmsToClient(input(client))).toEqual({ ok: true, messageSid: SID });
        expect(fetchMock).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });
  }
});
