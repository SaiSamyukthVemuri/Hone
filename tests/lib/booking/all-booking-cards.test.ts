import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadPendingBookingSteps } from "@/lib/booking/required-steps";

const { rpc, rows } = vi.hoisted(() => ({
  rpc: vi.fn(),
  rows: new Map<string, unknown>(),
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc,
    from(table: string) {
      return {
        data: rows.get(table) ?? [],
        select() { return this; },
        eq() { return this; },
        in() { return this; },
        is() { return this; },
        order() { return this; },
        limit() { return this; },
        maybeSingle() { return this; },
      };
    },
  }),
}));

describe("new booking card gate", () => {
  beforeEach(() => {
    rpc.mockReset();
    rows.set("studios", { booking_all_card_mode: "test", booking_intake_policy: "not_requested" });
    rows.set("clients", { awaiting_first_booking: false });
  });
  it.each([true, false])("checks a returning client's saved card with the verified studio and client (%s)", async valid => {
    rpc.mockResolvedValue({ data: valid });
    expect(await loadPendingBookingSteps("studio", "client")).toMatchObject({
      ok: true, steps: { card: !valid, complete: valid },
    });
    expect(rpc.mock.calls).toEqual([["all_booking_card_ready", { p_studio_id: "studio", p_client_id: "client" }]]);
  });
  it("fails closed on a payment read error", async () => {
    rpc.mockResolvedValue({ error: { code: "42501" } });
    expect(await loadPendingBookingSteps("studio", "client")).toEqual({ ok: false });
  });
  it("keeps the first-visit hold check ahead of the platform check", async () => {
    rows.set("clients", { awaiting_first_booking: true });
    rpc.mockResolvedValueOnce({ data: true }).mockResolvedValueOnce({ data: false });
    expect(await loadPendingBookingSteps("studio", "client")).toMatchObject({ steps: { complete: false, card: true } });
    expect(rpc.mock.calls.map(call => call[0])).toEqual(["booking_card_requirement_met", "all_booking_card_ready"]);
  });
  it("preserves returning bookings before cutover", async () => {
    rows.set("studios", { booking_all_card_mode: null, booking_intake_policy: "not_requested" });
    expect(await loadPendingBookingSteps("studio", "client")).toMatchObject({ steps: { complete: true, card: false } });
    expect(rpc).not.toHaveBeenCalled();
  });
});
