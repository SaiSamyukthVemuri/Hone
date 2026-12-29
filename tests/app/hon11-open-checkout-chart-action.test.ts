import { replayPair } from "../helpers/replay";
import { beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ ensure: vi.fn(), states: vi.fn(), cards: vi.fn(), guard: vi.fn(), role: "owner", appt: {} as Record<string, unknown> }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({ practitioner: { id: "owner", role: m.role }, studio: { id: "studio", timezone: "UTC" } }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    const q: Record<string, unknown> = {};
    q.from = () => q; q.select = () => q; q.eq = () => q;
    q.maybeSingle = async () => ({ data: { id: "visit", client_id: "client", ...m.appt }, error: null });
    return q;
  },
}));
vi.mock("@/lib/payment-methods/card-on-file", () => ({ loadCardOnFileForStudio: m.cards, resolveCardOnFileStatus: () => "card_on_file" }));
vi.mock("@/lib/billing/appointment-payment-state", () => ({ getAppointmentPaymentStates: m.states }));
vi.mock("@/lib/billing/checkout-chart", () => ({ ensureCheckoutChart: m.ensure }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false }));
vi.mock("@/lib/payment-methods/queries", () => ({ readActiveCardForStudioClient: async () => ({ brand: "visa", last4: "4242" }) }));
vi.mock("@/lib/billing/appointment-card-guard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/billing/appointment-card-guard")>()),
  checkAppointmentCardMoney: m.guard,
}));
import { getDashboardCheckoutStateAction, openCheckoutChartAction } from "@/app/(app)/quick-checkout-actions";

beforeEach(() => {
  vi.clearAllMocks();
  m.role = "owner";
  m.appt = { practitioner_id: "owner", service: { modality: "electrolysis" } };
  m.cards.mockResolvedValue({ ok: true });
  m.ensure.mockResolvedValue({ ok: true, sessionId: "chart", created: false });
  m.guard.mockResolvedValue("clear");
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

describe("HON-11: the dialog's fresh read uses the same rule as the server", () => {
  it.each([
    ["the owner's own electrolysis visit", { practitioner_id: "owner", service: { modality: "electrolysis" } }, true],
    ["the owner's own laser visit (service as an array)", { practitioner_id: "owner", service: [{ modality: "laser" }] }, true],
    ["another practitioner's visit", { practitioner_id: "someone-else", service: { modality: "electrolysis" } }, false],
    ["an unassigned visit", { practitioner_id: null, service: { modality: "electrolysis" } }, false],
    ["a consultation", { practitioner_id: "owner", service: { modality: "consultation" } }, false],
    ["a visit with no client", { client_id: null, practitioner_id: "owner", service: { modality: "electrolysis" } }, false],
  ] as const)("chartOpenable for %s is %s", async (_label, appt, openable) => {
    m.appt = appt as Record<string, unknown>;
    m.states.mockResolvedValue(new Map([["visit", "no_session"]]));
    const state = await getDashboardCheckoutStateAction("visit");
    expect(state?.chartOpenable).toBe(openable);
  });
});

describe("HON-255: checkout never opens a chart for a visit that already holds card money", () => {
  it.each([["card_money_elsewhere", /already has a card payment/], ["unavailable", /could not be checked/]] as const)(
    "refuses when the visit's card money check says %s, and opens no chart",
    async (verdict, msg) => {
      m.states.mockResolvedValue(new Map([["visit", "no_session"]]));
      m.guard.mockResolvedValue(verdict);
      const r = await openCheckoutChartAction("visit");
      expect(r).toMatchObject({ ok: false });
      expect((r as { reason: string }).reason).toMatch(msg);
      expect(m.ensure).not.toHaveBeenCalled();
      expect(m.guard).toHaveBeenCalledWith(expect.objectContaining({ studioId: "studio", appointmentId: "visit", countPrepared: true }));
    },
  );
});

it("[seed 7011] two checkout opens converge on the first chart for the same visit", async () => {
  m.states.mockResolvedValue(new Map([["visit", "no_session"]]));
  m.ensure.mockResolvedValueOnce({ ok: true, sessionId: "chart", created: true });
  const results = await replayPair(() => openCheckoutChartAction("visit"));
  expect(results.filter(result => result.ok && result.created)).toHaveLength(1);
  expect(results.every(result => result.ok && result.sessionId === "chart")).toBe(true);
  expect(m.ensure.mock.calls[0]).toEqual(m.ensure.mock.calls[1]);
});
