import { beforeEach, describe, expect, it, vi } from "vitest";
import { verifySavedBookingCard, verifyDeskBookingCard } from "@/lib/booking/verify-saved-card";

const { retrieve, resolve, eq, single } = vi.hoisted(() => ({
  retrieve: vi.fn(), resolve: vi.fn(), eq: vi.fn(), single: vi.fn(),
}));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false }));
vi.mock("@/lib/stripe/session-payment-stripe", () => ({ getSessionPaymentStripe: resolve }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from: () => ({ select: () => ({ eq, single }) }),
  }),
}));

const valid = {
  id: "pm_saved", type: "card", livemode: false, customer: "cus_client",
  card: { exp_year: 2090, exp_month: 12 },
};
const check = () => verifySavedBookingCard("studio", "client", "test");

describe("read-only card verification", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    eq.mockReturnThis();
    single.mockResolvedValue({ data: {
      stripe_customer_id: "cus_client", stripe_payment_method_id: "pm_saved", stripe_account_id: "acct_studio",
    } });
    resolve.mockResolvedValue({ paymentMethods: { retrieve } });
    retrieve.mockResolvedValue(valid);
  });
  it("permits unenrolled desk bookings but fails closed on unknown readiness or a detached card", async () => {
    const identity = { studioId: "studio", receptionistId: "desk", displayName: "Desk" };
    single.mockResolvedValueOnce({ data: { booking_all_card_mode: null } });
    expect(await verifyDeskBookingCard(identity, "client")).toBe(true);
    single.mockResolvedValueOnce({ error: { code: "42501" } });
    expect(await verifyDeskBookingCard(identity, "client")).toBe(false);
    expect(retrieve).not.toHaveBeenCalled();
    single.mockResolvedValueOnce({ data: { booking_all_card_mode: "test" } });
    retrieve.mockResolvedValueOnce({ ...valid, customer: null });
    expect(await verifyDeskBookingCard(identity, "client")).toBe(false);
    expect(retrieve).toHaveBeenCalledTimes(1);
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
