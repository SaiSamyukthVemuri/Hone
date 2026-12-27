import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  deriveAppointmentPaymentState,
  getAppointmentPaymentStates,
} from "@/lib/billing/appointment-payment-state";
import { DASHBOARD_WITH_ROWS } from "../../app/dashboard/helpers/dashboard-source";
describe("deriveAppointmentPaymentState — strongest terminal state wins", () => {
  it("no session → no_session", () => {
    expect(deriveAppointmentPaymentState(false, [])).toBe("no_session");
  });
  it("session, no attempt → chargeable", () => {
    expect(deriveAppointmentPaymentState(true, [])).toBe("chargeable");
  });
  it("succeeded → paid; succeeded + refunded → refunded", () => {
    expect(
      deriveAppointmentPaymentState(true, [
        { status: "succeeded", refund_status: null },
      ]),
    ).toBe("paid");
    expect(
      deriveAppointmentPaymentState(true, [
        { status: "succeeded", refund_status: "succeeded", amount_cents: 5000, refund_amount_cents: 2000 },
      ]),
    ).toBe("refunded");
  });
  it("pending_stripe → processing", () => {
    expect(
      deriveAppointmentPaymentState(true, [
        { status: "pending_stripe", refund_status: null },
      ]),
    ).toBe("processing");
  });
  it("only a failed/ready attempt → still chargeable", () => {
    expect(
      deriveAppointmentPaymentState(true, [
        { status: "failed", refund_status: null },
        { status: "ready", refund_status: null },
      ]),
    ).toBe("chargeable");
  });
  it("paid wins over a coexisting processing/failed row", () => {
    expect(
      deriveAppointmentPaymentState(true, [
        { status: "failed", refund_status: null },
        { status: "pending_stripe", refund_status: null },
        { status: "succeeded", refund_status: null },
      ]),
    ).toBe("paid");
  });
});
describe("a visit with two charts: a payment on one chart after a full refund on the other", () => {
  const REFUNDED = { status: "succeeded", refund_status: "succeeded", amount_cents: 5000, refund_amount_cents: 5000 };
  it("says paid, not refunded, whichever was charged first", () => {
    const paid = { status: "succeeded", refund_status: null, amount_cents: 5000 };
    expect(deriveAppointmentPaymentState(true, [REFUNDED, paid])).toBe("paid");
    expect(deriveAppointmentPaymentState(true, [paid, REFUNDED])).toBe("paid");
  });
  it("says processing while the second payment is on its way", () => {
    expect(deriveAppointmentPaymentState(true, [REFUNDED, { status: "pending_stripe", refund_status: null }])).toBe("processing");
  });
  it("shows a part refund of the second payment, not the full refund of the first", () => {
    const part = { status: "succeeded", refund_status: "succeeded", amount_cents: 5000, refund_amount_cents: 2000 };
    expect(deriveAppointmentPaymentState(true, [REFUNDED, part])).toBe("refunded");
  });
  it("still says refunded in full when no other payment was taken", () => {
    expect(deriveAppointmentPaymentState(true, [REFUNDED, { status: "failed", refund_status: null }])).toBe("refunded_full");
    expect(deriveAppointmentPaymentState(true, [REFUNDED, REFUNDED])).toBe("refunded_full");
  });
});
describe("loader is bounded + tenant-scoped (no N+1, no full history)", () => {
  const SRC = readFileSync(
    join(process.cwd(), "lib/billing/appointment-payment-state.ts"),
    "utf8",
  );
  it("reads sessions then attempts — two bounded .in() queries, keyed by id sets", () => {
    expect(SRC).toMatch(/from\("sessions"\)/);
    expect(SRC).toMatch(/from\("payment_charge_attempts"\)/);
    expect((SRC.match(/\.in\(/g) ?? []).length).toBe(5);
    expect((SRC.match(/from\("/g) ?? []).length).toBe(5);
    for (const t of ["appointments", "services", "client_pricing"]) {
      expect(SRC).toMatch(new RegExp(`from\\("${t}"\\)`));
    }
    const loopStart = SRC.indexOf("for (const a of appts)");
    const loopEnd = SRC.indexOf(
      "return { ok: true, freeAppointmentIds: free };",
      loopStart,
    );
    expect(loopStart).toBeGreaterThan(-1);
    expect(loopEnd).toBeGreaterThan(loopStart);
    const loop = SRC.slice(loopStart, loopEnd);
    expect(loop.length).toBeGreaterThan(80);
    expect(loop).not.toMatch(/await supabase|\.from\(/);
    const combineStart = SRC.indexOf("for (const apptId of ids) {");
    const combineEnd = SRC.indexOf("return out;", combineStart);
    expect(combineStart).toBeGreaterThan(-1);
    expect(combineEnd).toBeGreaterThan(combineStart);
    const combine = SRC.slice(combineStart, combineEnd);
    expect(combine.length).toBeGreaterThan(80);
    expect(combine).not.toMatch(/await supabase|\.from\(/);
  });
  it("is studio-scoped and filtered to session_payment (tenant isolation)", () => {
    expect(SRC).toMatch(/\.eq\("studio_id", studioId\)/);
    expect(SRC).toMatch(/\.eq\("charge_reason", "session_payment"\)/);
  });
  it("reads only the coarse columns it needs (never the full payment history)", () => {
    expect(SRC).toMatch(
      /\.select\(\s*"session_id, status, refund_status, amount_cents, refund_amount_cents, stripe_refund_status, stripe_refund_id, stripe_charge_refund_event_id",?\s*\)/,
    );
    expect(SRC).not.toMatch(/stripe_payment_intent_id|receipt_email_to|failure_message/);
  });
  it("does not charge / write / call Stripe", () => {
    expect(SRC).not.toMatch(/\.insert\(|\.update\(|\.delete\(|@stripe\/|paymentIntents\./);
  });
});
describe("checkout cell + dashboard/calendar wiring (one shared flow)", () => {
  const CELL = readFileSync(
    join(process.cwd(), "components/appointment-checkout-cell.tsx"),
    "utf8",
  );
  const DASH = DASHBOARD_WITH_ROWS;
  const CAL = readFileSync(
    join(process.cwd(), "app/(app)/calendar/[id]/page.tsx"),
    "utf8",
  );
  it("cell shows Paid/Processing/Refunded badges or the shared CheckoutButton", () => {
    expect(CELL).toMatch(/<CheckoutButton/);
    expect(CELL).toMatch(/Paid/);
    expect(CELL).toMatch(/Processing/);
    expect(CELL).toMatch(/Refunded/);
    expect(CELL).toContain('return visit.status === "completed" ? outcome : null;');
    expect(CELL).toContain('dashboardStartsAt && (visit.status === "confirmed" || visit.status === "completed")');
    expect(CELL).toMatch(/appointment-payment-/);
  });
  it("dashboard uses the ONE bounded batch loader + the shared cell", () => {
    expect(DASH).toMatch(/getAppointmentPaymentStates\(studio\.id, apptIds, studio\.timezone, isOwner\)/);
    expect(DASH).toMatch(/<AppointmentCheckoutCell/);
  });
  it("calendar reuses the SAME loader + cell (not a second flow)", () => {
    expect(CAL).toMatch(/getAppointmentPaymentStates\(studio\.id, \[id\], studio\.timezone, isOwner\)/);
    expect(CAL).toMatch(/<AppointmentCheckoutCell/);
  });
});
const h = vi.hoisted(() => ({
  livemode: true,
  rows: {} as Record<string, Array<Record<string, unknown>>>,
  errors: {} as Record<string, unknown>,
}));
vi.mock("@/lib/stripe/server", () => ({
  inferStripeLivemode: () => h.livemode,
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ((globalThis as { __mkSb?: () => unknown }).__mkSb = () => ({
    from: (table: string) => {
      const eqs: Array<[string, unknown]> = [];
      const ins: Array<[string, readonly unknown[]]> = [];
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.order = () => q;
      q.is = () => q;
      q.eq = (col: string, val: unknown) => {
        eqs.push([col, val]);
        return q;
      };
      q.in = (col: string, vals: readonly unknown[]) => {
        ins.push([col, vals]);
        return q;
      };
      q.then = (resolve: (v: { data: unknown; error: unknown }) => unknown) => {
        const err = h.errors[table];
        if (err) return resolve({ data: null, error: err });
        const rows = h.rows[table] ?? [];
        return resolve({
          data: rows.filter(
            (r) =>
              eqs.every(([c, v]) => r[c] === v) &&
              ins.every(([c, vs]) => vs.includes(r[c])),
          ),
          error: null,
        });
      };
      return q;
    },
  }))(),
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => (globalThis as { __mkSb?: () => unknown }).__mkSb!(),
}));
const STUDIO = "studio-1";
const APPT = "appt-1";
const SESSION = "sess-1";
const TZ = "America/Toronto";
type Attempt = {
  status: string;
  refund_status?: string | null;
  amount_cents?: number;
  refund_amount_cents?: number;
  livemode: boolean;
};
function scenario(attempts: ReadonlyArray<Attempt>, deploymentLivemode = true) {
  h.livemode = deploymentLivemode;
  h.errors = {};
  h.rows = {
    sessions: [
      { id: SESSION, appointment_id: APPT, studio_id: STUDIO, deleted_at: null },
    ],
    payment_charge_attempts: attempts.map((a, i) => ({
      id: `att-${i}`,
      session_id: SESSION,
      studio_id: STUDIO,
      charge_reason: "session_payment",
      stripe_livemode: a.livemode,
      status: a.status,
      refund_status: a.refund_status ?? null,
      amount_cents: a.amount_cents ?? null,
      refund_amount_cents: a.refund_amount_cents ?? null,
    })),
    appointments: [
      {
        id: APPT,
        studio_id: STUDIO,
        client_id: "client-1",
        service_id: "svc-1",
        duration_minutes: 15,
      },
    ],
    services: [
      { id: "svc-1", studio_id: STUDIO, name: "15 minute session", price_cents: 6000 },
    ],
    client_pricing: [],
  };
}
async function state(): Promise<string | undefined> {
  const states = await getAppointmentPaymentStates(STUDIO, [APPT], TZ, true);
  return states.get(APPT);
}
const TEST_SUCCEEDED: Attempt = { status: "succeeded", livemode: false };
const TEST_REFUNDED: Attempt = {
  status: "succeeded",
  refund_status: "succeeded",
  amount_cents: 5000,
  refund_amount_cents: 2000,
  livemode: false,
};
const TEST_PENDING: Attempt = { status: "pending_stripe", livemode: false };
const LIVE_SUCCEEDED: Attempt = { status: "succeeded", livemode: true };
const LIVE_REFUNDED: Attempt = {
  status: "succeeded",
  refund_status: "succeeded",
  amount_cents: 5000,
  refund_amount_cents: 2000,
  livemode: true,
};
const LIVE_PENDING: Attempt = { status: "pending_stripe", livemode: true };
describe("R-05: test-mode attempts must not determine LIVE presentation", () => {
  it("M1 LIVE deployment + TEST succeeded only => NOT paid", async () => {
    scenario([TEST_SUCCEEDED]);
    const s = await state();
    expect(s).not.toBe("paid");
    expect(s).toBe("chargeable");
  });
  it("M2 LIVE deployment + TEST succeeded-then-refunded only => NOT refunded", async () => {
    scenario([TEST_REFUNDED]);
    const s = await state();
    expect(s).not.toBe("refunded");
    expect(s).toBe("chargeable");
  });
  it("M3 LIVE deployment + TEST pending_stripe only => NOT processing", async () => {
    scenario([TEST_PENDING]);
    const s = await state();
    expect(s).not.toBe("processing");
    expect(s).toBe("chargeable");
  });
  it("M4 LIVE deployment + TEST succeeded + LIVE succeeded => paid, from the LIVE row", async () => {
    scenario([TEST_SUCCEEDED, LIVE_SUCCEEDED]);
    expect(await state()).toBe("paid");
  });
  it("M5 LIVE deployment + TEST refunded + LIVE succeeded => paid, not refunded", async () => {
    scenario([TEST_REFUNDED, LIVE_SUCCEEDED]);
    expect(await state()).toBe("paid");
  });
  it("M6 LIVE deployment + TEST succeeded + LIVE ready => follows LIVE, so chargeable", async () => {
    scenario([TEST_SUCCEEDED, { status: "ready", livemode: true }]);
    expect(await state()).toBe("chargeable");
  });
  it("M7 the inverse holds: TEST deployment + LIVE succeeded only => NOT paid", async () => {
    scenario([LIVE_SUCCEEDED], false);
    const s = await state();
    expect(s).not.toBe("paid");
    expect(s).toBe("chargeable");
  });
  it("M8 TEST deployment + TEST succeeded => paid (same-mode still resolves)", async () => {
    scenario([TEST_SUCCEEDED], false);
    expect(await state()).toBe("paid");
  });
});
describe("R-05: same-mode behaviour is unchanged", () => {
  it("M9 LIVE succeeded => paid", async () => {
    scenario([LIVE_SUCCEEDED]);
    expect(await state()).toBe("paid");
  });
  it("M10 LIVE succeeded + refunded => refunded", async () => {
    scenario([LIVE_REFUNDED]);
    expect(await state()).toBe("refunded");
  });
  it("M11 LIVE pending_stripe => processing", async () => {
    scenario([LIVE_PENDING]);
    expect(await state()).toBe("processing");
  });
  it("M12 no attempt in either mode => chargeable", async () => {
    scenario([]);
    expect(await state()).toBe("chargeable");
  });
});
describe("R-05: read-failure handling is untouched", () => {
  it("M13 attempts read error => unavailable, never a mode-scoped empty set", async () => {
    scenario([LIVE_SUCCEEDED]);
    h.errors = { payment_charge_attempts: { message: "boom" } };
    expect(await state()).toBe("unavailable");
  });
  it("M14 sessions read error => unavailable", async () => {
    scenario([LIVE_SUCCEEDED]);
    h.errors = { sessions: { message: "boom" } };
    expect(await state()).toBe("unavailable");
  });
});
describe("HON-45: settlementDisplayState carries part payments", () => {
  const base = { quotedAmountCents: 10000 };
  it("collected below the quote is the part state of its method", async () => {
    const { settlementDisplayState } = await import("@/lib/billing/appointment-payment-state");
    expect(settlementDisplayState({ method: "paid_cash", amountCents: 2000, ...base })).toBe("settled_cash_part");
    expect(settlementDisplayState({ method: "paid_other_external", amountCents: 9999, ...base })).toBe("settled_other_part");
  });
  it("PEER C2: a collected method with amount 0 and a known quote is still owed, never 'Part paid'", async () => {
    const { settlementDisplayState } = await import("@/lib/billing/appointment-payment-state");
    for (const method of ["paid_cash", "paid_e_transfer", "paid_other_external"] as const) {
      expect(settlementDisplayState({ method, amountCents: 0, ...base })).toBe("settled_collected_none");
    }
    expect(settlementDisplayState({ method: "paid_cash", amountCents: 1, ...base })).toBe("settled_cash_part");
    expect(settlementDisplayState({ method: "paid_cash", amountCents: 0, quotedAmountCents: null })).toBe("settled_cash");
  });
  it("full, over, unknown quote, still_owes and waived keep their existing state", async () => {
    const { settlementDisplayState } = await import("@/lib/billing/appointment-payment-state");
    expect(settlementDisplayState({ method: "paid_cash", amountCents: 10000, ...base })).toBe("settled_cash");
    expect(settlementDisplayState({ method: "paid_cash", amountCents: 12000, ...base })).toBe("settled_cash");
    expect(settlementDisplayState({ method: "paid_cash", amountCents: 2000, quotedAmountCents: null })).toBe("settled_cash");
    expect(settlementDisplayState({ method: "still_owes", amountCents: 100, ...base })).toBe("settled_owing");
    expect(settlementDisplayState({ method: "waived", amountCents: 0, ...base })).toBe("settled_waived");
  });
  it("both loader branches that map a settlement use it, never the bare method map", () => {
    const src = readFileSync(join(process.cwd(), "lib/billing/appointment-payment-state.ts"), "utf8");
    const loader = src.slice(src.indexOf("export async function getAppointmentPaymentStates"));
    expect(loader).not.toMatch(/SETTLEMENT_STATE_BY_METHOD\[/);
    expect(loader.match(/settlementDisplayState\(settlement\)/g)?.length).toBe(2);
  });
});
describe("HON-65: the attempts read has a fixed order", () => {
  it("both surfaces read payment_charge_attempts ordered by (created_at, id), because the reducer returns on the first succeeded row", async () => {
    const { readFileSync } = await import("node:fs");
    for (const file of ["lib/billing/appointment-payment-state.ts", "lib/dashboard/unpaid-attention.ts"]) {
      const src = readFileSync(file, "utf8");
      if (file.endsWith("appointment-payment-state.ts")) expect(src).toMatch(/\.order\("created_at", \{ ascending: true \}\)\s*\.order\("id", \{ ascending: true \}\)/);
      else expect(src).toMatch(/localeCompare\(y\.created_at[\s\S]{0,40}localeCompare\(y\.id/);
    }
  });
});
describe("HON-255: a visit whose paid chart was deleted still reads paid", () => {
  function deletedChart(over: Record<string, unknown>, newChart = false) {
    scenario([]);
    h.rows.sessions = [
      { id: "chart-deleted", appointment_id: APPT, studio_id: STUDIO, deleted_at: "2026-12-12T16:00:00.000Z" },
      ...(newChart ? [{ id: "chart-new", appointment_id: APPT, studio_id: STUDIO, deleted_at: null }] : []),
    ];
    h.rows.payment_charge_attempts = [{
      id: "att-deleted", session_id: "chart-deleted", studio_id: STUDIO, charge_reason: "session_payment",
      stripe_livemode: true, status: "succeeded", refund_status: null, amount_cents: 5000, refund_amount_cents: null, ...over,
    }];
  }
  it("a succeeded card charge on a deleted chart reads paid, with or without a new chart", async () => {
    deletedChart({});
    expect(await state()).toBe("paid");
    deletedChart({}, true);
    expect(await state()).toBe("paid");
  });
  it("a charge in flight on a deleted chart reads processing", async () => {
    deletedChart({ status: "pending_stripe" });
    expect(await state()).toBe("processing");
  });
  it("a deleted chart holding only a prepared or failed attempt still reads as having no chart", async () => {
    deletedChart({ status: "ready" });
    expect(await state()).toBe("no_session");
    deletedChart({ status: "failed" });
    expect(await state()).toBe("no_session");
  });
  it("test-mode money on a deleted chart does not make a live visit paid", async () => {
    deletedChart({ stripe_livemode: false });
    expect(await state()).toBe("no_session");
  });
});
describe("HON-255: a refunded charge on a deleted chart never masks the replacement payment", () => {
  function replaced(replacement: string) {
    scenario([]);
    h.rows.sessions = [
      { id: "chart-deleted", appointment_id: APPT, studio_id: STUDIO, deleted_at: "2026-12-12T16:00:00.000Z" },
      { id: "chart-new", appointment_id: APPT, studio_id: STUDIO, deleted_at: null },
    ];
    const base = { studio_id: STUDIO, charge_reason: "session_payment", stripe_livemode: true, amount_cents: 5000 };
    h.rows.payment_charge_attempts = [
      { ...base, id: "att-old", session_id: "chart-deleted", status: "succeeded", refund_status: "succeeded", refund_amount_cents: 5000 },
      { ...base, id: "att-new", session_id: "chart-new", status: replacement, refund_status: null, refund_amount_cents: null },
    ];
  }
  it("a succeeded replacement reads paid", async () => {
    replaced("succeeded");
    expect(await state()).toBe("paid");
  });
  it("a replacement in flight reads processing", async () => {
    replaced("pending_stripe");
    expect(await state()).toBe("processing");
  });
  it("with no replacement yet, the visit can be charged again on the new chart", async () => {
    replaced("ready");
    expect(await state()).toBe("chargeable");
  });
});
