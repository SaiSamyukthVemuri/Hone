import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
type Rows = { data: unknown; error: unknown };
const responses: Record<string, Rows> = {
  appointments: { data: [], error: null },
  services: { data: [], error: null },
  client_pricing: { data: [], error: null },
  sessions: { data: [], error: null },
  payment_charge_attempts: { data: [], error: null },
  appointment_settlements: { data: [], error: null },
  visit_bills: { data: [], error: null },
};
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ((globalThis as { __mkSb?: () => unknown }).__mkSb = () => ({
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      const chain = () => q;
      q.select = chain;
      q.eq = chain;
      q.in = chain;
      q.is = chain;
      q.order = chain;
      q.then = (resolve: (v: Rows) => unknown) => resolve(responses[table]);
      return q;
    },
  }))(),
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => (globalThis as { __mkSb?: () => unknown }).__mkSb!(),
}));
import { getAppointmentPaymentStates } from "@/lib/billing/appointment-payment-state";
const APPT = "appt-1";
const TZ = "America/Toronto";
function baseRows(servicePriceCents: number | null) {
  responses.appointments = {
    data: [
      {
        id: APPT,
        client_id: "client-1",
        service_id: "svc-1",
        duration_minutes: 30,
      },
    ],
    error: null,
  };
  responses.services = {
    data: [{ id: "svc-1", name: "Consultation", price_cents: servicePriceCents }],
    error: null,
  };
  responses.client_pricing = { data: [], error: null };
  responses.sessions = { data: [], error: null };
  responses.payment_charge_attempts = { data: [], error: null };
  responses.appointment_settlements = { data: [], error: null };
  responses.visit_bills = { data: [], error: null };
}
beforeEach(() => {
  baseRows(0);
});
afterEach(() => vi.clearAllMocks());
async function stateFor(): Promise<string> {
  const states = await getAppointmentPaymentStates("studio-1", [APPT], TZ, true);
  return states.get(APPT) ?? "no_session";
}
describe("read failure is UNAVAILABLE, never an affirmative payment fact", () => {
  it("P1 transaction reads OK + no session => no_session preserved", async () => {
    baseRows(0);
    responses.sessions = { data: [], error: null };
    responses.client_pricing = { data: [], error: null };
    expect(await stateFor()).toBe("free");
    baseRows(10_000);
    expect(await stateFor()).toBe("no_session");
  });
  it("P2 session + no attempt + payable price => chargeable preserved", async () => {
    baseRows(10_000);
    responses.sessions = {
      data: [{ id: "sess-1", appointment_id: APPT }],
      error: null,
    };
    responses.payment_charge_attempts = { data: [], error: null };
    expect(await stateFor()).toBe("chargeable");
  });
  it("P3 explicit $0 => free", async () => {
    baseRows(0);
    responses.sessions = {
      data: [{ id: "sess-1", appointment_id: APPT }],
      error: null,
    };
    expect(await stateFor()).toBe("free");
  });
  it("P4/P5/P6 pending => processing, succeeded => paid, refunded => refunded", async () => {
    for (const [status, refund, expected] of [
      ["pending_stripe", null, "processing"],
      ["succeeded", null, "paid"],
      ["succeeded", "succeeded", "refunded"],
    ] as const) {
      baseRows(10_000);
      responses.sessions = {
        data: [{ id: "sess-1", appointment_id: APPT }],
        error: null,
      };
      responses.payment_charge_attempts = {
        data: [{ session_id: "sess-1", status, refund_status: refund, amount_cents: 10_000, refund_amount_cents: refund ? 4_000 : null }],
        error: null,
      };
      expect(await stateFor(), status + String(refund)).toBe(expected);
    }
  });
  it("U1 sessions read ERROR => unavailable, no Checkout", async () => {
    baseRows(10_000);
    responses.sessions = { data: null, error: { message: "boom" } };
    expect(await stateFor()).toBe("unavailable");
  });
  it("U2 sessions OK with zero rows => authoritative no-session behaviour", async () => {
    baseRows(10_000);
    responses.sessions = { data: [], error: null };
    expect(await stateFor()).toBe("no_session");
  });
  it("U3 attempts read ERROR => unavailable; an unknown pending/paid row cannot be hidden", async () => {
    baseRows(10_000);
    responses.sessions = {
      data: [{ id: "sess-1", appointment_id: APPT }],
      error: null,
    };
    responses.payment_charge_attempts = { data: null, error: { message: "boom" } };
    expect(await stateFor()).toBe("unavailable");
  });
  it("U4 attempts OK with zero rows => ordinary reducer behaviour", async () => {
    baseRows(10_000);
    responses.sessions = {
      data: [{ id: "sess-1", appointment_id: APPT }],
      error: null,
    };
    responses.payment_charge_attempts = { data: [], error: null };
    expect(await stateFor()).toBe("chargeable");
  });
  it("U5 pricing appointments read ERROR => unavailable", async () => {
    baseRows(0);
    responses.sessions = {
      data: [{ id: "sess-1", appointment_id: APPT }],
      error: null,
    };
    responses.appointments = { data: null, error: { message: "boom" } };
    expect(await stateFor()).toBe("unavailable");
  });
  it("U6 service read ERROR => unavailable", async () => {
    baseRows(0);
    responses.sessions = {
      data: [{ id: "sess-1", appointment_id: APPT }],
      error: null,
    };
    responses.services = { data: null, error: { message: "boom" } };
    expect(await stateFor()).toBe("unavailable");
  });
  it("U7 client_pricing read ERROR => unavailable", async () => {
    baseRows(0);
    responses.sessions = {
      data: [{ id: "sess-1", appointment_id: APPT }],
      error: null,
    };
    responses.client_pricing = { data: null, error: { message: "boom" } };
    expect(await stateFor()).toBe("unavailable");
  });
  it("U8 client_pricing OK with zero rows => authoritative empty custom-pricing set", async () => {
    baseRows(0);
    responses.sessions = {
      data: [{ id: "sess-1", appointment_id: APPT }],
      error: null,
    };
    responses.client_pricing = { data: [], error: null };
    expect(await stateFor()).toBe("free");
  });
  it("U9 known pending + pricing read ERROR => Processing preserved", async () => {
    baseRows(0);
    responses.sessions = {
      data: [{ id: "sess-1", appointment_id: APPT }],
      error: null,
    };
    responses.payment_charge_attempts = {
      data: [{ session_id: "sess-1", status: "pending_stripe", refund_status: null }],
      error: null,
    };
    responses.client_pricing = { data: null, error: { message: "boom" } };
    expect(await stateFor()).toBe("processing");
  });
  it("U10 known succeeded / refunded + pricing read ERROR => Paid / Refunded preserved", async () => {
    for (const [refund, expected] of [
      [null, "paid"],
      ["succeeded", "refunded"],
    ] as const) {
      baseRows(0);
      responses.sessions = {
        data: [{ id: "sess-1", appointment_id: APPT }],
        error: null,
      };
      responses.payment_charge_attempts = {
        data: [{ session_id: "sess-1", status: "succeeded", refund_status: refund, amount_cents: 10_000, refund_amount_cents: refund ? 4_000 : null }],
        error: null,
      };
      responses.client_pricing = { data: null, error: { message: "boom" } };
      expect(await stateFor(), expected).toBe(expected);
    }
  });
  it("U11 transaction read ERROR + pricing says FREE => unavailable, NOT free", async () => {
    baseRows(0);
    responses.sessions = { data: null, error: { message: "boom" } };
    const state = await stateFor();
    expect(state).toBe("unavailable");
    expect(state).not.toBe("free");
  });
  it("U12 transaction read ERROR + pricing says PAYABLE => unavailable, NOT chargeable", async () => {
    baseRows(10_000);
    responses.sessions = {
      data: [{ id: "sess-1", appointment_id: APPT }],
      error: null,
    };
    responses.payment_charge_attempts = { data: null, error: { message: "boom" } };
    const state = await stateFor();
    expect(state).toBe("unavailable");
    expect(state).not.toBe("chargeable");
  });
  it("a $0 menu service overridden by a POSITIVE custom price is NOT free", async () => {
    baseRows(0);
    responses.sessions = {
      data: [{ id: "sess-1", appointment_id: APPT }],
      error: null,
    };
    responses.client_pricing = {
      data: [
        {
          client_id: "client-1",
          service_name: "Consultation",
          price_cents: 5_000,
          notes: null,
          effective_from: "2026-01-01",
        },
      ],
      error: null,
    };
    expect(await stateFor()).toBe("chargeable");
  });
  async function renderCell(paymentState: string) {
    vi.resetModules();
    vi.doMock("@/components/checkout-button", () => ({
      CheckoutButton: () => createElement("button", { "data-stub": "checkout" }, "Checkout"),
    }));
    vi.doMock("@/components/billed-payment-entry", () => ({
      BilledPaymentEntry: () => createElement("button", { "data-stub": "billed" }),
      billedEntryState: () => null,
    }));
    vi.doMock("@/components/dashboard-checkout-entry", () => ({
      DashboardCheckoutEntry: ({ children }: { children: unknown }) => children,
    }));
    const { AppointmentCheckoutCell } = await import("@/components/appointment-checkout-cell");
    return renderToStaticMarkup(
      createElement(AppointmentCheckoutCell, {
        appointmentId: "appt-1",
        status: "completed",
        paymentState: paymentState as never,
      }),
    );
  }
  it("the unavailable surface renders no Checkout and claims nothing", async () => {
    const html = await renderCell("unavailable");
    expect(html).toContain('data-testid="appointment-payment-unavailable"');
    expect(html).toContain("Payment status unavailable");
    expect(html).not.toContain('data-stub="checkout"');
    expect(html).not.toMatch(/No payment required|Paid|Processing|Refunded|Not paid yet/);
  });
  it("the fallback states it is contrasted with do render Checkout", async () => {
    expect(await renderCell("chargeable")).toContain('data-stub="checkout"');
    expect(await renderCell("no_session")).toContain('data-stub="checkout"');
    expect(await renderCell("no_session")).not.toContain("Not paid yet");
  });
});
describe("a failed bill read is UNAVAILABLE, a billed visit is judged by its ledger (HON-123)", () => {
  it("an unreadable bill lookup is unavailable, never 'no bill'", async () => {
    responses.visit_bills = { data: null, error: { message: "boom" } };
    const out = await getAppointmentPaymentStates("studio", ["a1"], "UTC", true);
    expect(out.get("a1")).toBe("unavailable");
  });
});
describe("a failed settlement read is UNAVAILABLE, never 'not settled'", () => {
  it("does not fall through to Checkout when the settlement read fails", async () => {
    baseRows(3000);
    responses.appointment_settlements = { data: null, error: { message: "boom" } };
    const out = await getAppointmentPaymentStates("studio-1", [APPT], TZ, true);
    expect(out.get(APPT)).toBe("unavailable");
  });
  it("renders the attested outcome when the read succeeds", async () => {
    baseRows(3000);
    responses.appointment_settlements = {
      data: [
        {
          id: "s-1",
          appointment_id: APPT,
          method: "paid_cash",
          amount_cents: 3000,
          quoted_amount_cents: 3000,
          recorded_at: "2026-08-24T00:00:00Z",
          supersedes_id: null,
        },
      ],
      error: null,
    };
    const out = await getAppointmentPaymentStates("studio-1", [APPT], TZ, true);
    expect(out.get(APPT)).toBe("settled_cash");
  });
  it("Hone-verified money still OUTRANKS an attestation", async () => {
    baseRows(3000);
    responses.sessions = { data: [{ id: "sess-1", appointment_id: APPT }], error: null };
    responses.payment_charge_attempts = {
      data: [{ session_id: "sess-1", status: "succeeded", refund_status: null }],
      error: null,
    };
    responses.appointment_settlements = {
      data: [
        {
          id: "s-1",
          appointment_id: APPT,
          method: "still_owes",
          amount_cents: 3000,
          quoted_amount_cents: 3000,
          recorded_at: "2026-08-24T00:00:00Z",
          supersedes_id: null,
        },
      ],
      error: null,
    };
    const out = await getAppointmentPaymentStates("studio-1", [APPT], TZ, true);
    expect(out.get(APPT)).toBe("paid");
  });
});
