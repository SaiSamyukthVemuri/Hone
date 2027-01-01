import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { claimRowV2 } from "../../fixtures/reminder-claim-v2";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  LEDGER_RUN_BUDGET_MS,
  LEDGER_STEP_BOUND_MS,
  createLedgerBudget,
  claimSmsSend,
  recordSmsResult,
  logSmsFailure,
  sendBookingConfirmationSmsToClient,
  send24hReminderSmsToClient,
  send2hReminderSmsToClient,
  type SendReminderInput,
} from "@/lib/sms/send-appointment";
import { permissionRpc } from "@/tests/lib/sms/helpers/permission-facts";
vi.mock("@/lib/sms/phone-suppression-lookup", () => ({ lookupPhoneWideSuppression: async () => ({ ok: true, suppressed: false }) }));
const alerts: Array<Record<string, unknown>> = [];
vi.mock("@/lib/ops/alerts", () => ({
  recordOpsAlert: (input: Record<string, unknown>) => {
    alerts.push(input);
    return Promise.resolve();
  },
}));
const LEDGER_ROW = "0b8f1c1e-6a52-4c0e-9f3e-2f6c3c1a7d10";
const SID = `SM${"3c".repeat(16)}`;
const START = "2026-10-09T17:00:00.000Z";
const WINDOW = { startIso: "2026-10-09T16:00:00.000Z", endIso: "2026-10-09T18:00:00.000Z" };
type ClaimAnswer = { result: string; starts_at?: string | null } | "error";
const h: {
  claim: ClaimAnswer;
  begin: { data: unknown; error: unknown } | "hang" | { afterMs: number }
    | { opened: () => void; result: Promise<{ data: string; error: null }> };
  settle: "ok" | "hang";
  attemptNumber: unknown;
  sentAt: string | null;
  laterClaim: string | null;
  recordError: boolean;
  current: boolean | "error";
  handoff: boolean | "error";
  readMode: "row" | "error" | "hang";
  attemptReads: Array<{ columns: string; filters: Array<[string, string]>; signal?: AbortSignal; rpcsBefore: string[] }>;
  rpcs: Array<{ fn: string; args: Record<string, unknown> }>;
} = {
  claim: { result: "claimed", starts_at: START },
  begin: { data: LEDGER_ROW, error: null },
  settle: "ok",
  attemptNumber: 1, sentAt: null, laterClaim: null, recordError: false, current: true, handoff: true, readMode: "row", attemptReads: [],
  rpcs: [],
};
let afterLedger: "stop" | "unavailable" | "paused" | "pause_unreadable" | null = null;
let beforeClaim: "permission" | "sender" | null = null;
function admin(): SupabaseClient {
  return {
    rpc(fn: string, args: Record<string, unknown>) {
      const ledgerBegun = h.rpcs.some(c => c.fn === "begin_appointment_sms_message");
      if (fn === "studio_sms_pause_state" && ledgerBegun && afterLedger === "paused") return Promise.resolve({ data: { paused: true }, error: null });
      if (fn === "studio_sms_pause_state" && ledgerBegun && afterLedger === "pause_unreadable") return Promise.resolve({ data: null, error: { message: "synthetic outage" } });
      if (fn === "sms_send_permission_facts" && args.p_studio_id && ledgerBegun && (afterLedger === "stop" || afterLedger === "unavailable")) {
        if (afterLedger === "unavailable") return Promise.resolve({ data: null, error: { message: "synthetic outage" } });
        return Promise.resolve({ data: {
          phone: args.p_phone, purposes: ["appointment_confirmations", "appointment_reminders"], unworded_consent: false,
          keywords: [{ sender: "+16475550111", last_stop_at: "2026-12-11T00:00:00Z", last_start_at: null }],
        }, error: null });
      }
      if ((beforeClaim === "permission" && fn === "sms_send_permission_facts") || (beforeClaim === "sender" && fn === "resolve_approved_studio_sms_sender")) {
        return Promise.resolve({ data: null, error: { message: "SYNTHETIC_PRIVATE outage" } });
      }
      const permission = permissionRpc(fn, args);
      if (permission) return Promise.resolve(permission) as never;
      h.rpcs.push({ fn, args });
      if (fn === "appointment_reminder_claim_is_current") {
        return Promise.resolve(h.current === "error" ? { data: null, error: { message: "lost" } } : { data: h.current, error: null });
      }
      if (fn === "begin_appointment_reminder_handoff") {
        return Promise.resolve(h.handoff === "error" ? { data: null, error: { message: "lost" } } : { data: h.handoff, error: null });
      }
      if (fn === "claim_appointment_reminder_v2") {
        return Promise.resolve(
          h.claim === "error"
            ? { data: null, error: { message: "boom" } }
            : { data: [claimRowV2(h.claim)], error: null },
        );
      }
      if (fn === "record_appointment_reminder_v2" && !h.recordError) return Promise.resolve({ data: "recorded", error: null });
      if ((fn === "record_appointment_reminder_v2" || fn === "record_sms_result") && h.recordError) return Promise.resolve({ data: null, error: { message: "synthetic record failure" } });
      if (fn === "claim_sms_send") return Promise.resolve({ data: true, error: null });
      if (fn === "begin_appointment_sms_message") {
        const begin = h.begin;
        if (begin === "hang") return new Promise(() => undefined);
        if ("opened" in begin) { begin.opened(); return begin.result; }
        if ("afterMs" in begin) {
          return new Promise((r) => setTimeout(() => r({ data: LEDGER_ROW, error: null }), begin.afterMs));
        }
        return Promise.resolve(begin);
      }
      if (fn === "settle_sms_message") {
        return h.settle === "hang"
          ? new Promise(() => undefined)
          : Promise.resolve({ data: "settled", error: null });
      }
      return Promise.resolve({ data: null, error: null });
    },
    from(table: string) {
      if (table !== "appointments") throw new Error("unexpected observer table");
      return { select(columns: string) {
        const match = columns.match(/^(sms_reminder_(?:24h|2h))_send_attempts, \1_sent_at, \1_claimed_at$/);
        if (!match) throw new Error("appointment timing/status must remain inside the atomic claim");
        const read = { columns, filters: [] as Array<[string, string]>, signal: undefined as AbortSignal | undefined, rpcsBefore: h.rpcs.map(call => call.fn) };
        h.attemptReads.push(read);
        const query = {
          eq: (column: string, value: string) => { read.filters.push([column, value]); return query; },
          abortSignal: (signal: AbortSignal) => { read.signal = signal; return query; },
          maybeSingle: async () => {
            if (h.readMode === "hang") return new Promise<never>(() => undefined);
            return { data: h.readMode === "error" ? null : {
              [`${match[1]}_send_attempts`]: h.attemptNumber,
              [`${match[1]}_sent_at`]: h.sentAt,
              [`${match[1]}_claimed_at`]: h.laterClaim,
            }, error: h.readMode === "error" ? { message: "SYNTHETIC_PRIVATE observer read" } : null };
          },
        };
        return query;
      } };
    },
  } as unknown as SupabaseClient;
}
const manageFor: Date[] = [];
function input(over: Partial<SendReminderInput> = {}): SendReminderInput {
  return {
    admin: admin(),
    appointmentId: "appt-1",
    clientId: "client-1",
    window: WINDOW,
    timezone: "America/Vancouver",
    studio: {
      id: "studio-1",
      name: "Willow",
      send_confirmation_sms: false,
      send_24h_sms_reminders: true,
      send_2h_sms_reminders: true,
    },
    client: { phone: "604-555-0199", sms_consent_at: "2026-09-01T00:00:00Z", sms_opted_out_at: null },
    manageUrlFor: (d) => {
      manageFor.push(d);
      return `https://hone.care/manage/token-${d.toISOString()}`;
    },
    intakeUrl: null,
    ...over,
  };
}
const ENV_KEYS = [
  "VERCEL_ENV",
  "TWILIO_ACCOUNT_SID",
  "TWILIO_AUTH_TOKEN",
  "TWILIO_FROM_NUMBER",
  "TWILIO_WEBHOOK_BASE_URL",
] as const;
const saved: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
let fetchMock: ReturnType<typeof vi.fn>;
const twilioAnswer = (status: number, body: unknown) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));
beforeEach(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  delete process.env.VERCEL_ENV;
  process.env.TWILIO_ACCOUNT_SID = `AC${"1".repeat(32)}`;
  process.env.TWILIO_AUTH_TOKEN = "token";
  process.env.TWILIO_FROM_NUMBER = "+16475550111";
  process.env.TWILIO_WEBHOOK_BASE_URL = "https://hone.care";
  h.claim = { result: "claimed", starts_at: START };
  h.begin = { data: LEDGER_ROW, error: null };
  h.settle = "ok";
  afterLedger = null; beforeClaim = null;
  h.rpcs = []; h.attemptNumber = 1; h.sentAt = null; h.laterClaim = null; h.recordError = false; h.current = true; h.handoff = true; h.readMode = "row"; h.attemptReads = [];
  alerts.length = 0;
  manageFor.length = 0;
  fetchMock = vi.fn(() => twilioAnswer(201, { sid: SID }));
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});
const calls = (fn: string) => h.rpcs.filter((c) => c.fn === fn);
// SMS-03: reminders record through record_appointment_reminder_v2; booking confirmations still use record_sms_result.
const recorded = () => h.rpcs.filter((c) => c.fn === "record_appointment_reminder_v2" || c.fn === "record_sms_result").map((c) => c.args.p_success);
const settled = () => calls("settle_sms_message").map((c) => c.args);
const sentForm = () => new URLSearchParams(String(fetchMock.mock.calls[0]![1]!.body));
const flush = () => new Promise((r) => setTimeout(r, 0));
describe("a reminder that sends", () => {
  it("claims, sends once in the studio's timezone, records it sent, and ledgers it", async () => {
    const r = await send24hReminderSmsToClient(input());
    expect(r).toEqual({ ok: true, messageSid: SID, intakeLinkIncluded: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = sentForm().get("Body")!;
    expect(body).toContain("Willow");
    expect(body).toContain("10:00");
    expect(body).not.toMatch(/\b5:00\b/);
    expect(sentForm().get("To")).toBe("+16045550199");
    expect(recorded()).toEqual([true]);
    expect(calls("begin_appointment_sms_message")[0]?.args).toMatchObject({
      p_studio_id: "studio-1",
      p_appointment_id: "appt-1",
      p_purpose: "appointment_reminder_24h",
    });
    expect(sentForm().get("StatusCallback")).toBe(
      `https://hone.care/api/twilio/message-status?m=${LEDGER_ROW}`,
    );
    expect(settled()).toEqual([
      expect.objectContaining({ p_outcome: "accepted", p_provider_message_sid: SID }),
    ]);
  });
  it("the 2h reminder carries its own purpose", async () => {
    await send2hReminderSmsToClient(input());
    expect(calls("begin_appointment_sms_message")[0]?.args.p_purpose).toBe("appointment_reminder_2h");
  });
  it("a ledger that cannot be written never stops the reminder", async () => {
    h.begin = { data: null, error: { message: "function does not exist" } };
    expect((await send24hReminderSmsToClient(input())).ok).toBe(true);
    expect(sentForm().has("StatusCallback")).toBe(false);
    expect(settled()).toEqual([]);
    expect(recorded()).toEqual([true]);
  });
});
describe("duplicates", () => {
  it("a slot another run holds (or already sent) is skipped with no provider call", async () => {
    h.claim = { result: "not_claimed", starts_at: START };
    expect(await send24hReminderSmsToClient(input())).toEqual({
      ok: false,
      skipped: true,
      reason: "not_claimed",
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(recorded()).toEqual([]);
  });
  it("an AMBIGUOUS answer is recorded as sent: never retried automatically", async () => {
    fetchMock.mockImplementationOnce(() =>
      Promise.reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
    );
    const r = await send24hReminderSmsToClient(input());
    expect(r).toEqual({
      ok: false,
      possiblySent: true,
      error: "twilio_timeout",
      retryable: false,
      intakeLinkIncluded: false,
    });
    expect(recorded(), "a possibly-sent reminder must not be re-sent").toEqual([true]);
    expect(settled()).toEqual([expect.objectContaining({ p_outcome: "unknown" })]);
    await flush();
    expect(alerts).toHaveLength(1);
    expect(JSON.stringify(alerts[0])).toContain("outcome_unknown");
  });
});
describe("missing consent, opt-out and the studio switch: no claim at all", () => {
  for (const [label, over, reason] of [
    ["no consent", { client: { phone: "604-555-0199", sms_consent_at: null, sms_opted_out_at: null } }, "client_no_consent"],
    ["opted out", { client: { phone: "604-555-0199", sms_consent_at: "2026-09-01T00:00:00Z", sms_opted_out_at: "2026-09-02T00:00:00Z" } }, "client_opted_out"],
    ["no usable phone", { client: { phone: "12", sms_consent_at: "2026-09-01T00:00:00Z", sms_opted_out_at: null } }, "invalid_phone"],
  ] as const) {
    it(`${label} -> skipped (${reason})`, async () => {
      expect(await send24hReminderSmsToClient(input(over as Partial<SendReminderInput>))).toEqual({
        ok: false,
        skipped: true,
        reason,
      });
      expect(h.rpcs).toEqual([]);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  }
  it("the studio's 24h SMS switch off -> skipped", async () => {
    const i = input();
    i.studio = { ...i.studio, send_24h_sms_reminders: false };
    expect(await send24hReminderSmsToClient(i)).toMatchObject({ skipped: true, reason: "studio_toggle_off" });
    expect(h.rpcs).toEqual([]);
  });
  it("a preview deployment -> skipped before the claim", async () => {
    process.env.VERCEL_ENV = "preview";
    expect(await send24hReminderSmsToClient(input())).toMatchObject({
      skipped: true,
      reason: "non_production_deployment",
    });
    expect(h.rpcs).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
describe("cancellation and moves before the send", () => {
  it("the claim receives this cron window and the reminder type", async () => {
    await send24hReminderSmsToClient(input());
    expect(calls("claim_appointment_reminder_v2")[0]?.args).toEqual({
      p_appointment_id: "appt-1",
      p_channel: "sms",
      p_kind: "reminder_24h",
      p_window_start: WINDOW.startIso,
      p_window_end: WINDOW.endIso,
    });
  });
  it("cancelled: refused by the claim, nothing sent, nothing recorded (no attempt spent)", async () => {
    h.claim = { result: "not_confirmed", starts_at: START };
    expect(await send24hReminderSmsToClient(input())).toEqual({
      ok: false,
      skipped: true,
      reason: "not_confirmed",
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(recorded()).toEqual([]);
  });
  it("moved OUT of this window: refused by the claim, nothing sent, nothing recorded", async () => {
    h.claim = { result: "outside_window", starts_at: "2026-10-12T17:00:00.000Z" };
    expect(await send24hReminderSmsToClient(input())).toMatchObject({ skipped: true, reason: "outside_window" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(recorded()).toEqual([]);
  });
  it("moved WITHIN the window: the message names the start the claim returned, and so does its manage link", async () => {
    h.claim = { result: "claimed", starts_at: "2026-10-09T17:30:00.000Z" };
    await send24hReminderSmsToClient(input());
    expect(sentForm().get("Body")).toContain("10:30");
    expect(manageFor.map((d) => d.toISOString())).toEqual(["2026-10-09T17:30:00.000Z"]);
    expect(recorded()).toEqual([true]);
  });
  it("an unreachable claim spends NOTHING: no send, no record, retried on a later fire", async () => {
    h.claim = "error";
    expect(await send24hReminderSmsToClient(input())).toEqual({
      ok: false,
      skipped: true,
      reason: "reminder_claim_unavailable",
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(recorded(), "nothing was claimed, so nothing is released").toEqual([]);
    expect(
      vi.mocked(console.error).mock.calls.some((c) => String(c[0]).includes("reminder_claim_unavailable")),
      "the unreachable claim is still logged for the operator",
    ).toBe(true);
    await flush();
    expect(alerts, "a retryable miss raises no alert").toEqual([]);
  });
  it("appointment timing/status is never read outside the atomic claim", async () => {
    expect((await send24hReminderSmsToClient(input())).ok).toBe(true);
  });
});
describe("provider failure", () => {
  it("a refusal is recorded unsent (the next fire may retry within the budget) and ledgered with its code", async () => {
    fetchMock.mockImplementationOnce(() => twilioAnswer(400, { code: 21211 }));
    expect(await send24hReminderSmsToClient(input())).toEqual({
      ok: false,
      error: "twilio_http_400",
      retryable: false,
    });
    expect(recorded()).toEqual([false]);
    expect(settled()).toEqual([
      expect.objectContaining({ p_outcome: "refused", p_provider_error_code: 21211 }),
    ]);
  });
  it("a connection that never opened is a definite non-send and may be retried", async () => {
    fetchMock.mockImplementationOnce(() =>
      Promise.reject(Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } })),
    );
    expect(await send24hReminderSmsToClient(input())).toEqual({
      ok: false,
      error: "twilio_unreachable",
      retryable: true,
    });
    expect(recorded()).toEqual([false]);
    expect(settled()).toEqual([expect.objectContaining({ p_outcome: "refused" })]);
  });
});
describe("the slot is recorded before the ledger is settled", () => {
  it("in order: claim, ledger row, provider, slot record, ledger settle", async () => {
    await send24hReminderSmsToClient(input());
    expect(h.rpcs.map((c) => c.fn)).toEqual([
      "sms_destination_blocked",
      "claim_appointment_reminder_v2",
      "begin_appointment_sms_message",
      "note_sms_send_destination",
      "appointment_reminder_claim_is_current",
      "sms_destination_blocked",
      "begin_appointment_reminder_handoff",
      "record_appointment_reminder_v2",
      "settle_sms_message",
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  for (const [label, answer, outcome] of [
    ["an accepted", () => twilioAnswer(201, { sid: SID }), "accepted"],
    [
      "an AMBIGUOUS",
      () => Promise.reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
      "unknown",
    ],
  ] as const) {
    it(`a settle that never answers cannot leave ${label} reminder unrecorded`, async () => {
      h.settle = "hang";
      fetchMock.mockImplementationOnce(answer);
      void send24hReminderSmsToClient(input());
      await vi.waitFor(() => expect(settled()).toHaveLength(1));
      expect(recorded(), "stamped sent before the settle was even started").toEqual([true]);
      expect(settled()[0]).toMatchObject({ p_outcome: outcome });
      expect(calls("record_appointment_reminder_v2")[0].args).toMatchObject({
        p_handoff: true, p_uncertain: outcome === "unknown", p_success: true,
      });
    });
  }
  it("a refusal is released before the settle as well, so it stays retryable", async () => {
    h.settle = "hang";
    fetchMock.mockImplementationOnce(() => twilioAnswer(400, { code: 21211 }));
    void send24hReminderSmsToClient(input());
    await vi.waitFor(() => expect(settled()).toHaveLength(1));
    expect(recorded()).toEqual([false]);
  });
  it("the booking confirmation follows the same order (one send discipline)", async () => {
    h.settle = "hang";
    void sendBookingConfirmationSmsToClient({
      admin: admin(),
      appointmentId: "appt-1",
      startsAt: new Date(START),
      timezone: "America/Vancouver",
      studio: {
        id: "studio-1",
        name: "Willow",
        send_confirmation_sms: true,
        send_24h_sms_reminders: true,
        send_2h_sms_reminders: true,
      },
      client: { phone: "604-555-0199", sms_consent_at: "2026-09-01T00:00:00Z", sms_opted_out_at: null },
      intakeUrl: null,
      manageUrl: null,
    });
    await vi.waitFor(() => expect(settled()).toHaveLength(1));
    expect(h.rpcs.map((c) => c.fn)).toEqual([
      "sms_destination_blocked",
      "claim_sms_send",
      "begin_appointment_sms_message",
      "note_sms_send_destination",
      "sms_destination_blocked",
      "record_sms_result",
      "settle_sms_message",
    ]);
    expect(recorded()).toEqual([true]);
  });
});
describe("each ledger step is bounded inside the claim lease", () => {
  it("the bound is far inside the five-minute lease", () => {
    expect(LEDGER_STEP_BOUND_MS).toBeGreaterThan(0);
    expect(LEDGER_STEP_BOUND_MS).toBeLessThanOrEqual(10_000);
  });
  it("a ledger row that never answers: the reminder still goes once, within the bound, without a StatusCallback", async () => {
    vi.useFakeTimers();
    h.begin = "hang";
    const pending = send24hReminderSmsToClient(input());
    await vi.advanceTimersByTimeAsync(LEDGER_STEP_BOUND_MS - 1);
    expect(fetchMock, "not before the bound").not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toEqual({ ok: true, messageSid: SID, intakeLinkIncluded: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sentForm().has("StatusCallback")).toBe(false);
    expect(recorded()).toEqual([true]);
    expect(settled(), "no row id came back, so there is nothing to settle").toEqual([]);
  });
  it("a settle that never answers: the reminder returns within the bound, its slot already recorded", async () => {
    vi.useFakeTimers();
    h.settle = "hang";
    const pending = send24hReminderSmsToClient(input());
    await vi.advanceTimersByTimeAsync(LEDGER_STEP_BOUND_MS);
    await expect(pending).resolves.toEqual({ ok: true, messageSid: SID, intakeLinkIncluded: false });
    expect(recorded()).toEqual([true]);
    expect(settled()).toHaveLength(1);
  });
  it("the booking confirmation is bounded the same way", async () => {
    vi.useFakeTimers();
    h.begin = "hang";
    const pending = sendBookingConfirmationSmsToClient({
      admin: admin(),
      appointmentId: "appt-1",
      startsAt: new Date(START),
      timezone: "America/Vancouver",
      studio: {
        id: "studio-1",
        name: "Willow",
        send_confirmation_sms: true,
        send_24h_sms_reminders: true,
        send_2h_sms_reminders: true,
      },
      client: { phone: "604-555-0199", sms_consent_at: "2026-09-01T00:00:00Z", sms_opted_out_at: null },
      intakeUrl: null,
      manageUrl: null,
    });
    await vi.advanceTimersByTimeAsync(LEDGER_STEP_BOUND_MS);
    await expect(pending).resolves.toEqual({ ok: true, messageSid: SID });
    expect(recorded()).toEqual([true]);
  });
});
describe("a possibly-sent reminder is named as such, with what it carried", () => {
  const INTAKE = "https://hone.care/intake/fixture-token";
  const ambiguous: Array<[label: string, answer: () => Promise<Response>, error: string]> = [
    ["a 5xx", () => twilioAnswer(503, {}), "twilio_http_503"],
  ];
  for (const [label, answer, error] of ambiguous) {
    it(`${label}: possibly sent, recorded sent, never retryable, carrying the link`, async () => {
      fetchMock.mockImplementationOnce(answer);
      const r = await send24hReminderSmsToClient(input({ intakeUrl: INTAKE }));
      expect(r).toEqual({ ok: false, possiblySent: true, error, retryable: false, intakeLinkIncluded: true });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(recorded()).toEqual([true]);
    });
  }
  it("control: a definite refusal is NOT possibly sent, and reports no composition", async () => {
    fetchMock.mockImplementationOnce(() => twilioAnswer(400, { code: 21211 }));
    expect(await send24hReminderSmsToClient(input({ intakeUrl: INTAKE }))).toEqual({
      ok: false,
      error: "twilio_http_400",
      retryable: false,
    });
    expect(recorded()).toEqual([false]);
  });
  it("control: a connection that never opened is NOT possibly sent", async () => {
    fetchMock.mockImplementationOnce(() =>
      Promise.reject(Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } })),
    );
    expect(await send24hReminderSmsToClient(input({ intakeUrl: INTAKE }))).toEqual({
      ok: false,
      error: "twilio_unreachable",
      retryable: true,
    });
  });
  it("an accepted reminder reports whether its message carried the link", async () => {
    expect(await send2hReminderSmsToClient(input({ intakeUrl: INTAKE }))).toEqual({
      ok: true,
      messageSid: SID,
      intakeLinkIncluded: true,
    });
    expect(sentForm().get("Body")).toContain(INTAKE);
    fetchMock.mockClear();
    expect(await send2hReminderSmsToClient(input({ intakeUrl: null }))).toEqual({
      ok: true,
      messageSid: SID,
      intakeLinkIncluded: false,
    });
    expect(sentForm().get("Body")).not.toContain("/intake/");
  });
});
describe("one ledger budget per cron run", () => {
  it("is five seconds, whole for each run", () => {
    expect(LEDGER_RUN_BUDGET_MS).toBe(5_000);
    expect(LEDGER_RUN_BUDGET_MS).toBeLessThanOrEqual(LEDGER_STEP_BOUND_MS);
    const a = createLedgerBudget();
    expect(a).toEqual({ remainingMs: LEDGER_RUN_BUDGET_MS });
    expect(createLedgerBudget(), "a fresh budget per run, never a shared module value").not.toBe(a);
  });
  it("a spent budget starts NO ledger request; the reminder is still claimed, sent and recorded", async () => {
    const r = await send24hReminderSmsToClient(input({ ledgerBudget: { remainingMs: 0 } }));
    expect(r).toEqual({ ok: true, messageSid: SID, intakeLinkIncluded: false });
    expect(h.rpcs.map((c) => c.fn)).toEqual(["sms_destination_blocked", "claim_appointment_reminder_v2", "appointment_reminder_claim_is_current", "sms_destination_blocked", "begin_appointment_reminder_handoff", "record_appointment_reminder_v2"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sentForm().has("StatusCallback")).toBe(false);
  });
  it("a step waits at most what is left, and running out of time spends the rest", async () => {
    vi.useFakeTimers();
    h.begin = "hang";
    const budget = { remainingMs: 1_000 };
    const pending = send24hReminderSmsToClient(input({ ledgerBudget: budget }));
    await vi.advanceTimersByTimeAsync(999);
    expect(fetchMock, "not before what was left of the budget").not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toMatchObject({ ok: true });
    expect(budget.remainingMs).toBe(0);
    expect(recorded()).toEqual([true]);
    expect(settled(), "no row came back, so there is nothing to settle").toEqual([]);
  });
  it("a step that answers in time is charged what it waited", async () => {
    vi.useFakeTimers();
    h.begin = { afterMs: 1_200 };
    const budget = createLedgerBudget();
    const pending = send24hReminderSmsToClient(input({ ledgerBudget: budget }));
    await vi.advanceTimersByTimeAsync(1_200);
    await expect(pending).resolves.toMatchObject({ ok: true });
    expect(budget.remainingMs).toBe(LEDGER_RUN_BUDGET_MS - 1_200);
    expect(settled()).toHaveLength(1);
  });
  it("a LATE answer, arriving after its step ran out of time, is ignored: no settle, no further request", async () => {
    vi.useFakeTimers();
    h.begin = { afterMs: LEDGER_RUN_BUDGET_MS + 2_000 };
    const budget = createLedgerBudget();
    const pending = send24hReminderSmsToClient(input({ ledgerBudget: budget }));
    await vi.advanceTimersByTimeAsync(LEDGER_RUN_BUDGET_MS);
    await expect(pending).resolves.toMatchObject({ ok: true });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(sentForm().has("StatusCallback"), "sent before any row existed").toBe(false);
    expect(h.rpcs.map((c) => c.fn)).toEqual([
      "sms_destination_blocked",
      "claim_appointment_reminder_v2",
      "begin_appointment_sms_message",
      "appointment_reminder_claim_is_current",
      "sms_destination_blocked",
      "begin_appointment_reminder_handoff",
      "record_appointment_reminder_v2",
    ]);
    expect(budget.remainingMs).toBe(0);
  });
  it("under a budget the record still comes before the settle", async () => {
    await send24hReminderSmsToClient(input({ ledgerBudget: createLedgerBudget() }));
    expect(h.rpcs.map((c) => c.fn)).toEqual([
      "sms_destination_blocked",
      "claim_appointment_reminder_v2",
      "begin_appointment_sms_message",
      "note_sms_send_destination",
      "appointment_reminder_claim_is_current",
      "sms_destination_blocked",
      "begin_appointment_reminder_handoff",
      "record_appointment_reminder_v2",
      "settle_sms_message",
    ]);
  });
});
const PRIVATE_PAYLOAD = /SYNTHETIC_PRIVATE|appt-1|studio-1|555/;
const withoutClock = (calls: unknown[][]) =>
  calls.map(([first, ...rest]) => [{ ...JSON.parse(String(first)), timestamp: undefined }, ...rest]);
describe("MSG006 production final-failure observer", () => {
  function definiteNonSend() {
    fetchMock.mockImplementationOnce(() => Promise.reject(Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } })));
  }
  it.each([["reminder_24h", send24hReminderSmsToClient], ["reminder_2h", send2hReminderSmsToClient]] as const)("%s third definite failure uses scoped settled accounting and existing alert", async (smsType, send) => {
    h.attemptNumber = 3; definiteNonSend();
    expect(await send(input())).toEqual({ ok: false, error: "twilio_unreachable", retryable: true });
    await flush();
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ event: "sms_send_failed", severity: "warning", safeDetails: { sms_type: smsType, attempt_number: 3, retryable: true } });
    expect(h.attemptReads).toHaveLength(1);
    const read = h.attemptReads[0];
    expect(read.columns).toBe(`sms_${smsType}_send_attempts, sms_${smsType}_sent_at, sms_${smsType}_claimed_at`);
    expect(read.filters).toEqual([["id", "appt-1"], ["studio_id", "studio-1"]]);
    expect(read.signal).toBeInstanceOf(AbortSignal);
    expect(read.rpcsBefore).toEqual(["sms_destination_blocked", "claim_appointment_reminder_v2", "begin_appointment_sms_message", "note_sms_send_destination", "appointment_reminder_claim_is_current", "sms_destination_blocked", "begin_appointment_reminder_handoff", "record_appointment_reminder_v2", "settle_sms_message"]);
    expect(recorded()).toEqual([false]); expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it.each([2])("attempt %s remains below the existing alert threshold", async (count) => {
    h.attemptNumber = count; definiteNonSend();
    expect((await send24hReminderSmsToClient(input())).ok).toBe(false); await flush();
    expect(h.attemptReads).toHaveLength(1); expect(alerts).toEqual([]); expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it.each(["3"])("malformed accounting %s cannot manufacture exhaustion", async (count) => {
    h.attemptNumber = count; definiteNonSend();
    expect((await send24hReminderSmsToClient(input())).ok).toBe(false); await flush();
    expect(h.attemptReads).toHaveLength(1); expect(alerts).toEqual([]); expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it.each(["sent", "later claim", "read error"] as const)("%s cannot manufacture exhaustion", async (state) => {
    h.attemptNumber = 3;
    if (state === "sent") h.sentAt = START;
    if (state === "later claim") h.laterClaim = START;
    if (state === "read error") h.readMode = "error";
    definiteNonSend();
    expect((await send24hReminderSmsToClient(input())).ok).toBe(false); await flush();
    expect(h.attemptReads).toHaveLength(1); expect(alerts).toEqual([]); expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it.each(["accepted", "ambiguous", "terminal refusal"] as const)("%s does not start the accounting observer", async (state) => {
    if (state === "ambiguous") fetchMock.mockImplementationOnce(() => twilioAnswer(201, {}));
    if (state === "terminal refusal") fetchMock.mockImplementationOnce(() => twilioAnswer(400, { code: 21211 }));
    const result = await send24hReminderSmsToClient(input());
    expect(result.ok).toBe(state === "accepted"); expect(h.attemptReads).toEqual([]); expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(recorded()).toEqual([state !== "terminal refusal"]);
  });
  it("CONTROL: the privacy pattern still catches 555 in a non-timestamp field or in a second argument", () => {
    const call = (...args: unknown[]) => [JSON.stringify({ event: "x", timestamp: "2026-10-30T15:55:55.555Z", ...(args[0] as object) }), ...args.slice(1)];
    expect(JSON.stringify(withoutClock([call({ phone: "+16045550199" })]))).toMatch(PRIVATE_PAYLOAD);
    expect(JSON.stringify(withoutClock([call({}, "appt-1")]))).toMatch(PRIVATE_PAYLOAD);
    expect(JSON.stringify(withoutClock([call({}, { phone: "+16045550199" })]))).toMatch(PRIVATE_PAYLOAD);
    expect(JSON.stringify(withoutClock([call({})]))).not.toMatch(PRIVATE_PAYLOAD);
  });
  it("a throwing observer diagnostic preserves the definite failure without private payloads or retry", async () => {
    h.readMode = "error"; definiteNonSend();
    vi.mocked(console.error).mockImplementation((value) => {
      if (String(value).includes("sms_reminder_attempt_read_failed")) throw new Error("SYNTHETIC_PRIVATE sink failure");
    });
    expect(await send24hReminderSmsToClient(input())).toEqual({ ok: false, error: "twilio_unreachable", retryable: true });
    const observer = vi.mocked(console.error).mock.calls.filter(call => String(call[0]).includes("sms_reminder_attempt_read_failed"));
    expect(observer).toHaveLength(1);
    const payload = JSON.parse(String(observer[0][0]));
    expect(payload).toEqual({ event: "sms_reminder_attempt_read_failed", smsType: "reminder_24h", timestamp: expect.any(String) });
    expect(JSON.stringify(withoutClock(observer))).not.toMatch(PRIVATE_PAYLOAD);
    expect(h.attemptReads).toHaveLength(1); expect(fetchMock).toHaveBeenCalledTimes(1); expect(recorded()).toEqual([false]);
  });
  it("an observer that ignores abort still returns within1000ms without extra sends", async () => {
    vi.useFakeTimers(); h.readMode = "hang"; definiteNonSend(); let finished = false;
    const pending = send24hReminderSmsToClient(input()).then(result => { finished = true; return result; });
    await vi.advanceTimersByTimeAsync(999); expect(finished).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toEqual({ ok: false, error: "twilio_unreachable", retryable: true });
    expect(h.attemptReads).toHaveLength(1); expect(fetchMock).toHaveBeenCalledTimes(1); expect(recorded()).toEqual([false]);
  });
  it("failed result recording with an active claim remains unknown accounting", async () => {
    h.recordError = true; h.laterClaim = START; h.attemptNumber = 3; definiteNonSend();
    expect((await send24hReminderSmsToClient(input())).ok).toBe(false); await flush();
    expect(h.attemptReads).toHaveLength(1); expect(alerts).toEqual([]); expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
describe("a booking confirmation whose claim gets no answer from the database", () => {
  type Answer = boolean | "error" | "throw";
  const confirm = async (answers: Answer[], over: Partial<Parameters<typeof sendBookingConfirmationSmsToClient>[0]> = {}) => {
    const base = admin();
    const rpc = base.rpc.bind(base) as unknown as (fn: string, args: Record<string, unknown>) => Promise<unknown>;
    let claims = 0;
    const client = Object.assign(base, {
      rpc: (fn: string, args: Record<string, unknown>) => {
        if (fn !== "claim_sms_send") return rpc(fn, args);
        const answer = answers[claims++];
        if (answer === undefined) throw new Error("unexpected extra claim");
        if (answer === "throw") return Promise.reject(new Error("SYNTHETIC_PRIVATE connection reset"));
        return Promise.resolve(answer === "error" ? { data: null, error: { message: "SYNTHETIC_PRIVATE" } } : { data: answer, error: null });
      },
    }) as unknown as SupabaseClient;
    const result = await sendBookingConfirmationSmsToClient({
      admin: client,
      appointmentId: "appt-1",
      startsAt: new Date(START),
      timezone: "America/Vancouver",
      studio: { id: "studio-1", name: "Willow", send_confirmation_sms: true, send_24h_sms_reminders: true, send_2h_sms_reminders: true },
      client: { phone: "604-555-0199", sms_consent_at: "2026-09-01T00:00:00Z", sms_opted_out_at: null },
      intakeUrl: null,
      manageUrl: null,
      ...over,
    });
    return { result, claims };
  };
  const notSentAlert = (reason: string) =>
    expect.objectContaining({
      severity: "warning", event: "sms_send_failed", studioId: "studio-1", appointmentId: "appt-1",
      safeDetails: { sms_type: "confirmation", reason },
    });
  it.each(["error", "throw"] as const)("a momentary %s is asked once more, and the text goes out once", async (failure) => {
    const { result, claims } = await confirm([failure, true]);
    expect(result).toEqual({ ok: true, messageSid: SID });
    expect(claims).toBe(2);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(recorded()).toEqual([true]);
    expect(alerts).toEqual([]);
  });
  it.each([
    ["the database stays unreachable", "error"],
    ["the first claim was written and only its answer was lost", false],
  ] as const)("%s: no text, no release of a claim that may be another run's, and one operator alert", async (_label, second) => {
    const { result, claims } = await confirm(["error", second]);
    expect(result).toEqual({ ok: false, skipped: true, reason: "claim_unavailable" });
    expect(claims).toBe(2);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(recorded()).toEqual([]);
    expect(alerts).toEqual([notSentAlert("claim_unavailable")]);
    expect(JSON.stringify([alerts, vi.mocked(console.error).mock.calls])).not.toMatch(/SYNTHETIC_PRIVATE|6045550199/);
  });
  it("control: a claim another run holds is asked once and stays a quiet not_claimed", async () => {
    const { result, claims } = await confirm([false]);
    expect(result).toEqual({ ok: false, skipped: true, reason: "not_claimed" });
    expect(claims).toBe(1);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(alerts).toEqual([]);
  });
  it("a STOP list that cannot be read still sends nothing, and now tells the operator", async () => {
    const { result, claims } = await confirm([], { phoneSuppression: async () => ({ ok: false }) });
    expect(result).toEqual({ ok: false, skipped: true, reason: "suppression_check_failed" });
    expect(claims).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(alerts).toEqual([notSentAlert("suppression_check_failed")]);
  });
  it("control: a phone that said STOP raises no alert", async () => {
    const { result } = await confirm([], { phoneSuppression: async () => ({ ok: true, suppressed: true }) });
    expect(result).toEqual({ ok: false, skipped: true, reason: "phone_opted_out" });
    expect(alerts).toEqual([]);
  });
});
describe("MSG-007 SMS diagnostics carry only closed metadata", () => {
  const APPOINTMENT_ID = "11111111-1111-4111-8111-111111111111";
  const PRIVATE = "PRIVATE patient@example.invalid +16045550199 https://example.invalid/manage/SECRET_TOKEN clinical note";
  const output = () => JSON.stringify([vi.mocked(console.error).mock.calls, vi.mocked(console.log).mock.calls]);
  it.each(["claim", "record"] as const)("%s RPC failure never exports raw error/record content", async (operation) => {
    const rpc = vi.fn(async () => ({ data: null, error: new Error(PRIVATE) }));
    const a = { rpc } as unknown as SupabaseClient;
    const result = operation === "claim" ? await claimSmsSend(a, APPOINTMENT_ID, "reminder_24h") : await recordSmsResult(a, APPOINTMENT_ID, "reminder_24h", false);
    expect(result).toBe(operation === "claim" ? "unavailable" : undefined);
    expect(rpc).toHaveBeenCalledWith(operation === "claim" ? "claim_sms_send" : "record_sms_result", {
      p_appointment_id: APPOINTMENT_ID, p_sms_type: "reminder_24h", ...(operation === "claim" ? {} : { p_success: false }),
    });
    expect(output()).toContain("reminder_24h");
    for (const value of [APPOINTMENT_ID, "PRIVATE", "patient@example.invalid", "SECRET_TOKEN", "clinical note"]) expect(output()).not.toContain(value);
  });
  it("failure alert keeps first-party lineage but excludes arbitrary provider content", async () => {
    logSmsFailure({ appointmentId: APPOINTMENT_ID, smsType: "reminder_24h", error: PRIVATE, retryable: false, attemptNumber: 3 });
    await flush();
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ appointmentId: APPOINTMENT_ID, event: "sms_send_failed", safeDetails: { sms_type: "reminder_24h", attempt_number: 3 } });
    expect(output()).not.toContain(APPOINTMENT_ID);
    expect(JSON.stringify([output(), alerts[0]?.safeDetails, alerts[0]?.message])).not.toMatch(/PRIVATE|patient@example|SECRET_TOKEN|clinical note/);
  });
  it("unexpected runtime diagnostic types/counts cannot carry private fields", async () => {
    logSmsFailure({ appointmentId: APPOINTMENT_ID, smsType: PRIVATE as "reminder_24h", error: PRIVATE, retryable: false, attemptNumber: 16045550199 });
    await flush();
    expect(alerts).toHaveLength(1);
    expect(JSON.stringify([output(), alerts[0]?.safeDetails, alerts[0]?.message])).not.toMatch(/PRIVATE|patient@example|SECRET_TOKEN|16045550199/);
    expect(alerts[0]).toMatchObject({ safeDetails: { sms_type: "unknown", attempt_number: null } });
  });
  it.each(["claim", "record"] as const)("throwing diagnostic sink cannot change %s RPC failure semantics", async (operation) => {
    const a = { rpc: vi.fn(async () => ({ data: null, error: new Error(PRIVATE) })) } as unknown as SupabaseClient;
    vi.mocked(console.error).mockImplementation(() => { throw new Error("SYNTHETIC_PRIVATE sink"); });
    const result = operation === "claim" ? await claimSmsSend(a, APPOINTMENT_ID, "reminder_24h") : await recordSmsResult(a, APPOINTMENT_ID, "reminder_24h", false);
    expect(result).toBe(operation === "claim" ? "unavailable" : undefined);
  });
  it("throwing diagnostic sink cannot suppress an existing final-attempt alert", async () => {
    vi.mocked(console.error).mockImplementation(() => { throw new Error("SYNTHETIC_PRIVATE sink"); });
    expect(() => logSmsFailure({ appointmentId: APPOINTMENT_ID, smsType: "reminder_24h", error: PRIVATE, retryable: false, attemptNumber: 3 })).not.toThrow();
    await vi.waitFor(() => expect(alerts).toHaveLength(1));
    expect(alerts[0]).toMatchObject({ event: "sms_send_failed", appointmentId: APPOINTMENT_ID });
    expect(JSON.stringify([alerts[0]?.message, alerts[0]?.safeDetails])).not.toContain("PRIVATE");
  });
  it.each(["claim", "record"] as const)("successful %s RPC keeps its return and emits no diagnostic", async (operation) => {
    const a = { rpc: vi.fn(async () => ({ data: true, error: null })) } as unknown as SupabaseClient;
    const result = operation === "claim" ? await claimSmsSend(a, APPOINTMENT_ID, "reminder_24h") : await recordSmsResult(a, APPOINTMENT_ID, "reminder_24h", true);
    expect(result).toBe(operation === "claim" ? "claimed" : undefined);
    expect(output()).toBe("[[],[]]");
  });
  it("lower retryable attempt stays log-only with its existing predicate", async () => {
    logSmsFailure({ appointmentId: APPOINTMENT_ID, smsType: "reminder_24h", error: "twilio_http_503", retryable: true, attemptNumber: 1 });
    await flush();
    expect(alerts).toHaveLength(0);
    expect(output()).toContain("sms_send_failed");
  });
});
describe("MSG-007 success-path log privacy", () => {
  const APPT = "7d3f1c2e-1b4a-4c5d-8e6f-0a1b2c3d4e5f";
  const PHONE = "604-555-0199";
  const INTAKE_URL = "https://hone.care/intake/synthetic-intake-token-0001";
  const MANAGE_URL = "https://hone.care/manage/synthetic-manage-token-0001";
  const linksIn = (body: string) =>
    (body.match(/https?:\/\/\S+/g) ?? []).map((l) => l.replace(/[.,;:!?)]+$/, ""));
  it("a sent reminder logs sms_sent with no record id, phone fragment or body", async () => {
    const { captureConsole, expectMinimumNecessary } = await import("./helpers/log-capture");
    const logs = captureConsole();
    const r = await send24hReminderSmsToClient(input({ appointmentId: APPT, intakeUrl: INTAKE_URL }));
    expect(r.ok).toBe(true);
    const body = sentForm().get("Body")!;
    const links = linksIn(body);
    expect(links).toEqual(expect.arrayContaining([INTAKE_URL, expect.stringContaining("/manage/")]));
    expectMinimumNecessary(logs.text(), {
      phones: [PHONE, "+16045550199"],
      bodies: [body],
      secrets: links,
    });
    expect(logs.events()).toContainEqual(
      expect.objectContaining({ event: "sms_sent", smsType: "reminder_24h", messageSid: SID }),
    );
  });
  it("a sent booking confirmation logs sms_sent with no record id, phone fragment or body", async () => {
    const { captureConsole, expectMinimumNecessary } = await import("./helpers/log-capture");
    const logs = captureConsole();
    const r = await sendBookingConfirmationSmsToClient({
      admin: admin(),
      appointmentId: APPT,
      startsAt: new Date(START),
      timezone: "America/Vancouver",
      studio: {
        id: "5e1d2c3b-4a59-4687-9a8b-7c6d5e4f3a2b",
        name: "Synthetic Studio",
        send_confirmation_sms: true,
        send_24h_sms_reminders: true,
        send_2h_sms_reminders: true,
      },
      client: { phone: PHONE, sms_consent_at: "2026-09-01T00:00:00Z", sms_opted_out_at: null },
      intakeUrl: INTAKE_URL,
      manageUrl: MANAGE_URL,
    });
    expect(r.ok).toBe(true);
    const body = sentForm().get("Body")!;
    const links = linksIn(body);
    expect(links).toEqual(expect.arrayContaining([INTAKE_URL, MANAGE_URL]));
    expectMinimumNecessary(logs.text(), {
      phones: [PHONE, "+16045550199"],
      bodies: [body],
      secrets: links,
    });
    expect(logs.events()).toContainEqual(
      expect.objectContaining({ event: "sms_sent", smsType: "confirmation", messageSid: SID }),
    );
  });
});

describe("SMS-03: the claim must still serve the appointment's current time right before the send", () => {
  it("checks currency after the claim and before the provider call, with the claim's generation and token", async () => {
    await send24hReminderSmsToClient(input());
    const order = h.rpcs.map((c) => c.fn);
    expect(order.indexOf("appointment_reminder_claim_is_current")).toBeGreaterThan(order.indexOf("begin_appointment_sms_message"));
    expect(calls("appointment_reminder_claim_is_current")[0]?.args).toMatchObject({
      p_appointment_id: "appt-1", p_channel: "sms", p_kind: "reminder_24h", p_generation: 1, p_starts_at: START,
    });
    expect(typeof calls("appointment_reminder_claim_is_current")[0]?.args.p_claim_token).toBe("string");
    expect(calls("record_appointment_reminder_v2")[0]?.args).toMatchObject({ p_generation: 1, p_starts_at: START, p_success: true });
  });
  it("a claim superseded by a move sends nothing, releases the claim as unsent and says why", async () => {
    h.current = false;
    const r = await send24hReminderSmsToClient(input());
    expect(r).toEqual({ ok: false, skipped: true, reason: "reminder_superseded" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(recorded()).toEqual([false]);
    expect(settled()).toEqual([expect.objectContaining({ p_outcome: "skipped", p_skip_reason: "reminder_superseded" })]);
  });
  it("does not dispatch when the appointment moves while the SMS ledger is opening", async () => {
    const opened = Promise.withResolvers<void>();
    const ledger = Promise.withResolvers<{ data: string; error: null }>();
    h.begin = { opened: opened.resolve, result: ledger.promise };
    const pending = send24hReminderSmsToClient(input());
    await opened.promise;
    h.current = false;
    ledger.resolve({ data: LEDGER_ROW, error: null });

    expect(await pending).toEqual({ ok: false, skipped: true, reason: "reminder_superseded" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(recorded()).toEqual([false]);
    expect(settled()).toEqual([expect.objectContaining({
      p_message_id: LEDGER_ROW, p_outcome: "skipped", p_skip_reason: "reminder_superseded",
    })]);
  });

  it("an unreadable currency check sends nothing and is reported as unavailable, not as sent", async () => {
    h.current = "error";
    const r = await send2hReminderSmsToClient(input());
    expect(r).toEqual({ ok: false, skipped: true, reason: "reminder_claim_unavailable" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(recorded()).toEqual([false]);
    expect(settled()).toEqual([expect.objectContaining({ p_outcome: "skipped", p_skip_reason: "reminder_claim_unavailable" })]);
  });
  it.each([[false, "reminder_superseded"], ["error", "reminder_claim_unavailable"]] as const)(
    "a refused or lost handoff (%s) cannot dispatch or settle a pending key", async (answer, reason) => {
      h.handoff = answer;
      expect(await send2hReminderSmsToClient(input())).toEqual({ ok: false, skipped: true, reason });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(calls("begin_appointment_reminder_handoff")).toHaveLength(1);
      expect(recorded()).toEqual([false]);
      expect(calls("record_appointment_reminder_v2")[0].args).not.toHaveProperty("p_handoff");
      expect(settled()).toEqual([expect.objectContaining({ p_outcome: "skipped", p_skip_reason: reason })]);
    },
  );

  it("a STOP landing after the first permission recheck prevents the final handoff", async () => {
    const phoneSuppression = vi.fn(async () => ({
      ok: true as const, suppressed: calls("appointment_reminder_claim_is_current").length > 0,
    }));
    expect(await send24hReminderSmsToClient(input({ phoneSuppression }))).toEqual({
      ok: false, skipped: true, reason: "phone_opted_out",
    });
    expect(phoneSuppression).toHaveBeenCalledTimes(2);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(calls("begin_appointment_reminder_handoff")).toHaveLength(0);
    expect(recorded()).toEqual([false]);
    expect(settled()).toEqual([expect.objectContaining({ p_outcome: "skipped", p_skip_reason: "opted_out" })]);
  });

  it("defers when quiet hours start during the last handoff read and releases only this unsent key", async () => {
    const result = await send2hReminderSmsToClient(input({
      dispatchAllowed: () => calls("begin_appointment_reminder_handoff").length === 0,
    }));
    expect(result).toEqual({ ok: false, skipped: true, reason: "quiet_hours_deferred" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(calls("begin_appointment_reminder_handoff")).toHaveLength(1);
    expect(recorded()).toEqual([false]);
    expect(calls("record_appointment_reminder_v2")[0].args).toMatchObject({ p_handoff: true, p_uncertain: false });
  });

  it("NEGATIVE CONTROL: a current claim sends exactly once", async () => {
    h.current = true;
    expect((await send2hReminderSmsToClient(input())).ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("permission and the studio pause are read again after the ledger wait, right before the send", () => {
  const confirm = () =>
    sendBookingConfirmationSmsToClient({
      admin: admin(),
      appointmentId: "appt-1",
      startsAt: new Date(START),
      timezone: "America/Vancouver",
      studio: { id: "studio-1", name: "Example Studio", send_confirmation_sms: true, send_24h_sms_reminders: true, send_2h_sms_reminders: true },
      client: { phone: "604-555-0199", sms_consent_at: "2026-09-01T00:00:00Z", sms_opted_out_at: null },
      intakeUrl: null,
      manageUrl: null,
    });
  const senders = [
    ["confirmation", confirm],
    ["24h reminder", () => send24hReminderSmsToClient(input())],
    ["2h reminder", () => send2hReminderSmsToClient(input())],
  ] as const;
  const changes = [
    ["stop", "stopped", "opted_out"],
    ["unavailable", "permission_read_failed", "suppression_check_failed"],
    ["paused", "no_approved_sender", "no_approved_sender"],
    ["pause_unreadable", "sender_read_failed", "sender_read_failed"],
  ] as const;
  const notSentAlert = (reason: string) =>
    expect.objectContaining({ severity: "warning", event: "sms_send_failed", studioId: "studio-1", appointmentId: "appt-1", safeDetails: { sms_type: "confirmation", reason } });
  it.each([["permission", "permission_read_failed"], ["sender", "sender_read_failed"]] as const)("a confirmation whose %s can't be read before the claim: no claim, no text, one operator alert", async (read, reason) => {
    beforeClaim = read;
    expect(await confirm()).toEqual({ ok: false, skipped: true, reason });
    expect(calls("claim_sms_send")).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(alerts).toEqual([notSentAlert(reason)]);
    expect(JSON.stringify([alerts, vi.mocked(console.error).mock.calls])).not.toMatch(/SYNTHETIC_PRIVATE|6045550199/);
  });
  it.each([["permission", "permission_read_failed"], ["sender", "sender_read_failed"]] as const)("a reminder whose %s can't be read before the claim spends nothing and stays quiet, because the next run tries again", async (read, reason) => {
    beforeClaim = read;
    expect(await send24hReminderSmsToClient(input())).toEqual({ ok: false, skipped: true, reason });
    await flush();
    expect(calls("claim_appointment_reminder_v2")).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(alerts).toEqual([]);
  });
  it.each([["unavailable", "permission_read_failed"], ["pause_unreadable", "sender_read_failed"]] as const)("a reminder whose third and last try ends on %s raises the give-up alert, and sends nothing", async (change, reason) => {
    afterLedger = change; h.attemptNumber = 3;
    expect(await send24hReminderSmsToClient(input())).toEqual({ ok: false, skipped: true, reason });
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(recorded()).toEqual([false]);
    expect(alerts).toEqual([expect.objectContaining({ event: "sms_send_failed", safeDetails: { sms_type: "reminder_24h", attempt_number: 3, retryable: true, provider_error: reason } })]);
  });
  for (const [label, sendText] of senders) {
    it.each(changes)(`${label} rechecks consent after the ledger wait and before dispatch on %s: no provider call, recorded skipped, never sent`, async (change, reason, ledgerReason) => {
      afterLedger = change;
      expect(await sendText()).toEqual({ ok: false, skipped: true, reason });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(recorded()).toEqual([false]);
      expect(settled()).toEqual([expect.objectContaining({ p_outcome: "skipped", p_skip_reason: ledgerReason })]);
      await flush();
      const unread = reason === "permission_read_failed" || reason === "sender_read_failed";
      expect(alerts).toEqual(label === "confirmation" && unread ? [notSentAlert(reason)] : []);
    });
    it(`${label}, control: nothing changed after the first check, so it is sent once`, async () => {
      expect(await sendText()).toMatchObject({ ok: true, messageSid: SID });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(recorded()).toEqual([true]);
    });
  }
});
