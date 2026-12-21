import { beforeEach, describe, expect, it, vi } from "vitest";
import { verifySavedBookingCard, verifyDeskBookingCard } from "@/lib/booking/verify-saved-card";

const { retrieve, resolve, eq, single, rpc } = vi.hoisted(() => ({
  rpc: vi.fn(), retrieve: vi.fn(), resolve: vi.fn(), eq: vi.fn(), single: vi.fn(),
}));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false }));
vi.mock("@/lib/stripe/session-payment-stripe", () => ({ getSessionPaymentStripe: resolve }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc, from: () => ({ select: () => ({ eq, single }) }),
  }),
}));

const slot = { clientId: "client", serviceId: "service", practitionerId: "practitioner", start: "start", end: "end" };
const valid = {
  id: "pm_saved", type: "card", livemode: false, customer: "cus_client",
  card: { exp_year: 2090, exp_month: 12 },
};
const check = () => verifySavedBookingCard("studio", "client", "test");

describe("read-only card verification", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    eq.mockReturnThis();
    single.mockResolvedValue({ data: { id: "stored",
      stripe_customer_id: "cus_client", stripe_payment_method_id: "pm_saved", stripe_account_id: "acct_studio",
    } });
    resolve.mockResolvedValue({ paymentMethods: { retrieve } });
    retrieve.mockResolvedValue(valid);
  });
  it("permits unenrolled desk bookings but fails closed on unknown readiness or a detached card", async () => {
    const identity = { studioId: "studio", receptionistId: "desk", displayName: "Desk" };
    single.mockResolvedValueOnce({ data: { booking_all_card_mode: null } });
    expect(await verifyDeskBookingCard(identity, slot)).toBe(true);
    single.mockResolvedValueOnce({ error: { code: "42501" } });
    expect(await verifyDeskBookingCard(identity, slot)).toBe(false);
    expect(retrieve).not.toHaveBeenCalled();
    single.mockResolvedValueOnce({ data: { booking_all_card_mode: "test" } });
    retrieve.mockResolvedValueOnce({ ...valid, customer: null });
    expect(await verifyDeskBookingCard(identity, slot)).toBe(false);
    expect(retrieve).toHaveBeenCalledTimes(1);
    expect(rpc).not.toHaveBeenCalled();
    single.mockResolvedValueOnce({ data: { booking_all_card_mode: "test" } });
    const token = "00000000-0000-4000-8000-000000000001";
    rpc.mockResolvedValueOnce({ data: token });
    expect(await verifyDeskBookingCard(identity, slot)).toBe(token);
    expect(rpc).toHaveBeenCalledExactlyOnceWith("issue_desk_card_proof", {
      p_studio_id: "studio", p_client_id: "client", p_receptionist_id: "desk",
      p_method_id: "stored", p_payment_method: "pm_saved", p_customer: "cus_client", p_account: "acct_studio",
      p_live: false, p_service_id: "service", p_practitioner_id: "practitioner", p_start: "start", p_end: "end",
    });
  });

  it("only retrieves the existing card within its studio and customer binding", async () => {
    expect(await check()).toBe(true);
    expect(eq.mock.calls).toEqual([["studio_id", "studio"], ["client_id", "client"], ["status", "active"], ["stripe_livemode", false]]);
    expect(resolve).toHaveBeenCalledWith("studio", "new_money", { accountId: "acct_studio", livemode: false });
    expect(retrieve.mock.calls).toEqual([["pm_saved", {}, { stripeAccount: "acct_studio" }]]);
  });
  it.each([{ customer: null }, { customer: "cus_other" }, { id: "pm_other" }, { livemode: true },
    { type: "bank_account" }, { card: null }, { card: { exp_year: 2020, exp_month: 12 } }])("refuses %j", async change => {
    retrieve.mockResolvedValue({ ...valid, ...change });
    expect(await check()).toBe(false);
  });
  it("does not cross environments or retry provider errors", async () => {
    expect(await verifySavedBookingCard("studio", "client", "live")).toBe(false);
    expect(single).not.toHaveBeenCalled();
    retrieve.mockRejectedValue(new Error("offline"));
    expect(await check()).toBe(false);
    expect(retrieve).toHaveBeenCalledTimes(1);
  });
});
