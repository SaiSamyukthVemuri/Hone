import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PortalPartPaid } from "@/app/portal/PortalPartPaid";

const h = vi.hoisted(() => ({ rows: [] as unknown, error: null as unknown, insured: [] as string[], insuranceError: null as unknown, rpc: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({ rpc: async (...args: unknown[]) => { h.rpc(...args); return args[0] === "insurance_visit_copay" ? { data: h.insuranceError ? null : [{ covered: h.insured.includes((args[1] as { p_appointment_id: string }).p_appointment_id), copay_cents: null }], error: h.insuranceError } : { data: h.rows, error: h.error }; } }),
}));

const row = (over: Record<string, unknown> = {}) => ({
  appointment_id: "a1", starts_at: "2026-03-21T02:30:00Z", service_name: "Electrolysis 30", currency: "cad", amounts_known: true,
  total_cents: 11300, owed_cents: 6300, returned_cents: 0, unconfirmed_cents: 0, ...over,
});
const render = async () => renderToStaticMarkup(await PortalPartPaid({ studioId: "studio", clientId: "client", timezone: "America/Toronto" }));
const amounts = (html: string) => [...html.matchAll(/<dt[^>]*>([^<]+)<\/dt><dd[^>]*>([^<]+)<\/dd>/g)].map((m) => `${m[1]} ${m[2]}`);

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  Object.assign(h, { rows: [row()], error: null, insured: [], insuranceError: null });
});

describe("part-paid visits in the client portal", () => {
  it("shows the approved total, paid and balance owing, asked only for the signed-in client", async () => {
    const html = await render();
    expect(h.rpc.mock.calls).toEqual([
      ["list_client_part_paid_visits", { p_studio_id: "studio", p_client_id: "client" }],
      ["insurance_visit_copay", { p_studio_id: "studio", p_appointment_id: "a1" }],
    ]);
    expect(html).toContain("Part paid");
    expect(amounts(html)).toEqual(["Total $113.00 CAD", "Paid $50.00 CAD", "Remaining balance $63.00 CAD"]);
    expect(html).toContain("Mar 20, 2026");
  });

  it("shows money no one has confirmed beside the balance, never inside Paid", async () => {
    h.rows = [row({ unconfirmed_cents: 6300 })];
    expect(amounts(await render())).toEqual(["Total $113.00 CAD", "Paid $50.00 CAD", "Remaining balance $63.00 CAD", "Payment not confirmed $63.00 CAD"]);
  });

  it("calls a visit whose only payment is unconfirmed Payment not confirmed, not Part paid", async () => {
    h.rows = [row({ owed_cents: 11300, unconfirmed_cents: 5000 })];
    const html = await render();
    expect(html).not.toContain("Part paid");
    expect(html).toContain("Payment not confirmed");
    expect(amounts(html)).toEqual(["Total $113.00 CAD", "Paid $0.00 CAD", "Remaining balance $113.00 CAD", "Payment not confirmed $50.00 CAD"]);
  });

  it("shows money that was returned as its own line", async () => {
    h.rows = [row({ returned_cents: 2000 })];
    expect(amounts(await render())).toContain("Refunded $20.00 CAD");
  });

  it("gives no amount while a payment is still being checked", async () => {
    h.rows = [row({ amounts_known: false, total_cents: null, owed_cents: null, returned_cents: null, unconfirmed_cents: null })];
    const html = await render();
    expect(html).toContain("Payment not confirmed");
    expect(html).not.toContain("$");
  });

  it("renders nothing when there is no such visit, and says so plainly when the read fails", async () => {
    h.rows = [];
    expect(await render()).toBe("");
    h.error = { code: "XX000", message: "private detail" };
    const html = await render();
    expect(html).toContain("We couldn’t check your visit balances. Please try again.");
    expect(html).not.toContain("private detail");
  });

  it("leaves out an insured visit, whose balance holds the insurer's part, and keeps the client's own", async () => {
    h.rows = [row(), row({ appointment_id: "a2", service_name: "Consultation" })];
    h.insured = ["a1"];
    const html = await render();
    expect(html).toContain("Consultation");
    expect(html).not.toContain("Electrolysis 30");
  });

  it("shows no amount when it can't be read whether a visit is insured, and says so", async () => {
    h.insuranceError = { code: "57014", message: "private detail" };
    const html = await render();
    expect(html).not.toContain("$");
    expect(html).toContain("We couldn’t check your visit balances. Please try again.");
  });

  it("still shows the balance in a database without insurance", async () => {
    h.insuranceError = { code: "PGRST202", message: "no such function" };
    expect(await render()).toContain("Remaining balance");
  });

  it("offers no way to pay", async () => {
    const html = await render();
    expect(html).not.toMatch(/<(a|button|form|input)\b/);
    expect(html).not.toMatch(/pay now|pay balance/i);
  });
});
