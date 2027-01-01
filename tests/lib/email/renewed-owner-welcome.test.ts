import { beforeEach, describe, expect, it, vi } from "vitest";

// Synthetic data only. The two operator actions (a new owner invitation, Resend) send one welcome email. A welcome still owed
// in the queue (0430) goes out from the queue, because the five-minute job would otherwise send it a second time. The queue
// answers "none" also for a row another try holds at that moment, and the server role may not read the queue: the note of the
// last try decides then.

type Note = { welcome_email_status: string; welcome_email_last_attempted_at: string | null } | null;
const s = vi.hoisted(() => ({
  queue: "none", queueTakes: 0, note: null as unknown, noteError: null as unknown, noteThrows: false, reads: [] as unknown[],
  claims: 0, recorded: [] as string[], direct: vi.fn(async () => ({ error: null as unknown })),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/email/client", () => ({ getResendTransport: () => ({ emails: { send: s.direct } }), FROM_ADDRESS: "Hone <hello@example.test>" }));
vi.mock("@/lib/email/send-studio-welcome", async (actual) => ({
  ...(await actual<typeof import("@/lib/email/send-studio-welcome")>()),
  deliverStudioWelcome: async () => {
    if (s.queueTakes) vi.setSystemTime(Date.now() + s.queueTakes);
    return s.queue;
  },
  studioWelcomeDeps: () => ({}),
  welcomeRecipientAllowed: () => true,
}));
vi.mock("@/lib/onboarding/state", () => ({
  claimWelcomeEmailAttempt: async () => ((s.claims += 1), { attemptId: "attempt-1", error: false }),
  recordWelcomeEmailResult: async (_a: unknown, _s: string, _id: string, status: string) => (s.recorded.push(status), { applied: true, error: false }),
}));
import { deliverOwnerWelcome } from "@/lib/email/send-welcome";

const admin = {
  from: (table: string) => ({ select: () => ({ eq: (column: string, value: string) => ({ maybeSingle: async () => {
    s.reads.push([table, column, value]);
    if (s.noteThrows) throw new Error("fetch failed");
    return { data: s.note, error: s.noteError };
  } }) }) }),
};
const send = () => deliverOwnerWelcome(admin as never, {
  studioId: "studio-1", ownerDisplayName: "Ada", ownerEmail: "owner@example.test", studioName: "Example Studio", plan: null,
  invited: true, origin: "https://app.example.test",
});
const tried = (status: string, minutes: number): Note =>
  ({ welcome_email_status: status, welcome_email_last_attempted_at: new Date(Date.now() - minutes * 60_000).toISOString() });
beforeEach(() => {
  vi.useRealTimers();
  Object.assign(s, { queue: "none", queueTakes: 0, note: null, noteError: null, noteThrows: false, reads: [], claims: 0, recorded: [] });
  s.direct.mockReset().mockResolvedValue({ error: null });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("one welcome email for an operator's press", () => {
  it.each([["sent", "sent"], ["retry", "failed"], ["refused", "failed"], ["unavailable", "failed"], ["not_configured", "not_configured"]])(
    "the queue had the row (%s): it answers alone, no direct second send and no second note",
    async (queue, result) => {
      s.queue = queue;
      expect(await send()).toBe(result);
      expect(s.direct).not.toHaveBeenCalled();
      expect([s.claims, s.recorded, s.reads]).toEqual([0, [], []]);
    },
  );

  it.each([
    ["a try that did not end as sent, 1 minute ago", "not_sent", 1],
    ["the same, just inside the lease", "not_sent", 9.9],
    ["a try without an answer yet", "sending", 1],
    ["a try that crashed, and a later one held the row without a note of its own", "sending", 24],
  ])("another try may still hold the row (%s): nothing goes out directly", async (_label, status, minutes) => {
    s.note = tried(status, minutes);
    expect(await send()).toBe("recently_tried");
    expect(s.direct).not.toHaveBeenCalled();
    expect(s.claims).toBe(0);
    expect(s.reads).toEqual([["studio_onboarding", "studio_id", "studio-1"]]);
  });

  it("the lease ends while the queue is asked: the time of the question counts, nothing goes out directly", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    s.note = tried("not_sent", 9.999);
    s.queueTakes = 1000;
    expect(await send()).toBe("recently_tried");
    expect(s.direct).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it.each([
    ["no try was ever noted", null],
    ["a row without a try", { welcome_email_status: "not_sent", welcome_email_last_attempted_at: null }],
    ["sent a minute ago: the operator asks for one more", tried("sent", 1)],
    ["the direct send itself failed a minute ago, so nothing is queued", tried("failed", 1)],
    ["the lease is over: unconfirmed or exhausted rows are not sent by the job", tried("not_sent", 10.1)],
    ["a crashed try, its lease surely over", tried("sending", 25.1)],
  ])("nothing can be on its way (%s): one direct send, as asked", async (_label, note) => {
    s.note = note;
    expect(await send()).toBe("sent");
    expect(s.direct).toHaveBeenCalledTimes(1);
    expect(s.recorded).toEqual(["sent"]);
  });

  it.each([["answers with an error", { noteError: { message: "down" } }], ["throws", { noteThrows: true }], ["holds an unreadable time", { note: { welcome_email_status: "not_sent", welcome_email_last_attempted_at: "?" } }]])(
    "the note %s: nothing goes out directly",
    async (_label, state) => {
      Object.assign(s, state);
      expect(await send()).toBe("note" in state ? "recently_tried" : "not_checked");
      expect(s.direct).not.toHaveBeenCalled();
    },
  );
});
