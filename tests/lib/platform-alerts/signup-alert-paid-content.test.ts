import { describe, expect, it, vi } from "vitest";
import {
  deliverOwnerSignupAlerts,
  sweepSignupAlerts,
  type SignupAlertClaim,
  type SignupAlertDeps,
  type SignupAlertMessage,
  type SignupAlertResult,
} from "@/lib/platform-alerts/signup-alert";

// HON-84 + HON-70: whichever path claims a studio's ONE signup email, a studio created by a paid signup is announced with the
// paid wording ("Paid Hone studio created"), and an invited owner's studio with the activation wording. deps.contentFor answers,
// per studio, the paid content (or null for a studio that is not a paid signup). Fake transport and store only.

const PAID = "5a0e4e1c-7b55-4d2b-9c43-1f1e2d3c4b5a";
const INVITED = "6b1f5f2d-8c66-4e3c-8d54-2a2f3e4d5c6b";
const paid: SignupAlertMessage = { subject: "Paid Hone studio created (Solo, 2026-12-05 14:00 UTC)", text: "Paid studio created: …" };
const claim = (studioId: string): SignupAlertClaim => ({ studioId, attemptId: "a-" + studioId, deliveryKey: "k-" + studioId });

function deps(contentFor: SignupAlertDeps["contentFor"]) {
  const finished: Array<[string, SignupAlertResult]> = [];
  const sent: Array<{ subject: string; key?: string }> = [];
  const dueQueue = [claim(PAID), claim(INVITED)];
  const d: SignupAlertDeps = {
    store: {
      claimForOwner: async () => [claim(PAID), claim(INVITED)],
      claimForStudio: async () => null,
      // Each owed studio is claimable once, in activation order, as 0413 hands them out (the sweep claims one at a time).
      claimDue: async (limit: number) => dueQueue.splice(0, limit),
      finish: async (c, r) => { finished.push([c.studioId, r]); },
    },
    transport: {
      emails: {
        send: async (p, o) => {
          sent.push({ subject: p.subject, key: o?.idempotencyKey });
          return { data: { id: "msg" }, error: null };
        },
      },
    },
    env: { SIGNUP_ALERT_RECIPIENTS: "signups@hone.test", NEXT_PUBLIC_APP_ORIGIN: "https://hone.care" },
    from: "Hone <hello@hone.test>",
    retry: { maxAttempts: 1, backoffMs: [0], budgetMs: 2_000, minAttemptMs: 1 },
    contentFor,
  };
  return { d, finished, sent };
}

describe.each([
  ["the daily sweep", (d: SignupAlertDeps) => sweepSignupAlerts(d, 10)],
  ["the activation path", (d: SignupAlertDeps) => deliverOwnerSignupAlerts("owner-1", d)],
])("%s", (_name, run) => {
  it("announces a paid studio with the paid wording and an invited owner's studio with the activation wording, once each", async () => {
    const contentFor = vi.fn(async (studio: string) => (studio === PAID ? paid : null));
    const { d, sent, finished } = deps(contentFor);
    expect(await run(d)).toEqual({ claimed: 2, sent: 2 });
    expect(sent.map((s) => s.subject)).toEqual([paid.subject, "[Hone] New studio owner activated"]);
    expect(sent.map((s) => s.key)).toEqual(["hone-studio-signup-k-" + PAID, "hone-studio-signup-k-" + INVITED]);
    expect(finished).toEqual([[PAID, "sent"], [INVITED, "sent"]]);
  });

  it("sends nothing for a studio whose content cannot be read, and leaves it owed (never the wrong wording)", async () => {
    const { d, sent, finished } = deps(async (studio) => {
      if (studio === PAID) throw new Error("db");
      return null;
    });
    expect(await run(d)).toEqual({ claimed: 2, sent: 1 });
    expect(sent.map((s) => s.subject)).toEqual(["[Hone] New studio owner activated"]);
    expect(finished).toEqual([[PAID, "pending"], [INVITED, "sent"]]);
  });

  it("without contentFor, keeps the activation wording (unchanged behaviour)", async () => {
    const { d, sent } = deps(undefined);
    await run(d);
    expect(sent.map((s) => s.subject)).toEqual(["[Hone] New studio owner activated", "[Hone] New studio owner activated"]);
  });
});
