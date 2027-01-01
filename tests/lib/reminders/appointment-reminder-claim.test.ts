// SMS-03: the generation-aware reminder claim client. It must keep the claim token exactly as the database sent it,
// treat anything it cannot read as unavailable (never as claimed or current), and pass the claim back unchanged.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { SMS_HASH_TEST_KEY_1, SMS_HASH_TEST_KEY_2 } from "@/tests/stubs/sms-hash-test-env";
import {
  beginReminderHandoff,
  claimAppointmentReminder,
  recordAppointmentReminder,
  reminderClaimIsCurrent,
  type HeldReminderClaim,
} from "@/lib/reminders/appointment-reminder-claim";

const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
let answer: { data?: unknown; error?: unknown } | "throw" = { data: null, error: null };
const admin = {
  rpc(fn: string, args: Record<string, unknown>) {
    calls.push({ fn, args });
    if (answer === "throw") return Promise.reject(new Error("synthetic network failure"));
    return Promise.resolve(answer);
  },
} as unknown as SupabaseClient;

const TOKEN = "2031-09-15 10:00:00.123456+00";
const START = "2031-09-16T10:00:00+00:00";
const input = {
  appointmentId: "appt-1", channel: "sms" as const, kind: "reminder_24h" as const,
  windowStartIso: "2031-09-16T09:00:00.000Z", windowEndIso: "2031-09-16T11:00:00.000Z",
};
const held: HeldReminderClaim = {
  appointmentId: "appt-1", channel: "email", kind: "reminder_2h", startsAtIso: START, startsAt: new Date(START),
  generation: 4, claimToken: TOKEN,
};

beforeEach(() => {
  calls.length = 0;
  answer = { data: null, error: null };
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe("claimAppointmentReminder", () => {
  it("sends the channel, kind and window, and returns the held claim with the token as the exact database text", async () => {
    answer = { data: [{ result: "claimed", starts_at: START, generation: 4, claim_token: TOKEN }], error: null };
    const out = await claimAppointmentReminder(admin, input);
    expect(calls).toEqual([{ fn: "claim_appointment_reminder_v2", args: {
      p_appointment_id: "appt-1", p_channel: "sms", p_kind: "reminder_24h",
      p_window_start: input.windowStartIso, p_window_end: input.windowEndIso,
    } }]);
    expect(out).toEqual({ result: "claimed", claim: {
      appointmentId: "appt-1", channel: "sms", kind: "reminder_24h", startsAtIso: START, startsAt: new Date(START),
      generation: 4, claimToken: TOKEN,
    } });
  });

  it("reads a bigint generation that arrives as text", async () => {
    answer = { data: { result: "claimed", starts_at: START, generation: "12", claim_token: TOKEN }, error: null };
    const out = await claimAppointmentReminder(admin, input);
    expect(out.result === "claimed" && out.claim.generation).toBe(12);
  });

  it.each(["not_claimed", "not_confirmed", "outside_window", "not_found", "invalid_input", "already_delivered"])(
    "passes the refusal %s through without a claim",
    async (result) => {
      answer = { data: [{ result, starts_at: START, generation: 1, claim_token: null }], error: null };
      expect(await claimAppointmentReminder(admin, input)).toEqual({ result });
    },
  );

  it.each([
    ["an rpc error", { data: null, error: { message: "boom" } }],
    ["an empty answer", { data: [], error: null }],
    ["an unknown result", { data: [{ result: "maybe" }], error: null }],
    ["a claimed row without a token", { data: [{ result: "claimed", starts_at: START, generation: 1, claim_token: null }], error: null }],
    ["a claimed row with an unreadable start", { data: [{ result: "claimed", starts_at: "nope", generation: 1, claim_token: TOKEN }], error: null }],
    ["a claimed row without a generation", { data: [{ result: "claimed", starts_at: START, generation: null, claim_token: TOKEN }], error: null }],
  ] as const)("treats %s as unavailable, never as claimed", async (_label, a) => {
    answer = a;
    expect(await claimAppointmentReminder(admin, input)).toEqual({ result: "unavailable" });
  });

  it("treats a thrown rpc as unavailable", async () => {
    answer = "throw";
    expect(await claimAppointmentReminder(admin, input)).toEqual({ result: "unavailable" });
  });
});

describe("reminderClaimIsCurrent", () => {
  it("passes the claim back unchanged", async () => {
    answer = { data: true, error: null };
    expect(await reminderClaimIsCurrent(admin, held)).toBe("current");
    expect(calls[0]).toEqual({ fn: "appointment_reminder_claim_is_current", args: {
      p_appointment_id: "appt-1", p_channel: "email", p_kind: "reminder_2h", p_generation: 4, p_claim_token: TOKEN, p_starts_at: START,
    } });
  });
  it("false means superseded", async () => {
    answer = { data: false, error: null };
    expect(await reminderClaimIsCurrent(admin, held)).toBe("superseded");
  });
  it.each([
    ["an error", { data: null, error: { message: "boom" } }],
    ["a non-boolean", { data: "true", error: null }],
    ["null", { data: null, error: null }],
  ] as const)("%s is unavailable, never current", async (_l, a) => {
    answer = a;
    expect(await reminderClaimIsCurrent(admin, held)).toBe("unavailable");
  });
  it("a thrown rpc is unavailable", async () => {
    answer = "throw";
    expect(await reminderClaimIsCurrent(admin, held)).toBe("unavailable");
  });
});

describe("beginReminderHandoff", () => {
  const target = {
    studioId: "studio-1", clientId: "client-1", destination: "fiction@example.invalid", timezone: "UTC", intakeOnly: true,
  };
  describe("the SMS handoff", () => {
    const claim = { ...held, channel: "sms" as const };
    const text = { ...target, destination: "+14165550142", sender: "+14165550143", intakeOnly: false };
    beforeEach(() => {
      vi.stubEnv("SMS_PHONE_HASH_KEYS", JSON.stringify({ k1: SMS_HASH_TEST_KEY_1, k2: SMS_HASH_TEST_KEY_2 }));
      vi.stubEnv("SMS_PHONE_HASH_ACTIVE_KEY", "k2");
      vi.stubEnv("HONE_SMS_SHARED_NUMBER_HOLD_UNTIL", "");
      vi.stubEnv("TWILIO_FROM_NUMBER", text.sender);
      answer = { data: true, error: null };
    });
    afterEach(() => vi.unstubAllEnvs());

    it("binds the route and rotating hashes without exposing the sender, recipient or keys", async () => {
      expect(await beginReminderHandoff(admin,claim,text)).toBe("current");
      const { args } = calls[0];
      expect(args.p_key_ids).toEqual(["k1","k2"]);
      expect(args.p_phone_hashes).toEqual(["k1","k2"].map(key_id => ({ key_id, hash: expect.stringMatching(/^[0-9a-f]{64}$/) })));
      expect(args.p_sender_digest).toMatch(/^[a-f0-9]{64}$/);
      expect(args.p_sender_digest).toBe(args.p_shared_digest);
      expect(args.p_sender_digest).not.toBe(args.p_destination_digest);
      expect(await beginReminderHandoff(admin,{ ...claim, appointmentId: "appt-2" },text)).toBe("current");
      expect(calls[1].args.p_sender_digest).not.toBe(args.p_sender_digest);
      for (const raw of [text.sender,text.destination,SMS_HASH_TEST_KEY_1,SMS_HASH_TEST_KEY_2]) {
        expect(JSON.stringify(calls)).not.toContain(raw);
      }
    });

    it("distinguishes an unknown shared sender from a completed shared-number hold", async () => {
      vi.stubEnv("TWILIO_FROM_NUMBER", "");
      await beginReminderHandoff(admin,claim,text);
      vi.stubEnv("HONE_SMS_SHARED_NUMBER_HOLD_UNTIL", "2000-01-01");
      await beginReminderHandoff(admin,claim,text);
      expect(calls.map(c => c.args.p_shared_digest)).toEqual(["unknown","over"]);
    });

    it("does not enter the command with a missing sender or incomplete keyring", async () => {
      expect(await beginReminderHandoff(admin,claim,{ ...text, sender: "" })).toBe("unavailable");
      vi.stubEnv("SMS_PHONE_HASH_ACTIVE_KEY", "missing");
      expect(await beginReminderHandoff(admin,claim,text)).toBe("unavailable");
      expect(calls).toHaveLength(0);
    });

    it.each(["PGRST202","55000","timeout"])("never retries an uncertain %s through 0507", async code => {
      answer = { data: true, error: { code } };
      expect(await beginReminderHandoff(admin,claim,text)).toBe("unavailable");
      expect(calls).toHaveLength(1);
      expect(calls[0].args).toHaveProperty("p_phone_hashes");
      expect(console.error).not.toHaveBeenCalled();
    });
  });
  it("binds the actor, destination, window, token and generation without passing contact details", async () => {
    answer = { data: true, error: null };
    expect(await beginReminderHandoff(admin, held, target)).toBe("current");
    expect(calls[0]).toEqual({ fn: "begin_appointment_reminder_handoff", args: {
      p_appointment_id: "appt-1", p_channel: "email", p_kind: "reminder_2h", p_generation: 4, p_claim_token: TOKEN,
      p_starts_at: START, p_studio_id: "studio-1", p_client_id: "client-1", p_destination_digest: expect.stringMatching(/^[a-f0-9]{64}$/),
      p_timezone: "UTC", p_intake_only: true,
    } });
    await beginReminderHandoff(admin, { ...held, appointmentId: "appt-2" }, target);
    await beginReminderHandoff(admin, held, { ...target, destination: "other@example.invalid" });
    expect(new Set(calls.map((call) => call.args.p_destination_digest)).size).toBe(3);
    expect(JSON.stringify(calls)).not.toContain("@");
  });
  it.each(["clientId", "studioId", "destination"])("requires a nonempty %s", async (key) => {
    answer = { data: true, error: null };
    expect(await beginReminderHandoff(admin, held, { ...target, [key]: "" })).toBe("unavailable");
    expect(calls).toHaveLength(0);
  });
  it.each([
    [{ data: false, error: null }, "superseded"],
    [{ data: "true", error: null }, "unavailable"],
    [{ data: true, error: { message: target.destination } }, "unavailable"],
    ["throw", "unavailable"],
  ] as const)("only a confirmed transition authorizes dispatch (%s)", async (response, expected) => {
    answer = response;
    expect(await beginReminderHandoff(admin, held, target)).toBe(expected);
    expect(calls).toHaveLength(1);
    expect(console.error).not.toHaveBeenCalled();
  });
});

describe("recordAppointmentReminder", () => {
  it("records the result for the start time and generation the claim served", async () => {
    await recordAppointmentReminder(admin, held, true);
    expect(calls[0]).toEqual({ fn: "record_appointment_reminder_v2", args: {
      p_appointment_id: "appt-1", p_channel: "email", p_kind: "reminder_2h", p_generation: 4, p_claim_token: TOKEN,
      p_starts_at: START, p_success: true,
    } });
  });
  it("does not release an unresolved email handoff on a lost provider reply", async () => {
    answer = { data: "recorded", error: null };
    await recordAppointmentReminder(admin, held, false, { uncertain: true });
    expect(calls[0].args).toMatchObject({ p_success: false, p_uncertain: true, p_handoff: true, p_claim_token: TOKEN });
  });
  it("logs an rpc error without the appointment id and does not throw", async () => {
    answer = { data: null, error: { message: "boom appt-1" } };
    await expect(recordAppointmentReminder(admin, held, false)).resolves.toBeUndefined();
    const logged = JSON.stringify((console.error as unknown as { mock: { calls: unknown[] } }).mock.calls);
    expect(logged).toContain("record_appointment_reminder_failed");
    expect(logged).not.toContain("appt-1");
  });
});
