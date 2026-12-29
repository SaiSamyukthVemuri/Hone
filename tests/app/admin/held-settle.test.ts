import { replayPair } from "../../helpers/replay";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ATTEMPT = "11111111-1111-4111-8111-111111111111", USER = "22222222-2222-4222-8222-222222222222", STUDIO = "33333333-3333-4333-8333-333333333333";
const h = vi.hoisted(() => ({
  user: null as { id: string; email: string } | null, resolved: "bound_existing" as string | Error, recorded: true as boolean | Error,
  status: "active", refunded: true, held: true, target: null as string | null, logs: true,
  calls: [] as [string, Record<string, unknown>][], audit: [] as Record<string, unknown>[], auditDown: false,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock("@/lib/admin", () => ({ isAdmin: (user: { email: string }) => user.email === "operator@example.test" }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser: async () => ({ data: { user: h.user } }) } }) }));
vi.mock("@/lib/audit/admin-actions", () => ({ logAdminAction: async (row: Record<string, unknown>) => { h.audit.push(row); return h.logs; } }));
vi.mock("@/lib/admin/console-reads", () => ({
  readHeldPurchases: async () => h.held ? [{ id: ATTEMPT, heldAt: "2026-12-20T00:00:00Z", reason: "ambiguous_studio", plan: "solo", studioName: "Example", ownerEmail: "b_yer@example.test", targetStudioId: h.target, customer: "cus_held", subscription: "sub_held" }] : [],
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      h.calls.push([fn, args]);
      const answer = fn === "resolve_held_hone_signup" ? h.resolved : h.recorded;
      if (answer === "bound_existing") h.resolved = "refused";
      return answer instanceof Error ? { data: null, error: answer } : { data: answer, error: null };
    },
    from: (table: string) => {
      expect(table).toBe("admin_action_events");
      const q = { select: () => q, eq: () => q, order: () => q, range: async () => h.auditDown ? { data: null, error: { message: "down" } } : { data: h.audit.map((row, i) => ({ id: String(i), target_id: row.targetId, studio_id: row.studioId ?? null, outcome: row.outcome, metadata: row.metadata, created_at: new Date(i * 60_000).toISOString() })).reverse(), error: null } };
      return q;
    },
  }),
}));
vi.mock("@/lib/subscriptions/billing-client", () => {
  const sub = () => ({ id: "sub_held", status: h.status, customer: "cus_held", livemode: false, cancel_at: null, cancel_at_period_end: false, metadata: { hone_attempt_id: ATTEMPT, hone_user_id: USER }, items: [{ current_period_end: 1_800_000_000 }] });
  return { createBillingStripeClient: () => ({ retrieveSubscription: async () => sub(), subscriptionsOfAttempt: async () => [sub()], releasePayments: async () => { if (!h.refunded) throw new Error("Collection is not fully refunded"); return []; } }) };
});

const { settleHeldAction, recordHeldAgainAction } = await import("@/app/admin/subscriptions/actions");
const { HeldSettle } = await import("@/app/admin/subscriptions/held-settle");
const { HeldRecord } = await import("@/app/admin/subscriptions/held-settle");
const { studiosToLink, readUnfinishedHeld } = await import("@/lib/admin/held");
const { createAdminClient } = await import("@/lib/supabase/admin-server");
const unfinished = (held: unknown[] = []) => readUnfinishedHeld(createAdminClient() as never, held as never);
const { heldAnswerText } = await import("@/lib/admin/held-choices");
const ask = (over: Partial<Parameters<typeof settleHeldAction>[0]> = {}) => settleHeldAction({ attempt: ATTEMPT, choice: "link", studio: STUDIO, reason: "The buyer named this studio", ...over });
const commands = () => h.calls.map(([fn]) => fn);

beforeEach(() => {
  vi.stubEnv("HONE_BILLING_STRIPE_SECRET_KEY", "sk_test_example");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  Object.assign(h, { user: { id: USER, email: "operator@example.test" }, resolved: "bound_existing", recorded: true, status: "active", refunded: true, held: true, target: null, logs: true, calls: [], audit: [], auditDown: false });
});

describe("settling a payment on hold from Admin", () => {
  it("links the studio with the existing command, then records the state at Stripe, in the operator's name", async () => {
    expect(await ask()).toEqual({ status: "linked", recorded: true });
    expect(h.calls[0]).toEqual(["resolve_held_hone_signup", { p_attempt: ATTEMPT, p_action: "bind", p_studio: STUDIO, p_actor: "operator@example.test" }]);
    expect(commands()).toEqual(["resolve_held_hone_signup", "record_hone_cancel_schedule"]);
    expect(h.audit.map((row) => row.outcome)).toEqual(["started", "succeeded"]);
    expect(h.audit[0].metadata).toMatchObject({ choice: "link", reason: "The buyer named this studio" });
  });

  it("opens a new studio without passing a studio along", async () => {
    h.resolved = "provisioned";
    expect(await ask({ choice: "new" })).toEqual({ status: "opened", recorded: true });
    expect(h.calls[0][1]).toMatchObject({ p_action: "new_studio", p_studio: null });
  });

  it("closes it only after Stripe shows it canceled and refunded in full, and gives no money back itself", async () => {
    h.resolved = "released";
    expect(await ask({ choice: "release" })).toEqual({ status: "still_running" });
    h.status = "canceled"; h.refunded = false;
    expect(await ask({ choice: "release" })).toEqual({ status: "not_given_back" });
    expect(h.calls).toEqual([]);
    h.refunded = true;
    expect(await ask({ choice: "release" })).toEqual({ status: "released", recorded: true });
    expect(commands()).toEqual(["resolve_held_hone_signup"]);
  });

  it("gives no studio for a subscription that was canceled", async () => {
    h.status = "canceled";
    expect(await ask()).toEqual({ status: "already_canceled" });
    expect(h.calls).toEqual([]);
  });

  it("says that it was settled when only the last part failed, and can repeat just that part", async () => {
    h.recorded = new Error("no answer");
    const answer = await ask();
    expect(answer).toEqual({ status: "linked", recorded: false });
    expect(heldAnswerText(answer)).toMatch(/^Linked\..*Try that part again\.$/);
    h.recorded = true; h.calls = [];
    expect(await recordHeldAgainAction(ATTEMPT)).toEqual({ status: "recorded", recorded: true });
    expect(commands()).toEqual(["record_hone_cancel_schedule"]);
  });

  it("a failed last part is a failure in the audit list, stays listed after a reload, and leaves the list once repaired", async () => {
    h.recorded = new Error("no answer");
    await ask();
    h.held = false;
    expect(h.audit.map((row) => row.outcome)).toEqual(["started", "failed"]);
    expect(await unfinished()).toEqual([expect.objectContaining({ attempt: ATTEMPT, name: "Example", studioId: STUDIO })]);
    await recordHeldAgainAction(ATTEMPT);
    expect(h.audit.at(-1)?.outcome).toBe("failed");
    expect(await unfinished()).toEqual([expect.objectContaining({ attempt: ATTEMPT, name: "Example" })]);
    h.recorded = true;
    await recordHeldAgainAction(ATTEMPT);
    expect(h.audit.at(-1)?.outcome).toBe("succeeded");
    expect(await unfinished()).toEqual([]);
  });

  it("also lists one whose answer was lost, but none that is still on hold, was refused or was closed", async () => {
    const started = { targetId: ATTEMPT, outcome: "started", metadata: { choice: "link", name: "Example" } };
    h.audit = [started];
    expect(await unfinished()).toHaveLength(1);
    expect(await unfinished([{ id: ATTEMPT }])).toEqual([]);
    h.audit = [started, { ...started, outcome: "failed" }];
    expect(await unfinished()).toEqual([]);
    h.audit = [{ ...started, metadata: { choice: "release" } }];
    expect(await unfinished()).toEqual([]);
    h.auditDown = true;
    expect(await unfinished()).toBeNull();
    expect(renderToStaticMarkup(createElement(HeldRecord, { attempt: ATTEMPT }))).toContain("Try again");
  });

  it("changes nothing when refused, already settled, not written down or badly asked", async () => {
    h.resolved = "refused";
    expect(await ask()).toEqual({ status: "refused" });
    h.calls = [];
    h.held = false;
    expect(await ask()).toEqual({ status: "gone" });
    h.held = true; h.logs = false;
    expect(await ask()).toEqual({ status: "unread" });
    for (const bad of [{ reason: " " }, { studio: null }, { attempt: "x" }, { choice: "refund" as never }]) expect(await ask(bad)).toEqual({ status: "invalid" });
    vi.stubEnv("HONE_BILLING_STRIPE_SECRET_KEY", "");
    expect(await ask()).toEqual({ status: "no_key" });
    expect(h.calls).toEqual([]);
  });

  it("refuses anybody who is not an operator", async () => {
    h.user = { id: USER, email: "owner@example.test" };
    await expect(ask()).rejects.toThrow("Not authorized.");
    await expect(recordHeldAgainAction(ATTEMPT)).rejects.toThrow("Not authorized.");
    expect(h.calls).toEqual([]);
  });

  it("offers a new studio only to a first purchase, and linking only when there is a studio", () => {
    const html = (existing: boolean, studios: { id: string; name: string }[]) => renderToStaticMarkup(createElement(HeldSettle, { attempt: ATTEMPT, studios, existing }));
    expect(html(true, [{ id: STUDIO, name: "Example" }])).not.toContain("Open a new studio");
    expect(html(false, [])).not.toContain("Link it to a studio");
    expect(html(false, [])).toContain("Open a new studio");
  });

  it("lists the buyer's own studios, with the address taken literally", async () => {
    const asked: string[] = [];
    const admin = { from: () => { const q = { select: () => q, eq: () => q, ilike: (_: string, value: string) => { asked.push(value); return q; }, limit: async () => ({ data: [{ studio_id: STUDIO }], error: null }) }; return q; } };
    const held = { targetStudioId: null, ownerEmail: "b_yer@example.test" } as never;
    expect(await studiosToLink(admin as never, held)).toEqual([STUDIO]);
    expect(asked).toEqual(["b\\_yer@example.test", "b\\_yer@example.test"]);
  });
});

it("[seed 6727] only the successful binding records a cancellation schedule", async () => {
  h.resolved = "bound_existing";
  const pair = await replayPair(() => ask());
  expect(pair.map(result => result.status).sort()).toEqual(["linked", "refused"]);
  expect(commands().filter(name => name === "record_hone_cancel_schedule")).toHaveLength(1);
});

it("[seed 6728] concurrent schedule repair targets the same purchase without another binding", async () => {
  const pair = await replayPair(() => recordHeldAgainAction(ATTEMPT));
  expect(pair.map(result => result.status)).toEqual(["recorded", "recorded"]);
  expect(commands()).toEqual(["record_hone_cancel_schedule", "record_hone_cancel_schedule"]);
  expect(h.calls[0]).toEqual(h.calls[1]);
});
