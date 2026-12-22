import { beforeEach, describe, expect, it, vi } from "vitest";

// Synthetic data only. A new owner invitation sends one welcome email. A welcome still owed in the queue (0430) goes out
// from the queue, because the five-minute job would otherwise send it a second time.

const s = vi.hoisted(() => ({ queue: "none", queueCalls: 0, claims: 0, recorded: [] as string[], direct: vi.fn(async () => ({ error: null })) }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/email/client", () => ({ getResendTransport: () => ({ emails: { send: s.direct } }), FROM_ADDRESS: "Hone <hello@example.test>" }));
vi.mock("@/lib/email/send-studio-welcome", () => ({
  deliverStudioWelcome: async () => ((s.queueCalls += 1), s.queue),
  studioWelcomeDeps: () => ({}),
  welcomeRecipientAllowed: () => true,
}));
vi.mock("@/lib/onboarding/state", () => ({
  claimWelcomeEmailAttempt: async () => ((s.claims += 1), { attemptId: s.claims === 1 ? "attempt-1" : null, error: false }),
  recordWelcomeEmailResult: async (_a: unknown, _s: string, _id: string, status: string) => (s.recorded.push(status), { applied: true, error: false }),
}));
import { deliverRenewedOwnerWelcome } from "@/lib/email/send-welcome";

const send = () => deliverRenewedOwnerWelcome({} as never, {
  studioId: "studio-1", ownerDisplayName: "Ada", ownerEmail: "owner@example.test", studioName: "Example Studio", plan: null,
  invited: true, origin: "https://app.example.test",
});
beforeEach(() => {
  Object.assign(s, { queue: "none", queueCalls: 0, claims: 0, recorded: [] });
  s.direct.mockClear();
});

describe("the email for a renewed owner invitation", () => {
  it("nothing owed: sends once directly and records it", async () => {
    expect(await send()).toBe("sent");
    expect(s.direct).toHaveBeenCalledTimes(1);
    expect(s.recorded).toEqual(["sent"]);
  });
  it.each([["sent", "sent", "sent"], ["retry", "failed", "failed"], ["not_configured", "not_configured", "not_sent"]])(
    "owed in the queue (%s): the queue answers alone, with no direct second send",
    async (queue, result, recorded) => {
      s.queue = queue;
      expect(await send()).toBe(result);
      expect(s.direct).not.toHaveBeenCalled();
      expect(s.recorded).toEqual([recorded]);
    },
  );
});
