import { beforeEach, describe, expect, it, vi } from "vitest";

// HON-206 slice 1: "Change amount" on a prepared (ready) session payment.
// The real server action runs against an admin-client stub that EVALUATES the
// update's filters against one seeded attempt row, so a refusal here is the
// filter actually excluding the row, not a filter merely being spelled.

const identity = {
  practitioner: { id: "prac-1", role: "owner" as string, active: true },
  studio: { id: "studio-1", timezone: "America/Toronto" },
  refusal: null as Error | null,
};

vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => {
    if (identity.refusal) throw identity.refusal;
    return { practitioner: identity.practitioner, studio: identity.studio };
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/analytics/server", () => ({ captureServerEvent: async () => {} }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false }));

type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({
  row: null as Record<string, unknown> | null,
  updates: [] as Array<{ table: string; payload: Record<string, unknown> }>,
  tables: [] as string[],
}));

function seed(overrides: Row = {}): Row {
  return {
    id: "attempt-1",
    studio_id: "studio-1",
    session_id: "sess-1",
    client_id: "client-1",
    charge_reason: "session_payment",
    status: "ready",
    amount_cents: 9000,
    stripe_payment_intent_id: null,
    charged_at: null,
    visit_bill_id: null,
    refund_status: null,
    refund_amount_cents: null,
    ...overrides,
  };
}

vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      db.tables.push(table);
      const filters: Array<(r: Row) => boolean> = [];
      let payload: Row | null = null;
      const q: Record<string, unknown> = {};
      q.update = (p: Row) => {
        payload = p;
        db.updates.push({ table, payload: p });
        return q;
      };
      q.select = () => q;
      q.eq = (col: string, v: unknown) => {
        filters.push((r) => r[col] === v);
        return q;
      };
      q.is = (col: string, v: unknown) => {
        filters.push((r) => (r[col] ?? null) === v);
        return q;
      };
      const run = async () => {
        const r = db.row;
        if (table !== "payment_charge_attempts" || !r || !filters.every((f) => f(r))) {
          return { data: null, error: null };
        }
        if (payload) Object.assign(r, payload);
        return { data: { ...r }, error: null };
      };
      q.maybeSingle = run;
      q.single = run;
      return q;
    },
  }),
}));

const { OWNER_ONLY_AMOUNT_ERROR } = await import("@/lib/billing/checkout-final-amount");
const { IdentityRefusalError } = await import("@/lib/supabase/identity-refusal");
const STANDARD_REFUSAL = "You don't have permission to prepare a session payment in this studio.";
const { cancelReadySessionPaymentAction } = await import(
  "@/app/(app)/clients/[id]/sessions/[sessionId]/payment-actions"
);

function form(fields: Record<string, string> = {}): FormData {
  const f = new FormData();
  const all = { attempt_id: "attempt-1", session_id: "sess-1", client_id: "client-1", ...fields };
  for (const [k, v] of Object.entries(all)) f.set(k, v);
  return f;
}

beforeEach(() => {
  identity.practitioner.role = "owner";
  identity.refusal = null;
  db.row = seed();
  db.updates = [];
  db.tables = [];
});

describe("cancelReadySessionPaymentAction", () => {
  it("cancels a ready attempt with no PaymentIntent and returns its amount for the prepare form", async () => {
    const r = await cancelReadySessionPaymentAction(form());
    expect(r).toEqual({ ok: true, previousAmountCents: 9000 });
    expect(db.row?.status).toBe("cancelled");
    expect(db.row?.cancelled_by_practitioner_id).toBe("prac-1");
    expect(typeof db.row?.cancelled_reason).toBe("string");
    expect((db.row?.cancelled_reason as string).length).toBeGreaterThan(0);
    expect(db.row?.amount_cents).toBe(9000);
  });

  it("writes only the cancellation columns: never an amount or refund column", async () => {
    await cancelReadySessionPaymentAction(form());
    expect(db.updates).toHaveLength(1);
    expect(db.updates[0].table).toBe("payment_charge_attempts");
    expect(Object.keys(db.updates[0].payload).sort()).toEqual(
      ["cancelled_at", "cancelled_by_practitioner_id", "cancelled_reason", "status"],
    );
    expect(db.updates[0].payload.status).toBe("cancelled");
    expect(new Set(db.tables)).toEqual(new Set(["payment_charge_attempts"]));
  });

  it("refuses an attempt that already carries a PaymentIntent id", async () => {
    db.row = seed({ stripe_payment_intent_id: "pi_123" });
    const r = await cancelReadySessionPaymentAction(form());
    expect(r.ok).toBe(false);
    expect(db.row?.status).toBe("ready");
  });

  it("refuses an attempt with a charged_at stamp", async () => {
    db.row = seed({ charged_at: "2026-12-09T00:00:00.000Z" });
    const r = await cancelReadySessionPaymentAction(form());
    expect(r.ok).toBe(false);
    expect(db.row?.status).toBe("ready");
  });

  for (const status of ["pending_stripe", "succeeded", "failed", "cancelled", "blocked"]) {
    it(`refuses a ${status} attempt and leaves it unchanged`, async () => {
      db.row = seed({ status });
      const r = await cancelReadySessionPaymentAction(form());
      expect(r.ok).toBe(false);
      expect(db.row?.status).toBe(status);
    });
  }

  it("an attempt already cancelled by an earlier Change amount says so, and does not suggest money moved", async () => {
    db.row = seed({ status: "cancelled" });
    const r = await cancelReadySessionPaymentAction(form());
    expect(r.ok === false && r.error).toMatch(/already cancelled/i);
    expect(r.ok === false && r.error).not.toMatch(/charge has (already )?started/i);
    expect(r.ok === false && r.error).toMatch(/nothing was charged/i);
  });

  it("a cancelled attempt that carries a PaymentIntent or charged_at is never told nothing was charged", async () => {
    for (const stamp of [{ stripe_payment_intent_id: "pi_9" }, { charged_at: "2026-12-09T00:00:00.000Z" }]) {
      db.row = seed({ status: "cancelled", ...stamp });
      const r = await cancelReadySessionPaymentAction(form());
      expect(r.ok === false && r.error).not.toMatch(/nothing was charged/i);
      expect(r.ok === false && r.error).toMatch(/charge has (already )?started/i);
    }
  });

  it("an attempt whose charge started says the charge started", async () => {
    db.row = seed({ status: "pending_stripe" });
    const r = await cancelReadySessionPaymentAction(form());
    expect(r.ok === false && r.error).toMatch(/charge has (already )?started/i);
  });

  it("refuses a split-payments attempt that belongs to a visit bill", async () => {
    db.row = seed({ visit_bill_id: "bill-1" });
    const r = await cancelReadySessionPaymentAction(form());
    expect(r.ok).toBe(false);
    expect(db.row?.status).toBe("ready");
  });

  it("refuses a manual-fee attempt reached through this route", async () => {
    db.row = seed({ charge_reason: "no_show_fee" });
    const r = await cancelReadySessionPaymentAction(form());
    expect(r.ok).toBe(false);
    expect(db.row?.status).toBe("ready");
  });

  it("refuses another studio's attempt", async () => {
    db.row = seed({ studio_id: "studio-2" });
    const r = await cancelReadySessionPaymentAction(form());
    expect(r.ok).toBe(false);
    expect(db.row?.status).toBe("ready");
  });

  it("only an owner can change the amount: a practitioner is refused with no write", async () => {
    identity.practitioner.role = "practitioner";
    const r = await cancelReadySessionPaymentAction(form());
    expect(r.ok).toBe(false);
    expect(db.updates).toHaveLength(0);
    expect(db.row?.status).toBe("ready");
  });

  it("tells a real non-owner that only the owner can change the final charge", async () => {
    identity.practitioner.role = "practitioner";
    const r = await cancelReadySessionPaymentAction(form());
    expect(r).toEqual({ ok: false, error: OWNER_ONLY_AMOUNT_ERROR });
  });

  it("a tab opened for another studio gets the standard refusal, not the owner-only one", async () => {
    identity.refusal = new IdentityRefusalError("studio-switched", "The page was opened for a different studio.");
    const r = await cancelReadySessionPaymentAction(form());
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.error).toBe(STANDARD_REFUSAL);
    expect(db.updates).toHaveLength(0);
  });

  it("an expired or missing sign-in gets the standard refusal, not the owner-only one", async () => {
    identity.refusal = new Error("not authenticated");
    const r = await cancelReadySessionPaymentAction(form());
    expect(r.ok === false && r.error).toBe(STANDARD_REFUSAL);
    expect(db.updates).toHaveLength(0);
  });

  it("refuses a missing attempt id without writing", async () => {
    const r = await cancelReadySessionPaymentAction(form({ attempt_id: "" }));
    expect(r.ok).toBe(false);
    expect(db.updates).toHaveLength(0);
  });
});
