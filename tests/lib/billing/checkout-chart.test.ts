import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
import { createClient } from "@/lib/supabase/server";
import { CHECKOUT_CHART_REFUSED, ensureCheckoutChart } from "@/lib/billing/checkout-chart";
import { checkoutChartOpenable } from "@/lib/billing/checkout-chart-rule";
import { BILLING_LOCK_STAFF_MESSAGE } from "@/lib/subscriptions/lock-message";

type Appt = { client_id: string | null; practitioner_id: string | null; status: string; service: { modality: string | null } | null };
const owner = "practitioner-owner";
const base: Appt = { client_id: "client", practitioner_id: owner, status: "completed", service: { modality: "electrolysis" } };

function fake(opts: { appt: Appt | null; linked?: string | null; rpc?: { session_id: string; reused: boolean } | null; rpcError?: { code: string; message: string } | null; linkedAfter?: string | null }) {
  const charts: string[] = opts.linked ? [opts.linked] : [];
  const rpc = vi.fn(async (name: string, params: Record<string, unknown>) => {
    void name; void params;
    if (opts.rpcError) return { data: null, error: opts.rpcError };
    if (opts.rpc && !opts.rpc.reused) charts.push(opts.rpc.session_id);
    return { data: opts.rpc ? [opts.rpc] : [], error: null };
  });
  const writes = vi.fn();
  const client = {
    rpc,
    from(table: string) {
      const filters: Record<string, unknown> = {};
      const q = {
        select: () => q, order: () => q, limit: () => q, is: () => q, neq: () => q,
        eq: (k: string, v: unknown) => { filters[k] = v; return q; },
        insert: writes, update: writes, upsert: writes, delete: writes,
        maybeSingle: async () => {
          if (table === "appointments") return { data: opts.appt ? { id: "appointment", studio_id: "studio", ...opts.appt } : null, error: null };
          if (filters.id) return { data: { appointment_id: opts.linkedAfter === undefined ? "appointment" : opts.linkedAfter }, error: null };
          return { data: null, error: null };
        },
        then: (resolve: (v: unknown) => unknown) => resolve({ data: charts.map((id) => ({ id })), error: null }),
      };
      return q;
    },
  };
  vi.mocked(createClient).mockResolvedValue(client as unknown as Awaited<ReturnType<typeof createClient>>);
  return { rpc, writes, charts };
}
const run = () => ensureCheckoutChart({ studioId: "studio", practitionerId: owner, appointmentId: "appointment" });

beforeEach(() => vi.clearAllMocks());

describe("HON-11: opening a chart so a visit can be charged before it is charted", () => {
  it("opens one empty chart for the completed visit through start_session, as the visit's own practitioner", async () => {
    const { rpc, writes } = fake({ appt: base, rpc: { session_id: "chart", reused: false } });
    await expect(run()).resolves.toEqual({ ok: true, sessionId: "chart", created: true });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("start_session", {
      p_client_id: "client", p_modality: "electrolysis", p_appointment_id: "appointment", p_coalesce_minutes: 90, p_studio_id: "studio",
    });
    expect(writes).not.toHaveBeenCalled();
  });

  it("reuses the chart already linked to the visit and never starts a second one", async () => {
    const { rpc } = fake({ appt: base, linked: "existing" });
    await expect(run()).resolves.toEqual({ ok: true, sessionId: "existing", created: false });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("a double tap opens one chart: the second call finds the first call's chart", async () => {
    const f = fake({ appt: base, rpc: { session_id: "chart", reused: false } });
    const first = await run();
    const second = await run();
    expect(first).toEqual({ ok: true, sessionId: "chart", created: true });
    expect(second).toEqual({ ok: true, sessionId: "chart", created: false });
    expect(f.rpc).toHaveBeenCalledTimes(1);
    expect(f.charts).toEqual(["chart"]);
  });

  it("reports a chart start_session reused under its lock as not created", async () => {
    fake({ appt: base, rpc: { session_id: "chart", reused: true } });
    await expect(run()).resolves.toEqual({ ok: true, sessionId: "chart", created: false });
  });

  it.each([
    ["booked with another practitioner", { practitioner_id: "someone-else" }],
    ["unassigned", { practitioner_id: null }],
    ["still confirmed", { status: "confirmed" }],
    ["cancelled", { status: "cancelled" }],
    ["a no-show", { status: "no_show" }],
    ["a consultation", { service: { modality: "consultation" } }],
    ["a service with no modality", { service: null }],
    ["a visit with no client", { client_id: null }],
  ] as const)("opens no chart for a visit that is %s", async (_label, patch) => {
    const { rpc } = fake({ appt: { ...base, ...patch } as Appt, rpc: { session_id: "chart", reused: false } });
    await expect(run()).resolves.toEqual({ ok: false, reason: CHECKOUT_CHART_REFUSED });
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    ["the visit's own practitioner on a chartable visit", {}, true],
    ["booked with another practitioner", { practitioner_id: "someone-else" }, false],
    ["unassigned", { practitioner_id: null }, false],
    ["a consultation", { service: { modality: "consultation" } }, false],
    ["a service with no modality", { service: null }, false],
    ["a visit with no client", { client_id: null }, false],
  ] as const)("the Dashboard offers the card before charting exactly when the server would open the chart: %s", async (_label, patch, openable) => {
    const appt = { ...base, ...patch } as Appt;
    expect(checkoutChartOpenable({ clientId: appt.client_id, practitionerId: appt.practitioner_id, modality: appt.service?.modality }, owner)).toBe(openable);
    fake({ appt, rpc: { session_id: "chart", reused: false } });
    await expect(run()).resolves.toMatchObject({ ok: openable });
  });

  it("opens no chart for a visit outside this studio", async () => {
    const { rpc } = fake({ appt: null });
    await expect(run()).resolves.toEqual({ ok: false, reason: CHECKOUT_CHART_REFUSED });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("refuses when start_session refuses or links the chart elsewhere", async () => {
    fake({ appt: base, rpcError: { code: "P0001", message: "Appointment is assigned to a different practitioner." } });
    expect((await run()).ok).toBe(false);
    fake({ appt: base, rpc: { session_id: "chart", reused: true }, linkedAfter: "other-appointment" });
    await expect(run()).resolves.toEqual({ ok: false, reason: CHECKOUT_CHART_REFUSED });
  });

  it.each(["subscription_payment_required", "subscription_canceled"])("keeps the %s refusal private on checkout chart creation", async (lock) => {
    const { charts, rpc } = fake({ appt: base, rpcError: { code: "P0001", message: `${lock}: internal detail` } });
    await expect(run()).resolves.toEqual({ ok: false, reason: `${CHECKOUT_CHART_REFUSED} (${BILLING_LOCK_STAFF_MESSAGE})` });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(charts).toEqual([]);
  });

  it("only links a chart: it never writes a session, ends, signs or completes one, and never touches payments", () => {
    const src = readFileSync(join(process.cwd(), "lib/billing/checkout-chart.ts"), "utf8");
    expect(src).not.toMatch(/\.insert\(|\.update\(|\.upsert\(|\.delete\(/);
    expect(src).not.toMatch(/ended_at|end_session|finalize|signature|mark_appointment_complete|payment_charge_attempts|stripe/i);
    expect([...src.matchAll(/\.rpc\("(\w+)"/g)].map(m => m[1])).toEqual(["start_session"]);
  });
});
