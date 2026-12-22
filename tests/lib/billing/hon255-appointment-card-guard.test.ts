import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  errors: {} as Record<string, unknown>,
  rpcCalls: [] as string[],
}));

function fakeClient() {
  return {
    from(table: string) {
      const preds: Array<(r: Row) => boolean> = [];
      const q: Record<string, unknown> = {};
      const result = () =>
        db.errors[table]
          ? { data: null, error: db.errors[table] }
          : { data: (db.tables[table] ?? []).filter((r) => preds.every((p) => p(r))), error: null };
      q.select = () => q;
      q.order = () => q;
      q.limit = () => q;
      q.eq = (c: string, v: unknown) => (preds.push((r) => r[c] === v), q);
      q.in = (c: string, vs: unknown[]) => (preds.push((r) => vs.includes(r[c])), q);
      q.is = (c: string, v: unknown) => (preds.push((r) => (v === null ? r[c] == null : r[c] === v)), q);
      q.maybeSingle = async () => {
        const { data, error } = result();
        return { data: data?.[0] ?? null, error };
      };
      q.then = (res: (v: unknown) => unknown) => res(result());
      return q;
    },
    rpc: async (name: string) => {
      db.rpcCalls.push(name);
      return { data: null, error: null };
    },
  };
}

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => fakeClient() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fakeClient() }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({
    practitioner: { id: "p1", role: "owner", active: true },
    studio: { id: "studio-1" },
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));

import {
  CARD_MONEY_ELSEWHERE_ERROR,
  CHART_HOLDS_CARD_MONEY_ERROR,
  checkAppointmentCardMoney,
  checkChartCardMoney,
} from "@/lib/billing/appointment-card-guard";
import { softDeleteSessionAction } from "@/app/(app)/clients/[id]/sessions/[sessionId]/actions";

const STUDIO = "studio-1";
const VISIT = "visit-1";

function attempt(over: Row): Row {
  return {
    id: "att-old",
    studio_id: STUDIO,
    charge_reason: "session_payment",
    appointment_id: VISIT,
    session_id: "chart-old",
    status: "succeeded",
    stripe_livemode: true,
    stripe_payment_intent_id: "pi_1",
    charged_at: "2026-12-01T15:00:00.000Z",
    refund_status: null,
    refund_amount_cents: null,
    amount_cents: 12000,
    visit_bill_id: null,
    ...over,
  };
}

function deletedPaidChartThenNewChart(attempts: Row[] = [attempt({})]) {
  db.errors = {};
  db.rpcCalls = [];
  db.tables = {
    sessions: [
      { id: "chart-old", studio_id: STUDIO, client_id: "c1", appointment_id: VISIT, deleted_at: "2026-12-02T10:00:00.000Z" },
      { id: "chart-new", studio_id: STUDIO, client_id: "c1", appointment_id: VISIT, deleted_at: null },
    ],
    payment_charge_attempts: attempts,
  };
}

const prepareOnNewChart = (livemode = true) =>
  checkAppointmentCardMoney({ studioId: STUDIO, appointmentId: VISIT, sessionId: "chart-new", livemode, countPrepared: true });

beforeEach(() => deletedPaidChartThenNewChart());

describe("HON-255 item 1: one card charge per ordinary visit, whatever chart it hangs off", () => {
  it("a paid chart was deleted, then a new chart opened: a second card charge is refused", async () => {
    expect(await prepareOnNewChart()).toBe("card_money_elsewhere");
  });

  it("an older attempt that carries no appointment id is still found through its deleted chart", async () => {
    deletedPaidChartThenNewChart([attempt({ appointment_id: null })]);
    expect(await prepareOnNewChart()).toBe("card_money_elsewhere");
  });

  it("a charge still in flight, or one partly refunded, also refuses", async () => {
    deletedPaidChartThenNewChart([attempt({ status: "pending_stripe" })]);
    expect(await prepareOnNewChart()).toBe("card_money_elsewhere");
    deletedPaidChartThenNewChart([attempt({ refund_status: "succeeded", refund_amount_cents: 5000 })]);
    expect(await prepareOnNewChart()).toBe("card_money_elsewhere");
  });

  it("a first charge refunded in full is allowed", async () => {
    deletedPaidChartThenNewChart([attempt({ refund_status: "succeeded", refund_amount_cents: 12000 })]);
    expect(await prepareOnNewChart()).toBe("clear");
  });

  it("a failed or cancelled first attempt is allowed", async () => {
    deletedPaidChartThenNewChart([attempt({ status: "failed" }), attempt({ id: "att-2", status: "canceled" })]);
    expect(await prepareOnNewChart()).toBe("clear");
  });

  it("a split-bill visit's card money follows the bill's own balance rule, so this guard lets it through", async () => {
    deletedPaidChartThenNewChart([attempt({ visit_bill_id: "bill-1" })]);
    expect(await prepareOnNewChart()).toBe("clear");
  });

  it("a prepared, never-sent attempt on another chart blocks a new prepare, but not the execute step", async () => {
    deletedPaidChartThenNewChart([attempt({ status: "ready", stripe_payment_intent_id: null, charged_at: null })]);
    expect(await prepareOnNewChart()).toBe("card_money_elsewhere");
    expect(
      await checkAppointmentCardMoney({ studioId: STUDIO, appointmentId: VISIT, sessionId: "chart-new", livemode: true, countPrepared: false, excludeAttemptId: "att-new" }),
    ).toBe("clear");
    deletedPaidChartThenNewChart([attempt({ status: "ready", stripe_payment_intent_id: "pi_sent", charged_at: null })]);
    expect(
      await checkAppointmentCardMoney({ studioId: STUDIO, appointmentId: VISIT, sessionId: "chart-new", livemode: true, countPrepared: false, excludeAttemptId: "att-new" }),
    ).toBe("card_money_elsewhere");
  });

  it("the attempt being run, and attempts on the same chart, are not counted against it", async () => {
    deletedPaidChartThenNewChart([attempt({ id: "att-new", session_id: "chart-new", status: "pending_stripe" })]);
    expect(
      await checkAppointmentCardMoney({ studioId: STUDIO, appointmentId: VISIT, sessionId: "chart-new", livemode: true, countPrepared: false, excludeAttemptId: "att-new" }),
    ).toBe("clear");
  });

  it("test-mode money never blocks a live charge; live money blocks a test charge", async () => {
    deletedPaidChartThenNewChart([attempt({ stripe_livemode: false })]);
    expect(await prepareOnNewChart(true)).toBe("clear");
    deletedPaidChartThenNewChart([attempt({ stripe_livemode: true })]);
    expect(await prepareOnNewChart(false)).toBe("card_money_elsewhere");
  });

  it("another studio's or another visit's money is never read", async () => {
    deletedPaidChartThenNewChart([attempt({ studio_id: "studio-2" }), attempt({ id: "att-x", appointment_id: "visit-2", session_id: "chart-x" })]);
    expect(await prepareOnNewChart()).toBe("clear");
  });

  it("any failed read refuses", async () => {
    for (const table of ["sessions", "payment_charge_attempts"]) {
      deletedPaidChartThenNewChart([]);
      db.errors = { [table]: { code: "57014" } };
      expect(await prepareOnNewChart(), table).toBe("unavailable");
    }
  });
});

describe("HON-255 item 1: the guard runs in prepare and again right before the claim", () => {
  const PREPARE = readFileSync(path.resolve(__dirname, "../../../app/(app)/clients/[id]/sessions/[sessionId]/payment-actions.ts"), "utf8");
  const EXECUTE = readFileSync(path.resolve(__dirname, "../../../lib/billing/session-payment-charge.ts"), "utf8");

  it("prepare checks after the settlement refusal and before the attempt insert, and refuses on anything but clear", () => {
    const settled = PREPARE.indexOf("SETTLED_EXTERNALLY_ERROR,");
    const guard = PREPARE.indexOf("checkAppointmentCardMoney({");
    const insert = PREPARE.indexOf('.from("payment_charge_attempts")');
    expect(settled).toBeGreaterThan(-1);
    expect(guard).toBeGreaterThan(settled);
    expect(insert).toBeGreaterThan(guard);
    expect(PREPARE.slice(guard, guard + 400)).toMatch(/countPrepared: true[\s\S]*if \(cardGuard !== "clear"\)/);
  });

  it("execute checks a new session payment just before claim_session_payment_charge_attempt, excluding itself", () => {
    const guard = EXECUTE.indexOf("checkAppointmentCardMoney({");
    const claim = EXECUTE.indexOf('"claim_session_payment_charge_attempt"');
    expect(guard).toBeGreaterThan(-1);
    expect(claim).toBeGreaterThan(guard);
    const block = EXECUTE.slice(guard - 300, guard + 500);
    expect(block).toMatch(/countryCheckedBeforeClaim && attemptRow\.charge_reason === "session_payment"/);
    expect(block).toMatch(/excludeAttemptId: attemptRow\.id/);
    expect(block).toMatch(/if \(cardGuard !== "clear"\)[\s\S]*outcome: "blocked"/);
    expect(EXECUTE.slice(guard, claim)).not.toMatch(/paymentIntents\./);
  });

  it("the refusal reads as a plain sentence", () => {
    expect(CARD_MONEY_ELSEWHERE_ERROR).toMatch(/already has a card payment/);
  });
});

describe("HON-255 item 3: a chart that holds card money cannot be deleted", () => {
  const form = (sessionId: string) => {
    const f = new FormData();
    f.set("session_id", sessionId);
    f.set("client_id", "c1");
    f.set("delete_reason", "Opened by mistake from checkout");
    return f;
  };
  const chart = (attempts: Row[]) => {
    deletedPaidChartThenNewChart(attempts);
    db.tables.sessions = [{ id: "chart-1", studio_id: STUDIO, client_id: "c1", appointment_id: VISIT, deleted_at: null }];
  };

  it("a paid chart is refused in plain words, and soft_delete_session is never called", async () => {
    chart([attempt({ session_id: "chart-1" })]);
    const r = await softDeleteSessionAction(form("chart-1"));
    expect(r).toMatchObject({ ok: false, error: CHART_HOLDS_CARD_MONEY_ERROR });
    expect(db.rpcCalls).not.toContain("soft_delete_session");
  });

  it("a charge in flight or a prepared payment is refused too", async () => {
    for (const status of ["pending_stripe", "ready"]) {
      chart([attempt({ session_id: "chart-1", status, stripe_payment_intent_id: null, charged_at: null })]);
      expect(await checkChartCardMoney({ studioId: STUDIO, sessionId: "chart-1" }), status).toBe("holds_card_money");
    }
  });

  it("a fully refunded or failed charge does not block the delete", async () => {
    chart([attempt({ session_id: "chart-1", refund_status: "succeeded", refund_amount_cents: 12000 }), attempt({ id: "a2", session_id: "chart-1", status: "failed" })]);
    await softDeleteSessionAction(form("chart-1"));
    expect(db.rpcCalls).toContain("soft_delete_session");
  });

  it("an empty chart is deleted as before", async () => {
    chart([]);
    await softDeleteSessionAction(form("chart-1"));
    expect(db.rpcCalls).toContain("soft_delete_session");
  });

  const hoursAgo = (h: number) => new Date(Date.now() - h * 60 * 60 * 1000).toISOString();
  const prepared = (createdAt: string, over: Row = {}) =>
    attempt({ session_id: "chart-1", status: "ready", stripe_payment_intent_id: null, charged_at: null, created_at: createdAt, ...over });

  it("a preparation shown as expired (over 24 hours, never sent) no longer blocks the delete, and the check writes nothing", async () => {
    const stale = prepared(hoursAgo(25));
    chart([stale]);
    const r = await softDeleteSessionAction(form("chart-1"));
    expect(r).not.toMatchObject({ ok: false });
    expect(db.rpcCalls).toContain("soft_delete_session");
    expect(stale.status).toBe("ready");
  });

  it("a preparation still inside its 24 hours keeps blocking the delete", async () => {
    chart([prepared(hoursAgo(1))]);
    const r = await softDeleteSessionAction(form("chart-1"));
    expect(r).toMatchObject({ ok: false, error: CHART_HOLDS_CARD_MONEY_ERROR });
    expect(db.rpcCalls).not.toContain("soft_delete_session");
  });

  it("an old ready row that already reached Stripe keeps blocking the delete", async () => {
    chart([prepared(hoursAgo(25), { stripe_payment_intent_id: "pi_9" })]);
    const r = await softDeleteSessionAction(form("chart-1"));
    expect(r).toMatchObject({ ok: false, error: CHART_HOLDS_CARD_MONEY_ERROR });
    expect(db.rpcCalls).not.toContain("soft_delete_session");
  });

  it("when the payments cannot be read, nothing is deleted", async () => {
    chart([]);
    db.errors = { payment_charge_attempts: { code: "57014" } };
    const r = await softDeleteSessionAction(form("chart-1"));
    expect(r).toMatchObject({ ok: false });
    expect(db.rpcCalls).not.toContain("soft_delete_session");
  });
});
