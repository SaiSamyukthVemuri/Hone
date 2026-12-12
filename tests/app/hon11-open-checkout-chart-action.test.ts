import { beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ ensure: vi.fn(), states: vi.fn(), cards: vi.fn(), role: "owner" }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({ practitioner: { id: "owner", role: m.role }, studio: { id: "studio", timezone: "UTC" } }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    const q: Record<string, unknown> = {};
    q.from = () => q; q.select = () => q; q.eq = () => q;
    q.maybeSingle = async () => ({ data: { client_id: "client" }, error: null });
    return q;
  },
}));
vi.mock("@/lib/payment-methods/card-on-file", () => ({ loadCardOnFileForStudio: m.cards, resolveCardOnFileStatus: () => "card_on_file" }));
vi.mock("@/lib/billing/appointment-payment-state", () => ({ getAppointmentPaymentStates: m.states }));
vi.mock("@/lib/billing/checkout-chart", () => ({ ensureCheckoutChart: m.ensure }));
import { openCheckoutChartAction } from "@/app/(app)/quick-checkout-actions";

beforeEach(() => {
  vi.clearAllMocks();
  m.role = "owner";
  m.cards.mockResolvedValue({ ok: true });
  m.ensure.mockResolvedValue({ ok: true, sessionId: "chart", created: false });
});

describe("HON-11: the server re-checks the visit before checkout opens its chart", () => {
  it.each(["free", "settled_cash", "settled_e_transfer", "settled_waived", "paid", "processing", "unavailable"])(
    "opens no chart for a visit whose payment state is %s",
    async (state) => {
      m.states.mockResolvedValue(new Map([["visit", state]]));
      await expect(openCheckoutChartAction("visit")).resolves.toMatchObject({ ok: false });
      expect(m.ensure).not.toHaveBeenCalled();
    },
  );
  it.each(["no_session", "chargeable", "settled_owing"])("opens the chart for a priced visit that still owes (%s)", async (state) => {
    m.states.mockResolvedValue(new Map([["visit", state]]));
    await expect(openCheckoutChartAction("visit")).resolves.toEqual({ ok: true, sessionId: "chart", created: false });
    expect(m.ensure).toHaveBeenCalledWith({ studioId: "studio", practitionerId: "owner", appointmentId: "visit" });
  });
  it("is owner-only", async () => {
    m.role = "practitioner";
    await expect(openCheckoutChartAction("visit")).resolves.toMatchObject({ ok: false });
    expect(m.ensure).not.toHaveBeenCalled();
  });
});
