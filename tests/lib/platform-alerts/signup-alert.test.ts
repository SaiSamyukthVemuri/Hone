import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  deliverOwnerSignupAlerts,
  deliverStudioSignupAlert,
  renderOwnerActivationAlert,
  sweepSignupAlerts,
  SIGNUP_SWEEP_SEND_MARGIN_MS,
  signupAlertIdempotencyKey,
  type SignupAlertClaim,
  type SignupAlertDeps,
  type SignupAlertResult,
  type SignupAlertStore,
} from "@/lib/platform-alerts/signup-alert";
import type { RetryPolicy } from "@/lib/platform-alerts/retry";

// HON-84 (5 Dec): EXACTLY ONE signup email per new studio. The once-per-studio guarantee is the database's (0413, proved in
// tests/db/owner-activation-alerts.db.test.ts and, end to end with this sender, tests/db/signup-alert-delivery.db.test.ts). This
// file proves what the sender does with a claim: the route it reads, the bytes it sends, the key it sends them under, and the
// outcome it records. Only test domains (.test) appear here; nothing is sent.

const RECIPIENT = "founder@hone.test";
const ENV = { SIGNUP_ALERT_RECIPIENTS: RECIPIENT, NEXT_PUBLIC_APP_ORIGIN: "https://hone.care" };
const FAST: RetryPolicy = { maxAttempts: 3, backoffMs: [0, 0], budgetMs: 2_000, minAttemptMs: 1 };
const STUDIO = "11111111-2222-4333-8444-555555555555";
const USER = "99999999-8888-4777-8666-555555555555";
const CLAIM: SignupAlertClaim = {
  studioId: STUDIO,
  attemptId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
  deliveryKey: "0f0f0f0f-1e1e-4d2d-8c3c-4b4b4b4b4b4b",
};

type Payload = { from: string; to: string[]; subject: string; text: string; html?: string };
type Sent = { payload: Payload; key: string | undefined };

function harness(opts: { claims?: SignupAlertClaim[]; answers?: Array<unknown>; claimThrows?: boolean } = {}) {
  const sent: Sent[] = [];
  const finished: Array<{ claim: SignupAlertClaim; result: SignupAlertResult }> = [];
  const claimForOwner = vi.fn(async (_userId: string) => {
    if (opts.claimThrows) throw new Error("store down");
    return opts.claims ?? [CLAIM];
  });
  const claimForStudio = vi.fn(async (_studioId: string) => {
    if (opts.claimThrows) throw new Error("store down");
    return (opts.claims ?? [CLAIM])[0] ?? null;
  });
  // The owed queue the sweep drains: each claim takes rows off it, so a row is claimed at most once, like the database.
  const due = [...(opts.claims ?? [CLAIM])];
  const claimDue = vi.fn(async (limit: number) => {
    if (opts.claimThrows) throw new Error("store down");
    return due.splice(0, limit);
  });
  const store: SignupAlertStore = {
    claimForOwner,
    claimForStudio,
    claimDue,
    finish: async (c, result) => {
      finished.push({ claim: c, result });
    },
  };
  const answers = [...(opts.answers ?? [{ data: { id: "msg_1" }, error: null }])];
  const transport = {
    emails: {
      send: async (payload: Payload, options?: { idempotencyKey?: string }) => {
        sent.push({ payload, key: options?.idempotencyKey });
        const next = answers.length > 1 ? answers.shift() : answers[0];
        if (next instanceof Error) throw next;
        return next as { data?: { id?: string } | null; error: { name?: string } | null };
      },
    },
  };
  const deps = (over: Partial<SignupAlertDeps> = {}): SignupAlertDeps => ({
    store,
    transport,
    env: ENV,
    from: "Hone <x@hone.test>",
    retry: FAST,
    ...over,
  });
  return { sent, finished, claimForOwner, claimForStudio, claimDue, store, transport, deps, due };
}

describe("routing decides whether anything is claimed", () => {
  it("with no signup list configured, nothing is claimed and nothing is sent (the alert stays owed)", async () => {
    const h = harness();
    expect(await deliverOwnerSignupAlerts(USER, h.deps({ env: {} }))).toEqual({ claimed: 0, sent: 0, skipped: "recipient_not_configured" });
    expect(await deliverStudioSignupAlert(STUDIO, h.deps({ env: {} }))).toEqual({ claimed: 0, sent: 0, skipped: "recipient_not_configured" });
    expect(h.claimForOwner).not.toHaveBeenCalled();
    expect(h.claimForStudio).not.toHaveBeenCalled();
    expect(h.sent).toEqual([]);
  });

  it("a malformed list is refused whole, before any claim", async () => {
    const h = harness();
    const r = await deliverOwnerSignupAlerts(USER, h.deps({ env: { SIGNUP_ALERT_RECIPIENTS: `${RECIPIENT}, not an address` } }));
    expect(r.skipped).toBe("recipient_not_allowlisted");
    expect(h.claimForOwner).not.toHaveBeenCalled();
  });

  it("never reads the ops or lead list", async () => {
    const h = harness();
    const env = { OPS_ALERT_EMAILS: "oncall@hone.test", LEAD_ALERT_RECIPIENTS: "growth@hone.test" };
    await deliverOwnerSignupAlerts(USER, h.deps({ env }));
    await deliverStudioSignupAlert(STUDIO, h.deps({ env }));
    expect(h.claimForOwner).not.toHaveBeenCalled();
    expect(h.claimForStudio).not.toHaveBeenCalled();
    expect(h.sent).toEqual([]);
  });

  it("with no transport, nothing is claimed", async () => {
    const h = harness();
    expect(await deliverOwnerSignupAlerts(USER, h.deps({ transport: null }))).toEqual({ claimed: 0, sent: 0, skipped: "no_transport" });
    expect(h.claimForOwner).not.toHaveBeenCalled();
  });
});

describe("one claim, one email", () => {
  it("the activation path claims for the signed-in owner and sends ONE email per claimed studio to the signup list", async () => {
    const h = harness();
    const r = await deliverOwnerSignupAlerts(USER, h.deps());
    expect(h.claimForOwner).toHaveBeenCalledWith(USER);
    expect(r).toEqual({ claimed: 1, sent: 1 });
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0].payload.to).toEqual([RECIPIENT]);
    expect(h.sent[0].payload.from).toBe("Hone <x@hone.test>");
    expect(h.sent[0].key).toBe(signupAlertIdempotencyKey(CLAIM.deliveryKey));
    expect(h.finished).toEqual([{ claim: CLAIM, result: "sent" }]);
  });

  it("the paid path claims the SAME per-studio record by studio, sends its own content to the SAME list under the SAME key", async () => {
    const h = harness();
    const paid = { subject: "Paid Hone studio created (Studio)", text: "Paid studio created", html: "<p>Paid studio created</p>" };
    const r = await deliverStudioSignupAlert(STUDIO, h.deps(), () => paid);
    expect(h.claimForStudio).toHaveBeenCalledWith(STUDIO);
    expect(r).toEqual({ claimed: 1, sent: 1 });
    expect(h.sent[0].payload).toMatchObject({ to: [RECIPIENT], subject: paid.subject, text: paid.text, html: paid.html });
    expect(h.sent[0].key).toBe(signupAlertIdempotencyKey(CLAIM.deliveryKey));
    expect(h.finished).toEqual([{ claim: CLAIM, result: "sent" }]);
  });

  it("nothing claimed (already announced by either path, or not an owner) sends nothing", async () => {
    const h = harness({ claims: [] });
    expect(await deliverOwnerSignupAlerts(USER, h.deps())).toEqual({ claimed: 0, sent: 0 });
    expect(await deliverStudioSignupAlert(STUDIO, h.deps())).toEqual({ claimed: 0, sent: 0 });
    expect(h.sent).toEqual([]);
    expect(h.finished).toEqual([]);
  });

  it("the idempotency key is the record's own random delivery key, never a studio or user id (#828 G-24)", () => {
    const key = signupAlertIdempotencyKey(CLAIM.deliveryKey);
    expect(key).toBe(`hone-studio-signup-${CLAIM.deliveryKey}`);
    expect(key).not.toContain(STUDIO);
    expect(key).not.toContain(USER);
  });
});

describe("content: a generic notice and the Admin studio list, nothing about the studio, owner or clients", () => {
  it("links to /admin/studios and carries no record id, owner address or studio name", async () => {
    const h = harness();
    await deliverOwnerSignupAlerts(USER, h.deps());
    const { subject, text } = h.sent[0].payload;
    expect(text).toContain("https://hone.care/admin/studios");
    expect(text).not.toMatch(/\/admin\/studios\/[^\s]/);
    for (const forbidden of [STUDIO, USER, CLAIM.attemptId, CLAIM.deliveryKey]) {
      expect(text).not.toContain(forbidden);
      expect(subject).not.toContain(forbidden);
    }
    expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    expect(`${subject}\n${text}`).not.toContain("@");
  });

  it("the activation email names itself, distinct from #1878's paid-studio wording", () => {
    const { subject } = renderOwnerActivationAlert(ENV);
    expect(subject).toBe("[Hone] New studio owner activated");
    expect(subject.toLowerCase()).not.toContain("paid");
  });

  it("a non-production deployment says so and links to its own Admin studio list", () => {
    const { subject, text } = renderOwnerActivationAlert({ NEXT_PUBLIC_APP_ORIGIN: "https://staging.hone.example" });
    expect(subject).toBe("[Hone STAGING TEST] New studio owner activated");
    expect(text).toContain("STAGING / TEST");
    expect(text).toContain("https://staging.hone.example/admin/studios");
    expect(text).not.toContain("https://hone.care/admin/studios");
  });

  it("with no origin configured, keeps the production wording and link", () => {
    const { subject, text } = renderOwnerActivationAlert({});
    expect(subject).toBe("[Hone] New studio owner activated");
    expect(text).toContain("https://hone.care/admin/studios");
  });
});

describe("bounded retry and the recorded outcome", () => {
  it("retries a thrown send with the SAME bytes under the SAME key, and records sent once accepted", async () => {
    const h = harness({ answers: [new Error("socket hang up"), { data: { id: "msg_2" }, error: null }] });
    const r = await deliverOwnerSignupAlerts(USER, h.deps());
    expect(h.sent).toHaveLength(2);
    expect(h.sent[1].payload).toBe(h.sent[0].payload);
    expect(h.sent[1].key).toBe(h.sent[0].key);
    expect(r.sent).toBe(1);
    expect(h.finished).toEqual([{ claim: CLAIM, result: "sent" }]);
  });

  it("an attempt that may have been accepted is recorded unconfirmed (final: never re-sent, so never twice)", async () => {
    const h = harness({ answers: [new Error("timeout"), { data: null, error: { name: "rate_limit_exceeded" } }] });
    await deliverOwnerSignupAlerts(USER, h.deps());
    expect(h.finished).toEqual([{ claim: CLAIM, result: "unconfirmed" }]);
  });

  it("a refusal the same request would meet again is recorded failed", async () => {
    const h = harness({ answers: [{ data: null, error: { name: "validation_error" } }] });
    await deliverOwnerSignupAlerts(USER, h.deps());
    expect(h.sent).toHaveLength(1);
    expect(h.finished).toEqual([{ claim: CLAIM, result: "failed" }]);
  });

  it("a refusal that may pass later (rate limited every time) goes back to pending", async () => {
    const h = harness({ answers: [{ data: null, error: { name: "rate_limit_exceeded" } }] });
    await deliverStudioSignupAlert(STUDIO, h.deps());
    expect(h.sent).toHaveLength(3);
    expect(h.finished).toEqual([{ claim: CLAIM, result: "pending" }]);
  });

  it("never throws: a store failure sends nothing, and a failing finish does not undo a send", async () => {
    const down = harness({ claimThrows: true });
    await expect(deliverOwnerSignupAlerts(USER, down.deps())).resolves.toEqual({ claimed: 0, sent: 0, skipped: "store_unavailable" });
    await expect(deliverStudioSignupAlert(STUDIO, down.deps())).resolves.toEqual({ claimed: 0, sent: 0, skipped: "store_unavailable" });
    expect(down.sent).toEqual([]);

    const h = harness();
    h.store.finish = async () => {
      throw new Error("finish down");
    };
    await expect(deliverOwnerSignupAlerts(USER, h.deps())).resolves.toEqual({ claimed: 1, sent: 1 });
  });

  it("a renderer that throws sends nothing and returns the claim to pending", async () => {
    const h = harness();
    const r = await deliverStudioSignupAlert(STUDIO, h.deps(), () => {
      throw new Error("bad plan");
    });
    expect(r).toEqual({ claimed: 1, sent: 0 });
    expect(h.sent).toEqual([]);
    expect(h.finished).toEqual([{ claim: CLAIM, result: "pending" }]);
  });
});

describe("the recovery sweep (Codex P2 on #1955: an owed alert must not stay owed forever)", () => {
  const second: SignupAlertClaim = { studioId: "22222222-2222-4333-8444-555555555555", attemptId: "bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee", deliveryKey: "1f1f1f1f-1e1e-4d2d-8c3c-4b4b4b4b4b4b" };

  it("sends every owed alert it claims, one email each, under each record's own key", async () => {
    const h = harness({ claims: [CLAIM, second] });
    const r = await sweepSignupAlerts(h.deps(), 10);
    // One row per claim, so a run that stops early never leaves a claimed row unsent.
    expect(h.claimDue.mock.calls.every(([n]) => n === 1)).toBe(true);
    expect(r).toEqual({ claimed: 2, sent: 2 });
    expect(h.sent.map((s) => s.key)).toEqual([signupAlertIdempotencyKey(CLAIM.deliveryKey), signupAlertIdempotencyKey(second.deliveryKey)]);
    expect(h.finished.map((f) => f.result)).toEqual(["sent", "sent"]);
  });

  // Seen on a real database: with some query plans 0413's claim_due_signup_alerts(1) marks every owed row and returns them all.
  it("sends each owed alert once even when one claim hands out every row", async () => {
    const h = harness({ claims: [CLAIM, second] });
    h.store.claimDue = async () => h.due.splice(0);
    const finish = h.store.finish;
    h.store.finish = async (c, result) => {
      await finish(c, result);
      if (result === "pending") h.due.push(c);
    };
    expect(await sweepSignupAlerts(h.deps(), 10)).toEqual({ claimed: 2, sent: 2 });
    expect(h.sent.map((s) => s.key)).toEqual([signupAlertIdempotencyKey(CLAIM.deliveryKey), signupAlertIdempotencyKey(second.deliveryKey)]);
    expect(h.due).toEqual([]);
  });

  it("releases what one oversized claim hands out beyond the limit, so those alerts stay owed", async () => {
    const h = harness({ claims: [CLAIM, second] });
    h.store.claimDue = async () => h.due.splice(0);
    expect(await sweepSignupAlerts(h.deps(), 1)).toEqual({ claimed: 1, sent: 1 });
    expect(h.finished).toEqual([{ claim: CLAIM, result: "sent" }, { claim: second, result: "pending" }]);
  });

  it("claims nothing while the list is unconfigured or there is no transport, so the alerts stay owed", async () => {
    const h = harness();
    expect(await sweepSignupAlerts(h.deps({ env: {} }), 10)).toEqual({ claimed: 0, sent: 0, skipped: "recipient_not_configured" });
    expect(await sweepSignupAlerts(h.deps({ transport: null }), 10)).toEqual({ claimed: 0, sent: 0, skipped: "no_transport" });
    expect(h.claimDue).not.toHaveBeenCalled();
  });

  it("a store failure is reported, never thrown", async () => {
    const h = harness({ claimThrows: true });
    await expect(sweepSignupAlerts(h.deps(), 10)).resolves.toEqual({ claimed: 0, sent: 0, skipped: "store_unavailable" });
  });
});

describe("contentFor: a studio's own wording hook (#1878 supplies it for paid signups)", () => {
  it("absent: the activation and sweep paths send the activation wording, exactly as before", async () => {
    const h = harness();
    await deliverOwnerSignupAlerts(USER, h.deps());
    await sweepSignupAlerts(h.deps(), 5);
    expect(h.sent.map((s) => s.payload.subject)).toEqual(["[Hone] New studio owner activated", "[Hone] New studio owner activated"]);
  });

  it("null for a studio: the activation wording; a message: that message, under the same key", async () => {
    const paid = { subject: "Paid Hone studio created (Studio)", text: "Paid studio created" };
    const h = harness();
    await deliverOwnerSignupAlerts(USER, h.deps({ contentFor: async () => null }));
    await sweepSignupAlerts(h.deps({ contentFor: async (studio) => (studio === STUDIO ? paid : null) }), 5);
    expect(h.sent.map((s) => s.payload.subject)).toEqual(["[Hone] New studio owner activated", paid.subject]);
    expect(h.sent[1].key).toBe(signupAlertIdempotencyKey(CLAIM.deliveryKey));
  });

  it("a throwing contentFor sends nothing and leaves the studio pending (never the wrong wording)", async () => {
    const h = harness();
    const deps = h.deps({ contentFor: async () => { throw new Error("read failed"); } });
    expect(await deliverOwnerSignupAlerts(USER, deps)).toEqual({ claimed: 1, sent: 0 });
    expect(await sweepSignupAlerts(deps, 5)).toEqual({ claimed: 1, sent: 0 });
    expect(h.sent).toEqual([]);
    expect(h.finished).toEqual([{ claim: CLAIM, result: "pending" }, { claim: CLAIM, result: "pending" }]);
  });
});

describe("the sweep stays inside the cron's execution budget (Codex P2 on #1955)", () => {
  const rows = Array.from({ length: 5 }, (_, i) => ({
    studioId: `0000000${i}-2222-4333-8444-555555555555`,
    attemptId: `a000000${i}-bbbb-4ccc-8ddd-eeeeeeeeeeee`,
    deliveryKey: `d000000${i}-1e1e-4d2d-8c3c-4b4b4b4b4b4b`,
  }));
  // A fake clock that each send advances by 3 s, the retry budget being 2 s (FAST) plus the margin.
  function clocked() {
    let t = 1_000_000;
    const h = harness({ claims: rows });
    const send = h.transport.emails.send;
    h.transport.emails.send = async (...args: Parameters<typeof send>) => {
      t += 3_000;
      return send(...args);
    };
    return { h, now: () => t, start: t };
  }

  it("stops claiming once less than one send's worst case remains, and leaves the rest unclaimed and owed", async () => {
    const { h, now, start } = clocked();
    const worst = FAST.budgetMs + SIGNUP_SWEEP_SEND_MARGIN_MS;
    // Room for exactly two sends: after two, less than one worst case remains.
    const r = await sweepSignupAlerts(h.deps(), 25, { deadlineMs: start + 2 * 3_000 + worst - 1, now });
    expect(r).toEqual({ claimed: 2, sent: 2, stoppedAtDeadline: true });
    expect(h.claimDue).toHaveBeenCalledTimes(2);
    expect(h.due).toHaveLength(3); // never claimed, still owed for the next run
    expect(h.finished.map((f) => f.result)).toEqual(["sent", "sent"]);
  });

  it("with no time for even one send, claims nothing", async () => {
    const { h, now, start } = clocked();
    expect(await sweepSignupAlerts(h.deps(), 25, { deadlineMs: start + 100, now })).toEqual({ claimed: 0, sent: 0, stoppedAtDeadline: true });
    expect(h.claimDue).not.toHaveBeenCalled();
    expect(h.due).toHaveLength(5);
  });

  it("without a deadline it drains up to the limit, as before", async () => {
    const { h } = clocked();
    expect(await sweepSignupAlerts(h.deps(), 3)).toEqual({ claimed: 3, sent: 3 });
    expect(h.due).toHaveLength(2);
  });

  it("a studio that comes back in the same run (refused, owed again) is released and the run ends, never a loop", async () => {
    const h = harness({ answers: [{ data: null, error: { name: "rate_limit_exceeded" } }] });
    // The refused row returns to the queue, as the database would hand it out again.
    const finish = h.store.finish;
    h.store.finish = async (c, result) => {
      await finish(c, result);
      if (result === "pending") h.due.push(c);
    };
    const r = await sweepSignupAlerts(h.deps(), 25);
    expect(r).toEqual({ claimed: 1, sent: 0 });
    expect(h.claimDue).toHaveBeenCalledTimes(2);
    expect(h.finished.map((f) => f.result)).toEqual(["pending", "pending"]);
  });
});

describe("module posture", () => {
  const src = readFileSync(path.resolve(__dirname, "../../../lib/platform-alerts/signup-alert.ts"), "utf8");
  it("reads no process.env and imports no ops alert writer (callers pass the env)", () => {
    expect(src).not.toMatch(/process\.env/);
    expect(src).not.toMatch(/from "@\/lib\/ops\/alerts"/);
  });
  it("logs no address: it never passes recipients to a console call", () => {
    expect(src).not.toMatch(/console\.\w+\([^)]*recipients/);
  });
});
