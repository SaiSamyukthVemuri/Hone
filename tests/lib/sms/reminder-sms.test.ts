import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
type Harness = {
  claim: ClaimAnswer;
  begin: { data: unknown; error: unknown } | "hang" | { afterMs: number };
  settle: "ok" | "hang";
  attemptNumber: unknown;
  sentAt: string | null;
  laterClaim: string | null;
  recordError: boolean;
  readMode: "row" | "error" | "hang";
  attemptReads: Array<{ columns: string; filters: Array<[string, string]>; signal?: AbortSignal; rpcsBefore: string[] }>;
  rpcs: Array<{ fn: string; args: Record<string, unknown> }>;
};
const fresh = (): Harness => ({
  claim: { result: "claimed", starts_at: START },
  begin: { data: LEDGER_ROW, error: null },
  settle: "ok",
  attemptNumber: 1, sentAt: null, laterClaim: null, recordError: false, readMode: "row", attemptReads: [],
  rpcs: [],
});
const h: Harness = fresh();
function admin(): SupabaseClient {
  return {
    rpc(fn: string, args: Record<string, unknown>) {
      h.rpcs.push({ fn, args });
      if (fn === "claim_reminder_sms_send") {
        return Promise.resolve(
          h.claim === "error"
            ? { data: null, error: { message: "boom" } }
            : { data: [h.claim], error: null },
        );
      }
      if (fn === "record_sms_result" && h.recordError) return Promise.resolve({ data: null, error: { message: "synthetic record failure" } });
      if (fn === "claim_sms_send") return Promise.resolve({ data: true, error: null });
      if (fn === "begin_appointment_sms_message") {
        const begin = h.begin;
        if (begin === "hang") return new Promise(() => undefined);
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
const STUDIO = {
  id: "studio-1",
  name: "Willow",
  send_confirmation_sms: false,
  send_24h_sms_reminders: true,
  send_2h_sms_reminders: true,
};
const CONSENTED = { phone: "604-555-0199", sms_consent_at: "2026-09-01T00:00:00Z", sms_opted_out_at: null };
const manageFor: Date[] = [];
function input(over: Partial<SendReminderInput> = {}): SendReminderInput {
  return {
    admin: admin(),
    appointmentId: "appt-1",
    window: WINDOW,
    timezone: "America/Vancouver",
    studio: STUDIO,
    client: CONSENTED,
    manageUrlFor: (d) => {
      manageFor.push(d);
      return `https://hone.care/manage/token-${d.toISOString()}`;
    },
    intakeUrl: null,
    ...over,
  };
}
function confirmation(over: Partial<Parameters<typeof sendBookingConfirmationSmsToClient>[0]> = {}) {
  return sendBookingConfirmationSmsToClient({
    admin: admin(),
    appointmentId: "appt-1",
    startsAt: new Date(START),
    timezone: "America/Vancouver",
    studio: { ...STUDIO, send_confirmation_sms: true },
    client: CONSENTED,
    intakeUrl: null,
    manageUrl: null,
    ...over,
  });
}
let fetchMock: ReturnType<typeof vi.fn>;
const twilioAnswer = (status: number, body: unknown) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));
const refusal = () => twilioAnswer(400, { code: 21211 });
const timeout = () => Promise.reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
const networkError = (code: string) => () =>
  Promise.reject(Object.assign(new TypeError("fetch failed"), { cause: { code } }));
beforeEach(() => {
  vi.stubEnv("VERCEL_ENV", undefined);
  vi.stubEnv("TWILIO_ACCOUNT_SID", `AC${"1".repeat(32)}`);
  vi.stubEnv("TWILIO_AUTH_TOKEN", "token");
  vi.stubEnv("TWILIO_FROM_NUMBER", "+15550001111");
  vi.stubEnv("TWILIO_WEBHOOK_BASE_URL", "https://hone.care");
  Object.assign(h, fresh());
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
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
const calls = (fn: string) => h.rpcs.filter((c) => c.fn === fn);
const fns = () => h.rpcs.map((c) => c.fn);
const recorded = () => calls("record_sms_result").map((c) => c.args.p_success);
const settled = () => calls("settle_sms_message").map((c) => c.args);
const sentForm = () => new URLSearchParams(String(fetchMock.mock.calls[0]![1]!.body));
const flush = () => new Promise((r) => setTimeout(r, 0));
const SENT = { ok: true, messageSid: SID, intakeLinkIncluded: false };
const UNREACHABLE = { ok: false, error: "twilio_unreachable", retryable: true };
const REFUSED = { ok: false, error: "twilio_http_400", retryable: false };
const skipped = (reason: string) => ({ ok: false, skipped: true, reason });
const SEND_ORDER = [
  "claim_reminder_sms_send",
  "begin_appointment_sms_message",
  "record_sms_result",
  "settle_sms_message",
];
describe("a reminder that sends", () => {
  it("claims, sends once in the studio's timezone, records it sent, and ledgers it", async () => {
    const r = await send24hReminderSmsToClient(input());
    expect(r).toEqual(SENT);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = sentForm().get("Body")!;
    expect(body).toContain("Willow");
    expect(body).toContain("10:00");
    expect(body).not.toMatch(/\b5:00\b/);
    expect(sentForm().get("To")).toBe("+16045550199");
    expect(recorded()).toEqual([true]);
    expect(calls("claim_reminder_sms_send")[0]?.args, "the claim receives this cron window and the reminder type").toEqual({
      p_appointment_id: "appt-1",
      p_sms_type: "reminder_24h",
      p_window_start: WINDOW.startIso,
      p_window_end: WINDOW.endIso,
    });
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
  it("a ledger that cannot be written never stops the reminder", async () => {
    h.begin = { data: null, error: { message: "function does not exist" } };
    expect((await send24hReminderSmsToClient(input())).ok).toBe(true);
    expect(sentForm().has("StatusCallback")).toBe(false);
    expect(settled()).toEqual([]);
    expect(recorded()).toEqual([true]);
  });
});
describe("missing consent, opt-out, the studio switch and a preview deployment: no claim at all", () => {
  it.each<[string, () => Partial<SendReminderInput>, string]>([
    ["no consent", () => ({ client: { ...CONSENTED, sms_consent_at: null } }), "client_no_consent"],
    ["opted out", () => ({ client: { ...CONSENTED, sms_opted_out_at: "2026-09-02T00:00:00Z" } }), "client_opted_out"],
    ["no usable phone", () => ({ client: { ...CONSENTED, phone: "12" } }), "invalid_phone"],
    ["the studio's 24h SMS switch off", () => ({ studio: { ...STUDIO, send_24h_sms_reminders: false } }), "studio_toggle_off"],
    [
      "a preview deployment",
      () => {
        vi.stubEnv("VERCEL_ENV", "preview");
        return {};
      },
      "non_production_deployment",
    ],
  ])("%s -> skipped before the claim", async (_label, arrange, reason) => {
    expect(await send24hReminderSmsToClient(input(arrange()))).toEqual(skipped(reason));
    expect(h.rpcs).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
describe("duplicates, cancellation and moves before the send", () => {
  it.each([
    ["a slot another run holds (or already sent)", "not_claimed", START],
    ["cancelled", "not_confirmed", START],
    ["moved OUT of this window", "outside_window", "2026-10-12T17:00:00.000Z"],
  ])("%s: refused by the claim, nothing sent, nothing recorded (no attempt spent)", async (_label, result, startsAt) => {
    h.claim = { result, starts_at: startsAt };
    expect(await send24hReminderSmsToClient(input())).toEqual(skipped(result));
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
    expect(await send24hReminderSmsToClient(input())).toEqual(skipped("reminder_claim_unavailable"));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(recorded(), "nothing was claimed, so nothing is released").toEqual([]);
    expect(
      vi.mocked(console.error).mock.calls.some((c) => String(c[0]).includes("reminder_claim_unavailable")),
      "the unreachable claim is still logged for the operator",
    ).toBe(true);
    await flush();
    expect(alerts, "a retryable miss raises no alert").toEqual([]);
  });
});
describe("a definite provider failure is NOT possibly sent, and reports no composition", () => {
  const INTAKE = "https://hone.care/intake/fixture-token";
  it.each<[string, () => Promise<Response>, unknown, Record<string, unknown>]>([
    ["a refusal (the next fire may retry within the budget)", refusal, REFUSED, { p_outcome: "refused", p_provider_error_code: 21211 }],
    ["a connection that never opened (ENOTFOUND)", networkError("ENOTFOUND"), UNREACHABLE, { p_outcome: "refused" }],
    ["a connection that never opened (ECONNREFUSED)", networkError("ECONNREFUSED"), UNREACHABLE, { p_outcome: "refused" }],
  ])("%s is recorded unsent and ledgered refused", async (_label, answer, result, settle) => {
    fetchMock.mockImplementationOnce(answer);
    expect(await send24hReminderSmsToClient(input({ intakeUrl: INTAKE }))).toEqual(result);
    expect(recorded()).toEqual([false]);
    expect(settled()).toEqual([expect.objectContaining(settle)]);
  });
});
describe("the slot is recorded before the ledger is settled", () => {
  it.each<[string, () => Partial<SendReminderInput>]>([
    ["without a run budget", () => ({})],
    ["under a run budget", () => ({ ledgerBudget: createLedgerBudget() })],
  ])("in order, %s: claim, ledger row, provider, slot record, ledger settle", async (_label, over) => {
    await send24hReminderSmsToClient(input(over()));
    expect(fns()).toEqual(SEND_ORDER);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  for (const [label, answer, outcome, wasRecorded] of [
    ["an accepted", () => twilioAnswer(201, { sid: SID }), "accepted", true],
    ["an AMBIGUOUS", timeout, "unknown", true],
    ["a refused (released, so it stays retryable)", refusal, "refused", false],
  ] as const) {
    it(`a settle that never answers cannot leave ${label} reminder unrecorded`, async () => {
      h.settle = "hang";
      fetchMock.mockImplementationOnce(answer);
      void send24hReminderSmsToClient(input());
      await vi.waitFor(() => expect(settled()).toHaveLength(1));
      expect(recorded(), "stamped before the settle was even started").toEqual([wasRecorded]);
      expect(settled()[0]).toMatchObject({ p_outcome: outcome });
    });
  }
  it("the booking confirmation follows the same order (one send discipline)", async () => {
    h.settle = "hang";
    void confirmation();
    await vi.waitFor(() => expect(settled()).toHaveLength(1));
    expect(fns()).toEqual(["claim_sms_send", ...SEND_ORDER.slice(1)]);
    expect(recorded()).toEqual([true]);
  });
});
describe("each ledger step is bounded inside the claim lease", () => {
  it("the bound is far inside the five-minute lease", () => {
    expect(LEDGER_STEP_BOUND_MS).toBeGreaterThan(0);
    expect(LEDGER_STEP_BOUND_MS).toBeLessThanOrEqual(10_000);
  });
  it.each<[string, () => Partial<SendReminderInput>, number]>([
    ["the step bound", () => ({}), LEDGER_STEP_BOUND_MS],
    ["what is left of the run budget, then spends the rest", () => ({ ledgerBudget: { remainingMs: 1_000 } }), 1_000],
  ])("a ledger row that never answers waits at most %s; the reminder still goes once, without a StatusCallback", async (_label, over, waitMs) => {
    vi.useFakeTimers();
    h.begin = "hang";
    const options = input(over());
    const pending = send24hReminderSmsToClient(options);
    await vi.advanceTimersByTimeAsync(waitMs - 1);
    expect(fetchMock, "not before the bound").not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toEqual(SENT);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sentForm().has("StatusCallback")).toBe(false);
    expect(recorded()).toEqual([true]);
    expect(settled(), "no row id came back, so there is nothing to settle").toEqual([]);
    expect(options.ledgerBudget?.remainingMs ?? 0).toBe(0);
  });
  it.each<[string, () => Promise<unknown>, unknown, number]>([
    ["a reminder whose settle never answers", () => {
      h.settle = "hang";
      return send24hReminderSmsToClient(input());
    }, SENT, 1],
    ["a booking confirmation whose ledger row never answers", () => {
      h.begin = "hang";
      return confirmation();
    }, { ok: true, messageSid: SID }, 0],
  ])("%s returns within the bound, its slot already recorded", async (_label, send, result, settles) => {
    vi.useFakeTimers();
    const pending = send();
    await vi.advanceTimersByTimeAsync(LEDGER_STEP_BOUND_MS);
    await expect(pending).resolves.toEqual(result);
    expect(recorded()).toEqual([true]);
    expect(settled()).toHaveLength(settles);
  });
});
describe("a possibly-sent reminder is named as such, with what it carried", () => {
  const INTAKE = "https://hone.care/intake/fixture-token";
  const ambiguous: Array<[label: string, answer: () => Promise<Response>, error: string, intakeUrl: string | null]> = [
    ["a 5xx", () => twilioAnswer(503, {}), "twilio_http_503", INTAKE],
    ["a success without a readable SID", () => twilioAnswer(201, { sid: "not-a-sid" }), "twilio_unreadable_success", INTAKE],
    ["a reset mid-request", networkError("ECONNRESET"), "twilio_network", INTAKE],
    ["a timeout", timeout, "twilio_timeout", INTAKE],
    ["a timeout without a link", timeout, "twilio_timeout", null],
  ];
  for (const [label, answer, error, intakeUrl] of ambiguous) {
    it(`${label}: possibly sent, recorded sent, never retryable, ledgered unknown, alerted, reporting the link it carried`, async () => {
      fetchMock.mockImplementationOnce(answer);
      const r = await send24hReminderSmsToClient(input({ intakeUrl }));
      expect(r).toEqual({ ok: false, possiblySent: true, error, retryable: false, intakeLinkIncluded: intakeUrl !== null });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(recorded(), "a possibly-sent reminder must not be re-sent").toEqual([true]);
      expect(settled()).toEqual([expect.objectContaining({ p_outcome: "unknown" })]);
      await flush();
      expect(alerts).toHaveLength(1);
      expect(JSON.stringify(alerts[0])).toContain("outcome_unknown");
    });
  }
  it("an accepted reminder reports whether its message carried the link; the 2h reminder carries its own purpose", async () => {
    expect(await send2hReminderSmsToClient(input({ intakeUrl: INTAKE }))).toEqual({
      ...SENT,
      intakeLinkIncluded: true,
    });
    expect(calls("begin_appointment_sms_message")[0]?.args.p_purpose).toBe("appointment_reminder_2h");
    expect(sentForm().get("Body")).toContain(INTAKE);
    fetchMock.mockClear();
    expect(await send2hReminderSmsToClient(input({ intakeUrl: null }))).toEqual(SENT);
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
    expect(r).toEqual(SENT);
    expect(fns()).toEqual(["claim_reminder_sms_send", "record_sms_result"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sentForm().has("StatusCallback")).toBe(false);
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
    expect(fns()).toEqual(SEND_ORDER.slice(0, 3));
    expect(budget.remainingMs).toBe(0);
  });
});
const PRIVATE_PAYLOAD = /SYNTHETIC_PRIVATE|appt-1|studio-1|555/;
const withoutClock = (calls: unknown[][]) =>
  calls.map(([first, ...rest]) => [{ ...JSON.parse(String(first)), timestamp: undefined }, ...rest]);
describe("MSG006 production final-failure observer", () => {
  function definiteNonSend() {
    fetchMock.mockImplementationOnce(networkError("ENOTFOUND"));
  }
  it.each([["reminder_24h", send24hReminderSmsToClient], ["reminder_2h", send2hReminderSmsToClient]] as const)("%s third definite failure uses scoped settled accounting and existing alert", async (smsType, send) => {
    h.attemptNumber = 3; definiteNonSend();
    expect(await send(input())).toEqual(UNREACHABLE);
    await flush();
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ event: "sms_send_failed", severity: "warning", safeDetails: { sms_type: smsType, attempt_number: 3, retryable: true } });
    expect(h.attemptReads).toHaveLength(1);
    const read = h.attemptReads[0];
    expect(read.columns).toBe(`sms_${smsType}_send_attempts, sms_${smsType}_sent_at, sms_${smsType}_claimed_at`);
    expect(read.filters).toEqual([["id", "appt-1"], ["studio_id", "studio-1"]]);
    expect(read.signal).toBeInstanceOf(AbortSignal);
    expect(read.rpcsBefore).toEqual(SEND_ORDER);
    expect(recorded()).toEqual([false]); expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it.each<[string, Partial<Harness>]>([
    ...[0, 1, 2, null, "3", -1, 1.5].map((n): [string, Partial<Harness>] => [`attempt accounting ${JSON.stringify(n)}`, { attemptNumber: n }]),
    ["a sent slot", { attemptNumber: 3, sentAt: START }],
    ["a later claim", { attemptNumber: 3, laterClaim: START }],
    ["a read error", { attemptNumber: 3, readMode: "error" }],
    ["failed result recording with an active claim (unknown accounting)", { attemptNumber: 3, recordError: true, laterClaim: START }],
  ])("%s stays below the existing alert threshold and cannot manufacture exhaustion", async (_label, state) => {
    Object.assign(h, state); definiteNonSend();
    expect((await send24hReminderSmsToClient(input())).ok).toBe(false); await flush();
    expect(h.attemptReads).toHaveLength(1); expect(alerts).toEqual([]); expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it.each(["accepted", "ambiguous", "terminal refusal"] as const)("%s does not start the accounting observer", async (state) => {
    if (state === "ambiguous") fetchMock.mockImplementationOnce(() => twilioAnswer(201, {}));
    if (state === "terminal refusal") fetchMock.mockImplementationOnce(refusal);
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
    expect(await send24hReminderSmsToClient(input())).toEqual(UNREACHABLE);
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
    expect(await pending).toEqual(UNREACHABLE);
    expect(h.attemptReads).toHaveLength(1); expect(fetchMock).toHaveBeenCalledTimes(1); expect(recorded()).toEqual([false]);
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
    expect(result).toBe(operation === "claim" ? false : undefined);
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
    expect(result).toBe(operation === "claim" ? false : undefined);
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
    expect(result).toBe(operation === "claim" ? true : undefined);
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
  it.each<[string, () => Promise<{ ok: boolean }>, unknown, string]>([
    [
      "reminder",
      () => send24hReminderSmsToClient(input({ appointmentId: APPT, intakeUrl: INTAKE_URL })),
      expect.arrayContaining([INTAKE_URL, expect.stringContaining("/manage/")]),
      "reminder_24h",
    ],
    [
      "booking confirmation",
      () => confirmation({
        appointmentId: APPT,
        studio: { ...STUDIO, id: "5e1d2c3b-4a59-4687-9a8b-7c6d5e4f3a2b", name: "Synthetic Studio", send_confirmation_sms: true },
        client: { ...CONSENTED, phone: PHONE },
        intakeUrl: INTAKE_URL,
        manageUrl: MANAGE_URL,
      }),
      expect.arrayContaining([INTAKE_URL, MANAGE_URL]),
      "confirmation",
    ],
  ])("a sent %s logs sms_sent with no record id, phone fragment or body", async (_label, send, expectedLinks, smsType) => {
    const { captureConsole, expectMinimumNecessary } = await import("./helpers/log-capture");
    const logs = captureConsole();
    const r = await send();
    expect(r.ok).toBe(true);
    const body = sentForm().get("Body")!;
    const links = linksIn(body);
    expect(links).toEqual(expectedLinks);
    expectMinimumNecessary(logs.text(), {
      phones: [PHONE, "+16045550199"],
      bodies: [body],
      secrets: links,
    });
    expect(logs.events()).toContainEqual(
      expect.objectContaining({ event: "sms_sent", smsType, messageSid: SID }),
    );
  });
});
